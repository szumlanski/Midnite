// API actions for notifications (called from pages/api/noah.js). Every action is scoped to the signed-in user.
import { supabaseAdmin, getAccount, withClient } from "../server.js";
import { normalizePlants, normalizeInverters } from "../solark.js";
import { validateRule, getTrigger, TRIGGERS } from "./triggers.js";
import { emailConfigured, sendEmail, buildTestMessage } from "./deliver.js";
import { getVapidKeys, parseSubscription, hasSubscription, pushToUser, pushEnvKeys } from "./push.js";
import { sentToday, dailyCap } from "./server.js";
import { buildAndSendDigest, validTimezone } from "./digestServer.js";

export const NOTIFY_ACTIONS = new Set(["alertplants", "alertrules", "alertrule_save", "alertrule_delete", "alerttest", "alertlog", "digest_get", "digest_save", "digest_test", "pushKey", "pushSubscribe", "pushUnsubscribe", "pushTest"]);
export const MAX_RULES = 100;

const httpErr = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const fail = (msg) => httpErr(400, msg);

export async function handleNotify(action, { user, body }) {
  const sb = supabaseAdmin();
  const uid = user.id, to = user.email;

  if (action === "alertplants") { // plants + inverters for the add-rule form
    const acct = await getAccount(uid, body.accountId);
    const plants = await withClient(acct, async (c) => {
      const list = normalizePlants(await c.plants());
      return Promise.all(list.map(async (p) => {
        let inverters = [];
        try { inverters = normalizeInverters(await c.plantInverters(p.id)).map((i) => ({ sn: i.sn, alias: i.alias })); } catch { /* list stays empty */ }
        return { id: p.id, name: p.name, inverters };
      }));
    });
    return { plants, accountId: acct.id };
  }

  if (action === "alertrules") {
    const { data, error } = await sb.from("noah_alert_rules").select("*").eq("user_id", uid).order("plant_id").order("created_at", { ascending: true });
    if (error) throw httpErr(500, error.message);
    return { rules: data || [], sentToday: await sentToday(sb, uid), cap: dailyCap(), emailConfigured: emailConfigured(), pushConfigured: true, hasPush: await hasSubscription(sb, uid), email: to || null, triggers: TRIGGERS.length };
  }

  if (action === "alertrule_save") {
    const v = validateRule(body);
    if (!v.ok) throw fail(v.error);
    const row = { ...v.rule };
    if (body.id) {
      const { data, error } = await sb.from("noah_alert_rules").update(row).eq("id", body.id).eq("user_id", uid).select("*").maybeSingle();
      if (error) throw httpErr(500, error.message);
      if (!data) throw httpErr(404, "Rule not found");
      return { rule: data };
    }
    const { count } = await sb.from("noah_alert_rules").select("id", { count: "exact", head: true }).eq("user_id", uid);
    if ((count || 0) >= MAX_RULES) throw fail(`You can have up to ${MAX_RULES} rules`);
    const acct = await getAccount(uid, body.accountId);
    const { data, error } = await sb.from("noah_alert_rules").insert({ ...row, user_id: uid, account_id: acct.id }).select("*").single();
    if (error) throw httpErr(500, error.message);
    return { rule: data };
  }

  if (action === "alertrule_delete") {
    if (!body.id) throw fail("id required");
    await sb.from("noah_alert_rules").delete().eq("id", body.id).eq("user_id", uid);
    return { ok: true };
  }

  if (action === "alerttest") {
    if (!emailConfigured()) return { ok: false, reason: "Email is not set up on the server (SMTP_* or RESEND_API_KEY)." };
    const r = await sendEmail({ to, ...buildTestMessage({ plantName: body.plantName }) });
    await sb.from("noah_alert_log").insert({ user_id: uid, rule_id: null, plant_id: null, trigger_type: "test", message: r.ok ? "Test email sent" : `Failed: ${r.reason}`, channel: "email", ok: r.ok, sent_at: new Date().toISOString() });
    return { ok: r.ok, reason: r.reason || null, to };
  }

  if (action === "alertlog") {
    const { data } = await sb.from("noah_alert_log").select("id,trigger_type,plant_id,message,channel,ok,sent_at").eq("user_id", uid).order("sent_at", { ascending: false }).limit(50);
    return { log: data || [] };
  }

  if (action === "digest_get") {
    const { data } = await sb.from("noah_digests").select("*").eq("user_id", uid).maybeSingle();
    return { digest: data || null, emailConfigured: emailConfigured(), email: to || null };
  }

  if (action === "digest_save") {
    const hour = Number(body.send_hour);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw fail("Send time must be a whole hour, 0 to 23");
    const tz = String(body.timezone || "");
    if (!validTimezone(tz)) throw fail("Unknown time zone");
    let plant_ids = null;
    if (Array.isArray(body.plant_ids) && body.plant_ids.length) plant_ids = body.plant_ids.map((x) => String(x).slice(0, 64)).slice(0, 50);
    const row = { user_id: uid, enabled: body.enabled === true, send_hour: hour, timezone: tz, plant_ids, updated_at: new Date().toISOString() };
    const { data, error } = await sb.from("noah_digests").upsert(row, { onConflict: "user_id" }).select("*").single();
    if (error) throw httpErr(500, error.message);
    return { digest: data };
  }

  if (action === "digest_test") {
    if (!emailConfigured()) return { ok: false, reason: "Email is not set up on the server (SMTP_* or RESEND_API_KEY)." };
    const acct = await getAccount(uid, body.accountId);
    const tz = validTimezone(body.timezone) ? body.timezone : "UTC";
    const ids = Array.isArray(body.plant_ids) && body.plant_ids.length ? body.plant_ids.map(String) : null;
    const r = await buildAndSendDigest({ sb, acct, to, tz, plantIds: ids, force: true });
    await sb.from("noah_alert_log").insert({ user_id: uid, rule_id: null, plant_id: null, trigger_type: "digest", message: r.ok ? `Test digest sent (${r.plants} plants, ${r.dateStr})` : `Failed: ${r.reason}`, channel: "email", ok: Boolean(r.ok), sent_at: new Date().toISOString() });
    return { ok: Boolean(r.ok), reason: r.reason || null, plants: r.plants, to };
  }

  if (action === "pushKey") {
    const k = await getVapidKeys(sb).catch(() => null);
    return { publicKey: k ? k.publicKey : null, configured: Boolean(k), fromEnv: Boolean(pushEnvKeys()) };
  }
  if (action === "pushSubscribe") {
    const row = parseSubscription(body.subscription, uid);
    if (!row) throw fail("That push subscription is not valid");
    const { error } = await sb.from("noah_push_subs").upsert(row, { onConflict: "endpoint" });
    if (error) throw httpErr(500, error.message);
    return { ok: true };
  }
  if (action === "pushUnsubscribe") {
    if (body.endpoint) await sb.from("noah_push_subs").delete().eq("endpoint", String(body.endpoint)).eq("user_id", uid);
    return { ok: true };
  }
  if (action === "pushTest") {
    if (!(await hasSubscription(sb, uid))) throw httpErr(404, "This device is not subscribed yet");
    const r = await pushToUser(sb, uid, { title: "Noah Monitoring: test notification", body: "Push notifications are working.", url: "/noah", tag: "noah-test" });
    await sb.from("noah_alert_log").insert({ user_id: uid, rule_id: null, plant_id: null, trigger_type: "test", message: r.sent ? "Test push sent" : "Test push failed", channel: "push", ok: r.sent > 0, sent_at: new Date().toISOString() });
    return { ok: r.sent > 0, ...r };
  }
  throw httpErr(400, `Unknown action: ${action}`);
}
export { getTrigger };
