// FourScoped Comm Hub server module. Reads the shared Supabase project (service role client from lib/noah/server.js).
//   public.noah_hub_links(plant_id text pk, hub_site_id uuid, hub_name, enabled, created_by, created_at)
//   public.comm_hub_sites, public.comm_hub_readings (see docs/hub-integration.md). Read only except the admin link table.
// Everything degrades to "unlinked" (linked:false, null fields) when a table is missing or a query fails.
import { hubReconFromRows } from "./recon.js";
import { buildHubState, normalizeReading, bucketReadings, mergeHubDay, rangeMs, ymdAdd, localParts, UNLINKED_HUB, hubUsable, currentPartial } from "./hubmath.js";
import { bankBalance, hourlyBalance, planPoints, validWindow } from "./bankbalance.js";

const PAGE = 1000;
const MAX_PAGES = 25;
const settleNull = async (fn) => { try { return await fn(); } catch { return null; } };

// {plant_id, hub_site_id, hub_name} for an enabled link, else null.
export async function getHubLink(sb, plantId) {
  if (!sb || !plantId) return null;
  const { data, error } = await sb.from("noah_hub_links").select("plant_id,hub_site_id,hub_name,enabled").eq("plant_id", String(plantId)).maybeSingle();
  if (error || !data || data.enabled === false) return null;
  return data;
}

export async function getHubSite(sb, siteId) {
  const { data } = await sb.from("comm_hub_sites").select("id,name,timezone,stale_after_minutes,nominal_pack_voltage,bank_a_capacity_ah,bank_b_capacity_ah,last_reading_at").eq("id", siteId).maybeSingle();
  return data || null;
}

// Pure: newest row of `rows` becomes the state. Used by tests and loadHubState.
export function buildHubStateFromRows(link, site, rows, nowMs = Date.now()) {
  let latest = null;
  for (const r of rows || []) { const n = normalizeReading(r); if (n && (!latest || n.recordedMs > latest.recordedMs)) latest = n; }
  return buildHubState(link, site, latest, nowMs);
}

// hubstate for one plant (never throws: unlinked on any failure).
export async function loadHubState(sb, plantId, nowMs = Date.now()) {
  try {
    const link = await getHubLink(sb, plantId);
    if (!link) return { ...UNLINKED_HUB, warnings: [] };
    const [site, latest] = await Promise.all([
      settleNull(() => getHubSite(sb, link.hub_site_id)),
      settleNull(async () => (await sb.from("comm_hub_readings").select("*").eq("site_id", link.hub_site_id).order("recorded_at", { ascending: false }).limit(1)).data),
    ]);
    return buildHubStateFromRows(link, site, latest, nowMs);
  } catch { return { ...UNLINKED_HUB, warnings: [] }; }
}

// Raw reconciliation input (admin debug): the newest raw rows of the last 5 minutes, summarized by hubReconFromRows. Never throws.
export async function loadHubRecon(sb, plantId, nowMs = Date.now()) {
  const startedAt = Date.now();
  try {
    const link = await getHubLink(sb, plantId);
    if (!link) return { linked: false };
    const since = new Date(nowMs - 5 * 60000).toISOString();
    const [site, rows] = await Promise.all([
      settleNull(() => getHubSite(sb, link.hub_site_id)),
      settleNull(async () => (await sb.from("comm_hub_readings").select("*").eq("site_id", link.hub_site_id).gte("recorded_at", since).order("recorded_at", { ascending: false }).limit(600)).data),
    ]);
    let list = rows;
    if (!list || !list.length) list = await settleNull(async () => (await sb.from("comm_hub_readings").select("*").eq("site_id", link.hub_site_id).order("recorded_at", { ascending: false }).limit(1)).data);
    return hubReconFromRows({ link, site, rows: list || [], nowMs, startedAt, fetchedAt: Date.now() });
  } catch (e) { return { linked: false, error: String(e.message || e) }; }
}

// All readings of a site between two UTC instants, oldest first, paged (Supabase returns at most 1000 rows per request).
export async function loadHubReadings(sb, siteId, fromMs, toMs) {
  const out = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await sb.from("comm_hub_readings").select("recorded_at,soc_pct,remaining_ah,total_ah,pack_voltage_v,pack_current_a,bank_b_a:decoded->can->>packCurrentA,bank_a_a:decoded->inverter->>packCurrentA,packs:decoded->device->>packsFound")
      .eq("site_id", siteId).gte("recorded_at", new Date(fromMs).toISOString()).lt("recorded_at", new Date(toMs).toISOString())
      .order("recorded_at", { ascending: true }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(error.message || "Comm Hub query failed");
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 7;

// {plantId, date | from,to} -> {linked, tz, from, to, series:[{t, soc, volts, amps, powerW, n}]}; t is "HH:mm" for one day, "YYYY-MM-DD HH:mm" otherwise.
export async function loadHubSeries(sb, plantId, { date, from, to } = {}) {
  const link = await getHubLink(sb, plantId);
  if (!link) return { linked: false, series: [] };
  const site = await settleNull(() => getHubSite(sb, link.hub_site_id));
  const tz = (site && site.timezone) || "America/New_York";
  const today = localParts(Date.now(), tz).date;
  let a = DATE_RE.test(String(from || date || "")) ? String(from || date) : today;
  let b = DATE_RE.test(String(to || "")) ? String(to) : a;
  if (b < a) b = a;
  const last = ymdAdd(a, MAX_DAYS - 1);
  if (b > last) b = last;
  const [fromMs, toMs] = rangeMs(a, b, tz);
  const rows = await loadHubReadings(sb, link.hub_site_id, fromMs, toMs);
  return { linked: true, siteName: (site && site.name) || link.hub_name || null, tz, from: a, to: b, series: bucketReadings(rows, tz, { multiDay: b !== a }) };
}

// {plantId, date, planSeries} -> {linked, date, rows:[{t, hubSoc, hubChargeW, inverterBatteryW}], totals}. planSeries = the plant Day series (battery W, + discharging).
export async function loadHubDay(sb, plantId, date, planSeries) {
  const s = await loadHubSeries(sb, plantId, { date });
  if (!s.linked) return { linked: false, rows: [], totals: null };
  const { rows, totals } = mergeHubDay(s.series, planSeries);
  return { linked: true, siteName: s.siteName, tz: s.tz, date: s.from, rows, totals };
}

// ---- SOC-based bank balance (lib/noah/bankbalance.js) ----------------------------------------------------------------------
// fetchDay(date) -> the Sol-Ark plant Day series rows [{t:"HH:mm", battery(+ discharging), ...}] for that site-local date (or null).
async function planFor(fetchDay, dates, tz) {
  const out = [];
  for (const date of dates) { const series = await settleNull(() => fetchDay(date)); out.push(...planPoints(series, date, tz)); }
  return out;
}

// Diagnostic summary of the hub CURRENT over a window (it undercounts at low current): mean V*A, per-bank mean amps, packsFound, share flagged partial.
export function hubCurrentSummary(readings) {
  const rs = (readings || []).filter((r) => r && Number.isFinite(r.recordedMs));
  const mean = (f) => { const v = rs.map(f).filter((x) => Number.isFinite(x)); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10 : null; };
  const w = rs.map((r) => r.powerW).filter((x) => Number.isFinite(x));
  const last = rs[rs.length - 1] || null;
  const partialN = rs.filter((r) => currentPartial(r.bankAA, r.bankBA)).length;
  return { meanW: w.length ? Math.round(w.reduce((a, b) => a + b, 0) / w.length) : null, meanBankBA: mean((r) => r.bankBA), meanBankAA: mean((r) => r.bankAA), packsFound: last ? last.packsFound : null, partialPct: rs.length ? Math.round(100 * partialN / rs.length) : null, n: rs.length };
}

// {plantId, windowMin} -> {linked, tz, ...bankBalance, hubCurrent}. Never throws on a missing Sol-Ark day (inverterNetW is then null).
export async function loadBankBalance(sb, plantId, windowMin, fetchDay, nowMs = Date.now()) {
  const link = await getHubLink(sb, plantId);
  if (!link) return { linked: false };
  const site = await settleNull(() => getHubSite(sb, link.hub_site_id));
  const tz = (site && site.timezone) || "America/New_York";
  const win = validWindow(windowMin);
  const fromMs = nowMs - win * 60000;
  const rows = await loadHubReadings(sb, link.hub_site_id, fromMs, nowMs + 1000);
  const readings = rows.map(normalizeReading).filter(Boolean);
  const dates = [...new Set([localParts(fromMs, tz).date, localParts(nowMs, tz).date])];
  const plan = await planFor(fetchDay, dates, tz);
  return { linked: true, tz, at: new Date(nowMs).toISOString(), ...bankBalance({ readings, plan, fromMs, toMs: nowMs, windowMin: win }), hubCurrent: hubCurrentSummary(readings) };
}

// {plantId, date} -> {linked, tz, date, rows, totals, note}. date defaults to the site-local today.
export async function loadBankHourly(sb, plantId, date, fetchDay, nowMs = Date.now()) {
  const link = await getHubLink(sb, plantId);
  if (!link) return { linked: false };
  const site = await settleNull(() => getHubSite(sb, link.hub_site_id));
  const tz = (site && site.timezone) || "America/New_York";
  const today = localParts(nowMs, tz).date;
  const d = DATE_RE.test(String(date || "")) ? String(date) : today;
  const [fromMs, toMs] = rangeMs(d, d, tz);
  const rows = await loadHubReadings(sb, link.hub_site_id, fromMs, toMs);
  const readings = rows.map(normalizeReading).filter(Boolean);
  const plan = await planFor(fetchDay, [d], tz);
  const maxHour = d === today ? localParts(nowMs, tz).h : 23;
  return { linked: true, tz, today, ...hourlyBalance({ readings, plan, date: d, tz, maxHour }) };
}

// One batched lookup for the fleet: {plantId: socPct} for linked plants with a fresh reading.
//   2 queries total: links for the plant ids, then recent readings for all linked sites.
export async function loadHubSocs(sb, plantIds, nowMs = Date.now()) {
  const out = {};
  try {
    const ids = (plantIds || []).map(String);
    if (!ids.length) return out;
    const { data: links } = await sb.from("noah_hub_links").select("plant_id,hub_site_id,enabled").in("plant_id", ids);
    const active = (links || []).filter((l) => l.enabled !== false);
    if (!active.length) return out;
    const siteIds = [...new Set(active.map((l) => l.hub_site_id))];
    const since = new Date(nowMs - 20 * 60000).toISOString();
    const { data: rows } = await sb.from("comm_hub_readings").select("site_id,recorded_at,soc_pct").in("site_id", siteIds).gte("recorded_at", since)
      .order("recorded_at", { ascending: false }).limit(45 * siteIds.length);
    const newest = new Map();
    for (const r of rows || []) if (!newest.has(r.site_id) && Number.isFinite(Number(r.soc_pct))) newest.set(r.site_id, Number(r.soc_pct));
    for (const l of active) if (newest.has(l.hub_site_id)) out[l.plant_id] = newest.get(l.hub_site_id);
  } catch { /* fleet degrades to the inverter SOC */ }
  return out;
}

// Admin: comm_hub_sites for the picker, with last reading age.
export async function listHubSites(sb, nowMs = Date.now()) {
  const { data, error } = await sb.from("comm_hub_sites").select("id,name,timezone,last_reading_at,stale_after_minutes").order("name");
  if (error) throw new Error(error.message || "Cannot read comm_hub_sites");
  return (data || []).map((s) => ({ id: s.id, name: s.name, timezone: s.timezone, lastReadingAt: s.last_reading_at,
    ageSec: s.last_reading_at ? Math.round((nowMs - Date.parse(s.last_reading_at)) / 1000) : null, staleAfterMin: s.stale_after_minutes }));
}

// Admin: set or clear the link. hubSiteId null removes it. Returns {linked, hubSiteId, hubName}.
export async function setHubLink(sb, { plantId, hubSiteId, userId }) {
  if (!hubSiteId) {
    const { error } = await sb.from("noah_hub_links").delete().eq("plant_id", String(plantId));
    if (error) throw new Error(error.message);
    return { linked: false, hubSiteId: null, hubName: null };
  }
  const site = await getHubSite(sb, hubSiteId);
  if (!site) throw Object.assign(new Error("Comm Hub site not found"), { code: 404 });
  const { error } = await sb.from("noah_hub_links").upsert({ plant_id: String(plantId), hub_site_id: hubSiteId, hub_name: site.name, enabled: true, created_by: userId || null }, { onConflict: "plant_id" });
  if (error) throw new Error(error.message);
  return { linked: true, hubSiteId, hubName: site.name };
}

export { hubUsable };

// Does this Sol-Ark account list the plant? Cached 10 minutes per account+plant (a hit means it did).
const ownCache = new Map();
export async function ownsPlant(acct, plantId, listPlants) {
  const key = `${acct.id}:${plantId}`;
  const hit = ownCache.get(key);
  if (hit && hit > Date.now()) return true;
  const list = await listPlants(acct);
  const ok = (list || []).some((p) => String(p.id) === String(plantId));
  if (ok) ownCache.set(key, Date.now() + 10 * 60000);
  return ok;
}
