import { encryptCred } from "@/lib/noah/crypto";
import { login, normalizePlants, normalizeInverters, normalizeFlow, normalizeEnergy, normalizeBattery, normalizeRealtimeBlock, balanceLoad, SolArkError } from "@/lib/noah/solark";
import { supabaseAdmin, getNoahUser, listAccounts, getAccount, withClient, dropSession } from "@/lib/noah/server";
import { captureDiagnostics } from "@/lib/noah/diag";
import { buildFaults, countFromList, normalizeFaultList, buildCompare, buildInverterData, normalizeInverterEnergy, sumEnergy, sumFlow, selectInverters, flattenSections, listFrom } from "@/lib/noah/extra";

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
          const [f, al] = await Promise.all([settle(() => c.flow(p.id)), settle(() => c.plantAlarmCount(p.id))]);
          const flow = f ? normalizeFlow(f) : null;
          // alarms: active alarm count (single call, first candidate path); null when unavailable.
          return { ...p, live: flow ? { ...flow, load: balanceLoad(flow) } : null, alarms: al == null ? null : countFromList(al) };
        }));
      });
      return res.json({ plants });
    }
    // plant {plantId, full?, sns?} -> {flow, inverters:[{...light fields, all?}], selection?, allInverters, fetchedAt}
    //   full:true adds `all` (flattened rows {section,key,label,value,unit} of battery/grid/input/load/output) per inverter.
    //   sns (strict subset) filters inverters and sets flow = sum of the selected inverters' realtime, selection:{sns,count}.
    if (action === "plant") {
      const id = String(body.plantId || "");
      if (!id) return res.status(400).json({ error: "plantId required" });
      const data = await withClient(acct, async (c) => {
        const allInvs = normalizeInverters(await c.plantInverters(id));
        const sel = selectInverters(allInvs, body.sns);
        const invs = sel || allInvs;
        const [f, ...per] = await Promise.all([
          sel ? Promise.resolve(null) : settle(() => c.flow(id)),
          ...invs.map(async (i) => {
            const [bat, grid, input, load, out] = await Promise.all([
              settle(() => c.inverterBattery(i.sn)), settle(() => c.inverterGrid(i.sn)),
              settle(() => c.inverterInput(i.sn)), settle(() => c.inverterLoad(i.sn)), settle(() => c.inverterOutput(i.sn)),
            ]);
            const o = { ...i, battery: bat ? normalizeBattery(bat) : null, grid: grid ? normalizeRealtimeBlock(grid) : null,
              pvInput: input ? normalizeRealtimeBlock(input) : null, load: load ? normalizeRealtimeBlock(load) : null, output: out ? normalizeRealtimeBlock(out) : null };
            if (body.full) o.all = flattenSections({ battery: bat, grid, input, load, output: out });
            return o;
          }),
        ]);
        let flow;
        if (sel) flow = sumFlow(per);
        else { const n = f ? normalizeFlow(f) : null; flow = n ? { ...n, load: balanceLoad(n) } : null; }
        const out = { flow, inverters: per, allInverters: allInvs.map((i) => ({ sn: i.sn, alias: i.alias })), fetchedAt: Date.now() };
        if (sel) out.selection = { sns: sel.map((i) => i.sn), count: sel.length, of: allInvs.length };
        return out;
      });
      return res.json(data);
    }
    // faults {plantId, sn?, from?, to?} -> {active:[{id,sn,code,name,message,level,startedAt,endedAt,status,rawStatus,extra}],
    //   history:[...], source:{active:{path,errors}, history:{path,errors}, scope:'plant'|'inverter'}, counts:{active,history}}
    //   Newest first. Empty lists + source.path null when no candidate endpoint answered (see docs/noah-api-notes.md).
    if (action === "faults") {
      const plantId = String(body.plantId || ""), sn = body.sn ? String(body.sn) : "";
      if (!plantId && !sn) return res.status(400).json({ error: "plantId or sn required" });
      const o = { from: body.from, to: body.to };
      const out = await withClient(acct, async (c) => {
        const both = (fn) => Promise.all([fn({ ...o, state: "active" }), fn({ ...o, state: "history" })]);
        let scope = sn ? "inverter" : "plant";
        let [a, h] = await both((x) => (sn ? c.inverterAlarms(sn, x) : c.plantAlarms(plantId, x)));
        if (!sn && !a.path && !h.path) {
          // Plant-level paths all failed: fall back to every inverter at the plant.
          const invs = normalizeInverters(await c.plantInverters(plantId));
          const per = await Promise.all(invs.map((i) => both((x) => c.inverterAlarms(i.sn, x))));
          if (per.some((p) => p[0].path || p[1].path)) {
            const merge = (k) => normalizeFaultList(per.flatMap((p, n) => listFrom(p[k].data).map((x) => ({ sn: invs[n].sn, ...(x && typeof x === "object" ? x : { message: String(x) }) }))), k === 0 ? "active" : "resolved");
            const A = merge(0), H = merge(1);
            const pathOf = (k) => per.map((p) => p[k].path).find(Boolean) || null;
            return { active: A, history: H, source: { scope: "inverter", active: { path: pathOf(0), errors: [] }, history: { path: pathOf(1), errors: [] } }, counts: { active: A.length, history: H.length } };
          }
        }
        return buildFaults({ active: a.data, history: h.data, source: { scope, active: { path: a.path, errors: a.errors }, history: { path: h.path, errors: h.errors } } });
      });
      return res.json(out);
    }
    // compare {plantId} -> {inverters:[{sn,alias}], rows:[{key,label,group,values:{sn:value},differs}], unreadable:[sn], differing:n}
    if (action === "compare") {
      const id = String(body.plantId || "");
      if (!id) return res.status(400).json({ error: "plantId required" });
      const out = await withClient(acct, async (c) => {
        const invs = normalizeInverters(await c.plantInverters(id));
        const sets = await Promise.all(invs.map((i) => settle(() => c.inverterSettings(i.sn))));
        return buildCompare(invs, Object.fromEntries(invs.map((i, n) => [i.sn, sets[n]])));
      });
      return res.json(out);
    }
    // inverterdata {sn} -> {sn, rows:[{section,key,label,value,unit}], raw:{section:obj}, sections:{name:{path,ok,errors}},
    //   battery:{voltages,cellVoltages,moduleVoltages,cellMin,cellMax}, bms:{soc,soh,temp,tempMax,tempMin,cycles,chargeLimitA,dischargeLimitA,chargeVoltLimit,flags}}
    if (action === "inverterdata") {
      const sn = String(body.sn || "");
      if (!sn) return res.status(400).json({ error: "sn required" });
      const secs = await withClient(acct, (c) => c.inverterSections(sn));
      return res.json(buildInverterData(sn, secs));
    }
    // inverterenergy {sn | sns[], kind: day|month|year|total, date} -> {sn, kind, unit, series:[{t,pv,load,grid,export,battery,soc}],
    //   totals, labels, breakdown:{pv|grid|load|battery|output: normalizeEnergy}, strings:[{label,unit,series,total}], sources}
    //   With sns: {results:[that shape per sn], sum:{kind,unit,series,totals,sns}}.
    if (action === "inverterenergy") {
      const kind = ["day", "month", "year", "total"].includes(body.kind) ? body.kind : "day";
      const date = String(body.date || ymd());
      const sns = Array.isArray(body.sns) && body.sns.length ? body.sns.map(String) : body.sn ? [String(body.sn)] : [];
      if (!sns.length) return res.status(400).json({ error: "sn required" });
      const results = await withClient(acct, (c) => Promise.all(sns.map(async (sn) => normalizeInverterEnergy(sn, kind, await c.inverterEnergySections(sn, kind, date)))));
      if (!Array.isArray(body.sns)) return res.json(results[0]);
      return res.json({ results, sum: sumEnergy(results) });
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
