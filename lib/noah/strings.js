// Strings (PV string names and daily energy). Tables noah_string_labels (sn, mppt, label, kw_dc, updated_by, updated_at) and
// noah_string_daily (sn, mppt, day, kwh, samples). Keyed by inverter SERIAL + MPPT number. Per-string power comes from the verified
// per-inverter history ids 600/601/602 via invserver.fetchRange. Nothing secret is stored or logged.
import { withClient } from "./server.js";
import { normalizeInverters } from "./solark.js";
import { fetchRange, ymdAdd } from "./invserver.js";
import { resolveSite } from "./siteclock.js";
import { STRING_IDS, computeStringDay, rowsToStore, summarizeStrings, validateLabel, dateRange, strKey, runPool } from "./stringenergy.js";

const httpErr = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const STRINGS_ACTIONS = new Set(["strings_get", "strings_save", "strings_energy", "strings_backfill"]);
const HINT = "String tables are not available yet.";
const dbCheck = (error) => { if (error) throw httpErr(/PGRST205|42P01|schema cache|does not exist/i.test(`${error.code || ""} ${error.message || ""}`) ? 503 : 500, /PGRST205|42P01|schema cache|does not exist/i.test(`${error.code || ""} ${error.message || ""}`) ? HINT : error.message); };

// 1000 rows per request is the server cap: page through a query. build() returns a fresh query each call.
export async function fetchAllRows(build, { pageSize = 1000, max = 30000 } = {}) {
  const out = [];
  for (let from = 0; from < max; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    dbCheck(error);
    out.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

export async function plantInvs(acct, plantId) {
  return withClient(acct, async (c) => normalizeInverters(await c.plantInverters(String(plantId))));
}
const withLabels = (invs) => invs.map((i, n) => ({ sn: i.sn, alias: i.alias || null, label: `INV-${n + 1}` }));

export async function loadLabels(sb, serials) {
  if (!serials.length) return [];
  const { data, error } = await sb.from("noah_string_labels").select("sn,mppt,label,kw_dc,updated_at").in("sn", serials);
  dbCheck(error);
  return data || [];
}
export async function everActiveSet(sb, serials, { days = 120 } = {}) {
  if (!serials.length) return new Set();
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const rows = await fetchAllRows(() => sb.from("noah_string_daily").select("sn,mppt").in("sn", serials).gt("kwh", 0).gte("day", since).order("day"));
  return new Set(rows.map((r) => strKey(r.sn, r.mppt)));
}
export async function storedDays(sb, serials, from, to) {
  if (!serials.length) return new Set();
  const rows = await fetchAllRows(() => sb.from("noah_string_daily").select("sn,day").in("sn", serials).gte("day", from).lte("day", to).order("day"));
  return new Set(rows.map((r) => `${r.sn}|${String(r.day).slice(0, 10)}`));
}

// One inverter, one local day: fetch the three string series, integrate, upsert. -> {sn, day, stored, strings}. Throws when Sol-Ark fails.
export async function collectDay({ c, sb, sn, day, everActive = new Set(), dry = false }) {
  const r = await fetchRange(c, sn, { from: day, to: day, ids: STRING_IDS });
  if (!r.series.length && r.errors.length) throw new Error(String(r.errors[0]).slice(0, 160));
  const rows = rowsToStore(sn, day, computeStringDay(r.series, day), { everActive });
  if (rows.length && !dry) { const { error } = await sb.from("noah_string_daily").upsert(rows, { onConflict: "sn,mppt,day" }); dbCheck(error); }
  return { sn, day, stored: dry ? 0 : rows.length, strings: rows.length, rows: dry ? rows : undefined };
}

// ctx = {sb, acct, user, isAdmin, viewer}. Plant access was already checked by the caller (own account lists it, or the share guard).
export async function handleStrings(action, { sb, acct, user, isAdmin, viewer, body }) {
  const plantId = String(body.plantId || "");
  if (!plantId) throw httpErr(400, "plantId required");

  if (action === "strings_get") {
    const invs = await plantInvs(acct, plantId);
    const serials = invs.map((i) => i.sn);
    const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
    const [labels, recent] = await Promise.all([loadLabels(sb, serials), serials.length ? fetchAllRows(() => sb.from("noah_string_daily").select("sn,mppt").in("sn", serials).gte("day", since).gt("kwh", 0).order("day")) : []]);
    const active = {};
    for (const r of recent) (active[r.sn] ||= new Set()).add(Number(r.mppt));
    return { labels, inverters: withLabels(invs).map((i) => ({ ...i, active: [...(active[i.sn] || [])].sort((a, b) => a - b) })), canEdit: !viewer, canBackfill: isAdmin && !viewer };
  }

  if (action === "strings_save") {
    if (viewer) throw httpErr(403, "This is view-only access.");
    const sn = String(body.sn || ""), mppt = Number(body.mppt);
    const serials = (await plantInvs(acct, plantId)).map((i) => i.sn);
    if (!serials.includes(sn)) throw httpErr(400, "That inverter is not in this plant.");
    if (!Number.isInteger(mppt) || mppt < 1 || mppt > 12) throw httpErr(400, "mppt must be 1 to 12");
    const v = validateLabel(body);
    if (v.error) throw httpErr(400, v.error);
    if (!v.label && v.kw_dc == null) { const { error } = await sb.from("noah_string_labels").delete().eq("sn", sn).eq("mppt", mppt); dbCheck(error); return { ok: true, label: null, labels: await loadLabels(sb, serials) }; }
    const { data, error } = await sb.from("noah_string_labels").upsert({ sn, mppt, label: v.label, kw_dc: v.kw_dc, updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "sn,mppt" }).select("sn,mppt,label,kw_dc,updated_at").single();
    dbCheck(error);
    return { ok: true, label: data, labels: await loadLabels(sb, serials) };
  }

  if (action === "strings_energy") {
    const from = String(body.from || ""), to = String(body.to || "");
    if (!YMD.test(from) || !YMD.test(to) || from > to) throw httpErr(400, "from and to must be YYYY-MM-DD, from <= to");
    if (dateRange(from, to, 400).length > 366) throw httpErr(400, "Range can be at most 366 days.");
    const invs = await plantInvs(acct, plantId);
    const serials = invs.map((i) => i.sn);
    const [rows, labels] = await Promise.all([
      serials.length ? fetchAllRows(() => sb.from("noah_string_daily").select("sn,day,mppt,kwh,samples").in("sn", serials).gte("day", from).lte("day", to).order("day").order("sn").order("mppt")) : [],
      loadLabels(sb, serials),
    ]);
    const sizes = Object.fromEntries(labels.filter((l) => Number(l.kw_dc) > 0).map((l) => [strKey(l.sn, l.mppt), Number(l.kw_dc)]));
    return { from, to, inverters: withLabels(invs), labels, ...summarizeStrings(rows, { sizes }) };
  }

  if (action === "strings_backfill") {
    if (!isAdmin || viewer) throw httpErr(403, "Backfill is admin only.");
    const t0 = Date.now();
    const days = Math.min(60, Math.max(1, Math.round(Number(body.days) || 30)));
    const invs = await plantInvs(acct, plantId);
    const serials = invs.map((i) => i.sn);
    const { site, yesterday } = await withClient(acct, async (c) => { const s = await resolveSite(c, plantId, { fallbackMin: -300 }); return { site: s, yesterday: new Date(Date.now() + s.offsetMinutes * 60000 - 86400000).toISOString().slice(0, 10) }; });
    const newest = YMD.test(String(body.to || "")) && body.to <= yesterday ? body.to : yesterday;
    const floor = ymdAdd(yesterday, -(days - 1));
    if (newest < floor) return { ok: true, from: floor, to: newest, stored: 0, empty: 0, failed: [], remaining: 0, nextTo: null };
    const have = await storedDays(sb, serials, floor, newest);
    const everActive = await everActiveSet(sb, serials);
    const jobs = [];
    for (const day of dateRange(floor, newest).reverse()) for (const sn of serials) if (!have.has(`${sn}|${day}`)) jobs.push({ sn, day });
    const { results, skipped } = await withClient(acct, (c) => runPool(jobs.map((j) => ({ ...j, run: () => collectDay({ c, sb, sn: j.sn, day: j.day, everActive }) })), { concurrency: 4, deadline: t0 + 45000 }));
    const stored = results.filter((r) => r.ok && r.value.stored > 0).length, empty = results.filter((r) => r.ok && r.value.stored === 0).length;
    const failed = results.filter((r) => !r.ok).slice(0, 5).map((r) => ({ sn: r.job.sn, day: r.job.day, error: r.error }));
    // Jobs run newest first, so the skipped ones are the older days: the UI continues from the first skipped day.
    const nextTo = skipped.length ? skipped[0].day : null;
    return { ok: true, from: floor, to: newest, siteOffsetMin: site.offsetMinutes, alreadyStored: have.size, stored, empty, failed, remaining: skipped.length, nextTo };
  }
  throw httpErr(400, `Unknown action: ${action}`);
}
