// Server-side glue for the per-inverter day endpoint: catalog access, the day/month energy shape, free parameter charts, the scan.
// Takes the Sol-Ark client `c` and the Supabase admin client `sb` as arguments (so it stays testable). Never logs or stores tokens.
import { ALT_BASE, DEFAULT_BASE, SolArkError } from "./solark.js";
import { normalizeInverterDay, buildDayRows, aggregateDaily, idsForRoles, buildCatalog, attributeSeries, catalogRow, scanRange, pointLabel, hasDatePart, DEFAULT_PARAMS, splitTime,
  detectFamily, buildFamilyDay, buildFamilyMonth, FAMILY_DAY_IDS, FAMILY_ENERGY_IDS } from "./invday.js";
import { pool } from "./sweep.js";

export const ymdAdd = (ymd, days) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
export const daysBetween = (from, to) => { const out = [from]; while (out[out.length - 1] < to && out.length < 400) out.push(ymdAdd(out[out.length - 1], 1)); return out; };
const monthEnd = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

// 5-minute cache of the catalog rows (one table for every account).
let _cat = { at: 0, rows: null };
export async function loadCatalogRows(sb, { fresh = false } = {}) {
  if (!fresh && _cat.rows && Date.now() - _cat.at < 5 * 60000) return _cat.rows;
  const { data, error } = await sb.from("noah_param_catalog").select("param_id,model,label,unit,sample,category").order("param_id").limit(5000);
  if (error) return _cat.rows || [];
  _cat = { at: Date.now(), rows: data || [] };
  return _cat.rows;
}
export const dropCatalogCache = () => { _cat = { at: 0, rows: null }; };

const todayUtc = () => new Date().toISOString().slice(0, 10);
const CHUNK = 20; // ids per request (the scan showed 20 per request is safe)

// Finished days never change: cache the normalized per-day answer per (sn, date, ids), bounded, per server instance.
const _days = new Map();
const cacheKey = (sn, d, ids) => `${sn}|${d}|${ids.join(",")}`;
const finished = (d) => d < ymdAdd(todayUtc(), -1); // keep at least two calendar days of slack for plant time zones
function cachePut(k, v) { _days.set(k, v); if (_days.size > 400) _days.delete(_days.keys().next().value); }
export const dropDayCache = () => _days.clear();

// One request or, when the range answer cannot be used, one request per day (4 at a time, finished days cached).
// ids are split in chunks of 20. Returns {series (normalized, ids kept), mode, errors, shape, days}.
export async function fetchRange(c, sn, { from, to, ids }) {
  const want = ids && ids.length ? [...new Set(ids)] : DEFAULT_PARAMS;
  const chunks = [];
  for (let i = 0; i < want.length; i += CHUNK) chunks.push(want.slice(i, i + CHUNK));
  const days = daysBetween(from, to);
  const errors = [];
  let bases = [ALT_BASE, DEFAULT_BASE];
  const once = async (date, edate, params) => {
    const r = await c.inverterDayRaw(sn, { date, edate, params, bases });
    if (!r.ok) { errors.push(r.msg || `HTTP ${r.status}`); return null; }
    bases = [r.base, ...bases.filter((b) => b !== r.base)];
    return normalizeInverterDay(r.json.data !== undefined ? r.json.data : r.json);
  };
  const oneDay = async (d, params) => {
    const k = cacheKey(sn, d, params);
    if (finished(d) && _days.has(k)) return _days.get(k);
    const r = await once(d, d, params);
    if (r && finished(d)) cachePut(k, r);
    return r;
  };
  // A range answer is trusted when it carries several dates and reaches (about) the last requested day.
  const rangeOk = (r) => {
    if (!r || !r.series.length || !hasDatePart(r.series)) return false;
    const dates = new Set(r.series.flatMap((s) => s.points.map((p) => splitTime(p.t).date).filter(Boolean)));
    const last = [...dates].sort().pop();
    return dates.size >= Math.min(days.length, 2) && last >= ymdAdd(to < todayUtc() ? to : todayUtc(), -2);
  };
  async function runChunk(params) {
    if (days.length > 1) {
      const r = await once(from, to, params);
      if (rangeOk(r)) return { series: r.series, mode: "range", shape: r.shape };
    }
    const per = [];
    let shape = null;
    for (let i = 0; i < days.length; i += 4) {
      const part = await Promise.all(days.slice(i, i + 4).map(async (d) => ({ d, r: await oneDay(d, params) })));
      for (const { d, r } of part) if (r) { shape = shape || r.shape; per.push({ d, r }); }
    }
    // Merge day by day: same series (id, else label) concatenated; every point gets its day when the clock has none.
    const merged = new Map();
    for (const { d, r } of per) for (const s of r.series) {
      const k = s.id != null ? `i${s.id}` : `l${s.label}`;
      if (!merged.has(k)) merged.set(k, { ...s, points: [] });
      const m = merged.get(k);
      for (const p of s.points) { const sp = splitTime(p.t); m.points.push({ t: sp.date ? p.t : sp.hm ? `${d} ${sp.hm}` : p.t, v: p.v }); }
    }
    return { series: [...merged.values()], mode: "perday", shape };
  }
  const { out } = await pool(chunks.map((params) => () => runChunk(params)), 2, Date.now() + 55000);
  const series = out.flatMap((o) => o.series);
  return { series, mode: (out[0] && out[0].mode) || "perday", errors, shape: (out.find((o) => o.shape) || {}).shape || null, days };
}

// inverterenergy kind=day|month for ONE inverter. Same shape the plant energy panel already draws; empty series when Sol-Ark says no.
// The 15K family (ids 16, 20, 21, 23, 29, 78, 600..602 answer with data) uses the explicit role map; any other family falls back to the
// catalog regex roles. Month = the "energy today" counters over the month (one range request when Sol-Ark honors edate, else one per day).
export async function inverterEnergyFromDay(c, sn, kind, date, catalogRows, model = "") {
  const base = { sn, kind, unit: kind === "day" ? "W" : "kWh", series: [], totals: null, labels: [], breakdown: {}, strings: [], sources: {} };
  const sum = (rows, f) => rows.reduce((s, x) => s + (x[f] || 0), 0);
  const totalsOf = (rows) => ({ pv: sum(rows, "pv"), pvDc: sum(rows, "pvDc") || sum(rows, "pv"), micro: sum(rows, "micro"), load: sum(rows, "load"), grid: sum(rows, "grid"), export: sum(rows, "export"), charge: sum(rows, "charge"), discharge: sum(rows, "discharge") });
  const src = (r, rows, extra = {}) => ({ inverterday: { ok: rows.length > 0, shape: r.shape, mode: r.mode, errors: r.errors.slice(0, 3), ...extra } });
  try {
    if (kind === "day") {
      let r = await fetchRange(c, sn, { from: date, to: date, ids: FAMILY_DAY_IDS });
      const family = detectFamily(r.series);
      if (family) {
        const built = buildFamilyDay(r.series, { multi: false, date });
        return { ...base, series: built.series, strings: built.strings, labels: r.series.map((s) => s.label), source: "inverterday", family, used: built.used, params: FAMILY_DAY_IDS, sources: src(r, built.series, { family }) };
      }
      const ids = idsForRoles(buildCatalog(catalogRows, model, { dedupe: false }).params);
      r = await fetchRange(c, sn, { from: date, to: date, ids });
      const built = buildDayRows(r.series, { multi: false });
      return { ...base, series: built.series, strings: built.strings, labels: r.series.map((s) => s.label), source: "inverterday", family: null, used: built.used, params: ids, sources: src(r, built.series, { family: null }) };
    }
    if (kind === "month") {
      const from = `${date}-01`, end = monthEnd(date), to = end > todayUtc() ? todayUtc() : end;
      if (to < from) return { ...base, sources: { inverterday: { ok: false, errors: ["Month is in the future"] } } };
      const r = await fetchRange(c, sn, { from, to, ids: FAMILY_ENERGY_IDS });
      const rows = buildFamilyMonth(r.series);
      if (rows.length) return { ...base, series: rows, totals: totalsOf(rows), source: "inverterday", family: "strog", used: { family: "strog", ids: FAMILY_ENERGY_IDS }, params: FAMILY_ENERGY_IDS, sources: src(r, rows, { family: "strog" }) };
      // Not the 15K family: integrate the catalog-role power rows instead.
      const ids = idsForRoles(buildCatalog(catalogRows, model, { dedupe: false }).params);
      const r2 = await fetchRange(c, sn, { from, to, ids });
      const built = buildDayRows(r2.series, { multi: true, dayFallback: from });
      const rows2 = aggregateDaily(built.series);
      return { ...base, series: rows2, totals: totalsOf(rows2), source: "inverterday", family: null, used: built.used, params: ids, sources: src(r2, rows2, { family: null }) };
    }
  } catch (e) {
    if (e instanceof SolArkError && e.status === 401) throw e;
    return { ...base, sources: { inverterday: { ok: false, errors: [String(e.message || e).slice(0, 200)] } } };
  }
  return { ...base, sources: { inverterday: { ok: false, errors: [`Per-inverter ${kind} history is not derived from the day endpoint`] } } };
}

// Explorer: chosen catalog ids over date..edate. -> {sn, from, to, mode, series:[{key,id,label,unit,points:[{t,v}]}], errors}
export async function inverterParams(c, sn, { from, to, ids, catalogRows, model = "" }) {
  const cat = Object.fromEntries(buildCatalog(catalogRows, model, { dedupe: false }).params.filter((p) => ids.includes(p.id)).map((p) => [p.id, p]));
  const r = await fetchRange(c, sn, { from, to, ids });
  const multi = from !== to;
  const series = attributeSeries(r.series, ids, cat).map((s) => ({ ...s, points: s.points.map((p) => ({ t: pointLabel(p.t, { multi, dayFallback: from }), v: p.v })) }));
  return { sn, from, to, mode: r.mode, shape: r.shape, series, errors: r.errors.slice(0, 5) };
}

// One scan call: ids from..to against one inverter. Upserts what answered into noah_param_catalog. -> {done, next, params, errors, firstRaw, ...}
export async function runParamScan(c, sb, { sn, model = "", from, to, date, budgetMs = 45000 }) {
  let bases = [ALT_BASE, DEFAULT_BASE];
  const fetchBatch = async (ids) => {
    const r = await c.inverterDayRaw(sn, { date, edate: date, params: ids, bases });
    if (r.ok) bases = [r.base, ...bases.filter((b) => b !== r.base)];
    if (!r.ok) return { ok: false, status: r.status, msg: r.msg };
    const n = normalizeInverterDay(r.json.data !== undefined ? r.json.data : r.json);
    return { ok: true, status: r.status, raw: r.json, series: n.series, shape: n.shape };
  };
  const res = await scanRange({ from, to, batch: 20, concurrency: 4, fetchBatch, deadline: Date.now() + budgetMs });
  const rows = [...res.found.entries()].map(([id, s]) => catalogRow(id, s, model));
  let saved = false, saveError = null;
  if (rows.length) {
    const { error } = await sb.from("noah_param_catalog").upsert(rows, { onConflict: "param_id,model" });
    if (error) saveError = error.message; else { saved = true; dropCatalogCache(); }
  }
  const params = rows.map((r) => ({ id: r.param_id, label: r.label, unit: r.unit, category: r.category, sample: r.sample }));
  return { ...res, rows, params, saved, saveError };
}
