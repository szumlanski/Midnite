// Heartbeat orchestration (called by pages/api/noah/heartbeat.js). For every enabled rule: group by linked account, log in once per
// account (shared session helpers), fetch only the plants the rules need, snapshot, persist a thin row, evaluate, deliver.
// dry = true evaluates and returns what would fire; it sends nothing and writes nothing.
import { normalizePlants } from "../solark.js";
import { withClient } from "../server.js";
import { getTrigger, needsFor } from "./triggers.js";
import { collectPlant } from "./collect.js";
import { loadPrevState, applyPrevState, persistSnapshot, pruneSnapshots, evaluateAndSend, sentToday, dailyCap } from "./server.js";

const mapPool = async (items, n, fn) => {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
};

export async function runHeartbeat({ sb, now = Date.now(), dry = false, budgetMs = 50000 } = {}) {
  const deadline = now + budgetMs;
  const out = { ok: true, dry, rules: 0, plants: 0, evaluated: 0, fired: 0, sent: 0, errors: [], results: [] };
  const { data: all, error } = await sb.from("noah_alert_rules").select("*").eq("enabled", true);
  if (error) return { ...out, ok: false, errors: [{ err: error.message }] };
  const rules = (all || []).filter((r) => getTrigger(r.trigger_type));
  out.rules = rules.length;
  if (!rules.length) return { ...out, note: "no enabled rules" };

  const userIds = [...new Set(rules.map((r) => r.user_id))];
  const [{ data: profs }, { data: accts }] = await Promise.all([
    sb.from("noah_profiles").select("user_id,email").in("user_id", userIds),
    sb.from("noah_accounts").select("*").in("user_id", userIds).order("created_at"),
  ]);
  const email = Object.fromEntries((profs || []).map((p) => [p.user_id, p.email]));
  const acctById = Object.fromEntries((accts || []).map((a) => [a.id, a]));
  const firstOf = {}; for (const a of accts || []) if (!firstOf[a.user_id]) firstOf[a.user_id] = a;

  // account -> plantId -> rules
  const byAcct = new Map();
  for (const r of rules) {
    const a = (r.account_id && acctById[r.account_id]) || firstOf[r.user_id];
    if (!a) { out.errors.push({ rule: r.id, err: "no linked Sol-Ark account" }); continue; }
    if (!byAcct.has(a.id)) byAcct.set(a.id, { acct: a, plants: new Map() });
    const m = byAcct.get(a.id).plants;
    const k = String(r.plant_id); if (!m.has(k)) m.set(k, []); m.get(k).push(r);
  }

  const counters = new Map(); // userId -> {sent} (daily cap state shared across plants)
  const counterFor = async (uid) => { if (!counters.has(uid)) counters.set(uid, { sent: dry ? 0 : await sentToday(sb, uid, now) }); return counters.get(uid); };

  await Promise.all([...byAcct.values()].map(async ({ acct, plants }) => {
    let list;
    try { list = normalizePlants(await withClient(acct, (c) => c.plants())); }
    catch (e) { out.errors.push({ account: acct.id, err: `plants: ${e.message}` }); return; }
    const byId = Object.fromEntries(list.map((p) => [p.id, p]));
    await mapPool([...plants.entries()], 4, async ([plantId, prules]) => {
      if (Date.now() > deadline) { out.errors.push({ plant: plantId, err: "skipped: out of time budget" }); return; }
      const plant = byId[plantId];
      if (!plant) { out.errors.push({ plant: plantId, err: "plant not found in this Sol-Ark account" }); return; }
      try {
        const needs = needsFor(prules);
        const snap = await withClient(acct, (c) => collectPlant(c, plant, needs, { sb, now }));
        const prev = await loadPrevState(sb, plantId, { gen: needs.has("gen") });
        applyPrevState(snap, prev, now);
        out.plants++;
        const failedFaultKeys = [];
        const byUser = new Map();
        for (const r of prules) { if (!byUser.has(r.user_id)) byUser.set(r.user_id, []); byUser.get(r.user_id).push(r); }
        for (const [uid, urules] of byUser) {
          const state = await counterFor(uid);
          const r = await evaluateAndSend(urules, { sb, user: { id: uid, email: email[uid] || null }, snapshot: snap, now, dry, cap: dailyCap(), state });
          out.evaluated += urules.length; out.sent += r.sent; out.fired += r.results.filter((x) => x.fired).length;
          out.results.push(...r.results.filter((x) => x.fired));
          failedFaultKeys.push(...r.failedFaultKeys);
        }
        if (!dry) await persistSnapshot(sb, snap, { failedFaultKeys });
      } catch (e) { out.errors.push({ plant: plantId, err: String(e.message || e).slice(0, 200) }); }
    });
  }));
  if (!dry) { try { await pruneSnapshots(sb, now); } catch { /* best effort */ } }
  out.errors = out.errors.slice(0, 30);
  return out;
}
