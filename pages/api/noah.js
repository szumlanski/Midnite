import { encryptCred } from "@/lib/noah/crypto";
import { login, normalizePlants, normalizeInverters, normalizeFlow, normalizeEnergy, normalizeBattery, normalizeRealtimeBlock, balanceLoad, SolArkError } from "@/lib/noah/solark";
import { supabaseAdmin, getNoahUser, listAccounts, getAccount, withClient, dropSession } from "@/lib/noah/server";
import { captureDiagnostics } from "@/lib/noah/diag";

export const config = { maxDuration: 60 };

const ymd = (d = new Date()) => d.toISOString().slice(0, 10);
const settle = async (fn) => { try { return await fn(); } catch { return null; } };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const action = String(req.query.action || "");
  const body = req.body || {};
  try {
    const { user, role, profile } = await getNoahUser(req);
    const sb = supabaseAdmin();
    const isAdmin = role === "admin";

    if (action === "accounts") {
      return res.json({ role, email: user.email, profile, accounts: await listAccounts(user.id) });
    }
    if (action === "linkaccount") {
      const { username, password, label } = body;
      if (!username || !password) return res.status(400).json({ error: "Username and password are required" });
      const existing = await listAccounts(user.id);
      if (!isAdmin && existing.length >= 1) return res.status(403).json({ error: "Your plan allows one linked Sol-Ark account. Unlink it first." });
      try { await login(username, password); } catch (e) { return res.status(401).json({ error: "Sol-Ark rejected those credentials" }); }
      const { data, error } = await sb.from("noah_accounts").insert({ user_id: user.id, label: label || username, sa_username: username, enc_password: encryptCred(password) }).select("id,label,sa_username").single();
      if (error) return res.status(error.code === "23505" ? 409 : 500).json({ error: error.code === "23505" ? "That Sol-Ark account is already linked to another login" : error.message });
      return res.json({ account: data });
    }
    if (action === "unlinkaccount") {
      await sb.from("noah_accounts").delete().eq("id", body.accountId).eq("user_id", user.id);
      dropSession(body.accountId);
      return res.json({ ok: true });
    }
    if (action === "updateprofile") {
      await sb.from("noah_profiles").update({ display_name: String(body.display_name || "").slice(0, 80) }).eq("user_id", user.id);
      return res.json({ ok: true });
    }

    const acct = await getAccount(user.id, body.accountId);

    if (action === "plants") {
      const plants = await withClient(acct, async (c) => {
        const list = normalizePlants(await c.plants());
        // Live flow per plant, in parallel; a failure leaves live=null rather than failing the fleet.
        return Promise.all(list.map(async (p) => {
          const f = await settle(() => c.flow(p.id));
          const flow = f ? normalizeFlow(f) : null;
          return { ...p, live: flow ? { ...flow, load: balanceLoad(flow) } : null };
        }));
      });
      return res.json({ plants });
    }
    if (action === "plant") {
      const id = String(body.plantId || "");
      if (!id) return res.status(400).json({ error: "plantId required" });
      const data = await withClient(acct, async (c) => {
        const invs = normalizeInverters(await c.plantInverters(id));
        const [f, ...per] = await Promise.all([
          settle(() => c.flow(id)),
          ...invs.map(async (i) => {
            const [bat, grid, input, load, out] = await Promise.all([
              settle(() => c.inverterBattery(i.sn)), settle(() => c.inverterGrid(i.sn)),
              settle(() => c.inverterInput(i.sn)), settle(() => c.inverterLoad(i.sn)), settle(() => c.inverterOutput(i.sn)),
            ]);
            return { ...i, battery: bat ? normalizeBattery(bat) : null, grid: grid ? normalizeRealtimeBlock(grid) : null,
              pvInput: input ? normalizeRealtimeBlock(input) : null, load: load ? normalizeRealtimeBlock(load) : null, output: out ? normalizeRealtimeBlock(out) : null };
          }),
        ]);
        const flow = f ? normalizeFlow(f) : null;
        return { flow: flow ? { ...flow, load: balanceLoad(flow) } : null, inverters: per, fetchedAt: Date.now() };
      });
      return res.json(data);
    }
    if (action === "flow") {
      const f = await withClient(acct, (c) => c.flow(String(body.plantId)));
      const flow = normalizeFlow(f);
      return res.json({ flow: { ...flow, load: balanceLoad(flow) }, fetchedAt: Date.now() });
    }
    if (action === "energy") {
      const kind = ["day", "month", "year", "total"].includes(body.kind) ? body.kind : "day";
      const date = String(body.date || ymd());
      const d = await withClient(acct, (c) => c.energy(String(body.plantId), kind, date));
      return res.json(normalizeEnergy(d, kind));
    }
    if (action === "settings") {
      const d = await withClient(acct, (c) => c.inverterSettings(String(body.sn)));
      return res.json({ sn: body.sn, settings: d });
    }
    if (action === "diagnostics") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const payload = await withClient(acct, (c) => captureDiagnostics(c, String(body.plantId), ymd()));
      const { data } = await sb.from("noah_diagnostics").insert({ user_id: user.id, site_name: body.siteName || null, payload }).select("id").single();
      return res.json({ id: data?.id, payload });
    }
    if (action === "raw") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const p = String(body.path || "");
      if (!/^\/api\/v1\/[\w/.-]+$/.test(p)) return res.status(400).json({ error: "Bad path" });
      const d = await withClient(acct, (c) => c.get(p, body.query));
      return res.json({ data: d });
    }
    return res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : e instanceof SolArkError ? e.status : 500;
    return res.status(code).json({ error: e.message || "Server error" });
  }
}
