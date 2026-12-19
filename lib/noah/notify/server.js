// Impure notification orchestration: previous state, cooldown, daily cap, send, stamp, audit log.
// Tables (already in Supabase): noah_alert_rules, noah_alert_log, noah_snapshots, noah_push_subs.
import { evaluateRule, cooldownOk, capDecision, messageText } from "./engine.js";
import { buildAlertMessage, buildCapMessage, sendEmail, emailConfigured, pushPayload } from "./deliver.js";
import { pushToUser, hasSubscription } from "./push.js";
import { summarizeRule } from "./triggers.js";
import { genRunMinutes, thinSnapshot } from "./snapshot.js";

export const dailyCap = () => Math.max(1, parseInt(process.env.NOAH_ALERTS_DAILY_CAP || "50", 10) || 50);
export const SNAPSHOT_KEEP_MS = 7 * 86400000;
const startOfUtcDay = (now) => new Date(Math.floor(now / 86400000) * 86400000).toISOString();

// Latest stored row for the plant (previous state) plus recent rows for generator run length.
export async function loadPrevState(sb, plantId, { gen = false } = {}) {
  const limit = gen ? 160 : 1;
  const { data } = await sb.from("noah_snapshots").select("ts,data").eq("plant_id", String(plantId)).order("ts", { ascending: false }).limit(limit);
  const rows = data || [];
  return { latest: rows[0] || null, rows };
}

// Fills the pure snapshot's context from stored state (null baseline when events were never fetched before).
export function applyPrevState(snapshot, prev, now) {
  const keys = prev && prev.latest && prev.latest.data ? prev.latest.data.faultKeys : null;
  snapshot.context = { seenFaultKeys: Array.isArray(keys) ? keys : null };
  snapshot.metrics.genRunMin = genRunMinutes(snapshot.metrics.genOn, prev ? prev.rows : [], now);
  return snapshot;
}

export async function persistSnapshot(sb, snapshot, { failedFaultKeys = [] } = {}) {
  const thin = thinSnapshot(snapshot, { failedFaultKeys });
  if (!snapshot.faultsFetched) thin.faultKeys = null;
  await sb.from("noah_snapshots").upsert({ plant_id: snapshot.plantId, ts: new Date(snapshot.ts).toISOString(), data: thin });
}
export async function pruneSnapshots(sb, now = Date.now()) {
  await sb.from("noah_snapshots").delete().lt("ts", new Date(now - SNAPSHOT_KEEP_MS).toISOString());
}

export async function sentToday(sb, userId, now = Date.now()) {
  const { count } = await sb.from("noah_alert_log").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("ok", true).not("trigger_type", "in", "(test,cap,digest)").gte("sent_at", startOfUtcDay(now));
  return count || 0;
}

async function logRow(sb, { userId, rule, plantId, channel, ok, message, type }) {
  try {
    await sb.from("noah_alert_log").insert({ user_id: userId, rule_id: rule ? rule.id : null, plant_id: plantId || null, trigger_type: type || (rule && rule.trigger_type) || null, message: String(message || "").slice(0, 600), channel, ok, sent_at: new Date().toISOString() });
  } catch { /* logging must never break delivery */ }
}
export const logSend = logRow;

// Evaluate one user's rules for one plant against a snapshot and deliver.
// ctx = { sb, user:{id,email}, snapshot, now, dry, cap, state:{sent} }  state.sent is the running count of today's notifications (shared across plants).
// -> { results:[{rule, fired, value, action, ...}], sent, failedFaultKeys }
export async function evaluateAndSend(rules, ctx) {
  const { sb, user, snapshot, now = Date.now(), dry = false } = ctx;
  const cap = ctx.cap || dailyCap();
  const results = [], failedFaultKeys = [];
  const state = ctx.state || { sent: 0 };
  let pushKnown = null;
  let sent = 0;
  for (const rule of rules) {
    const ev = evaluateRule(rule, snapshot, now);
    const base = { rule: rule.id, trigger: rule.trigger_type, plant: snapshot.plantId, value: ev.value };
    if (!ev.fire) { results.push({ ...base, fired: false, reason: ev.reason || null }); continue; }
    const faultKeys = ev.message.faults ? ev.message.faults.map((f) => f.key) : [];
    if (!cooldownOk(rule, now)) { results.push({ ...base, fired: true, action: "cooldown" }); continue; }
    const wantEmail = rule.channel_email !== false && emailConfigured() && Boolean(user.email);
    let wantPush = false;
    if (rule.channel_push && !dry) { if (pushKnown == null) pushKnown = await hasSubscription(sb, user.id); wantPush = pushKnown; }
    else if (rule.channel_push) wantPush = true;
    if (!wantEmail && !wantPush) {
      results.push({ ...base, fired: true, action: "no-channel" });
      failedFaultKeys.push(...faultKeys);
      if (!dry) await logRow(sb, { userId: user.id, rule, plantId: snapshot.plantId, channel: rule.channel_email !== false ? "email" : "push", ok: false, message: `Not sent: no delivery channel configured. ${messageText(ev.message)}` });
      continue;
    }
    const decision = capDecision(state.sent, cap);
    if (decision !== "send") {
      if (decision === "cap_notice" && !dry && wantEmail) {
        const m = buildCapMessage({ cap }); await sendEmail({ to: user.email, ...m });
        await logRow(sb, { userId: user.id, rule: null, plantId: snapshot.plantId, channel: "email", ok: true, message: `Daily limit of ${cap} reached`, type: "cap" });
        state.sent += 1; // the notice itself counts once so it is sent a single time
      }
      results.push({ ...base, fired: true, action: "capped" });
      failedFaultKeys.push(...faultKeys);
      if (!dry) await logRow(sb, { userId: user.id, rule, plantId: snapshot.plantId, channel: "email", ok: false, message: `Not sent: daily limit ${cap} reached. ${messageText(ev.message)}` });
      continue;
    }
    if (dry) { results.push({ ...base, fired: true, action: "would-send", channels: [wantEmail && "email", wantPush && "push"].filter(Boolean), title: ev.message.title, line: ev.message.line }); continue; }

    const text = messageText(ev.message);
    let any = false;
    if (wantEmail) {
      const m = buildAlertMessage(ev.message, { ruleSummary: summarizeRule(rule), when: new Date(snapshot.ts).toUTCString() });
      const r = await sendEmail({ to: user.email, ...m });
      await logRow(sb, { userId: user.id, rule, plantId: snapshot.plantId, channel: "email", ok: r.ok, message: r.ok ? text : `Failed: ${r.reason || "unknown"}. ${text}` });
      any = any || r.ok;
    }
    if (wantPush) {
      let r = { sent: 0 };
      try { r = await pushToUser(sb, user.id, pushPayload(ev.message, { plantName: snapshot.plantName })); } catch (e) { r = { sent: 0, failed: 1, error: e.message }; }
      const ok = r.sent > 0;
      await logRow(sb, { userId: user.id, rule, plantId: snapshot.plantId, channel: "push", ok, message: ok ? text : `Failed: push not delivered. ${text}` });
      any = any || ok;
    }
    if (any) {
      await sb.from("noah_alert_rules").update({ last_triggered_at: new Date(now).toISOString() }).eq("id", rule.id); // stamp only after a successful send
      rule.last_triggered_at = new Date(now).toISOString();
      state.sent += 1; sent += 1;
      results.push({ ...base, fired: true, action: "sent" });
    } else { results.push({ ...base, fired: true, action: "failed" }); failedFaultKeys.push(...faultKeys); }
  }
  return { results, sent, failedFaultKeys };
}
