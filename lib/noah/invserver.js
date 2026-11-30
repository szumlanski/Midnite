// Server-side glue for the per-inverter day endpoint: catalog access, the day/month energy shape, free parameter charts, the scan.
// Takes the Sol-Ark client `c` and the Supabase admin client `sb` as arguments (so it stays testable). Never logs or stores tokens.
import { ALT_BASE, DEFAULT_BASE, SolArkError } from "./solark.js";
import { normalizeInverterDay, buildDayRows, aggregateDaily, idsForRoles, buildCatalog, attributeSeries, catalogRow, scanRange, pointLabel, hasDatePart, DEFAULT_PARAMS, splitTime } from "./invday.js";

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

// One request or, when the range answer cannot be used, one request per day. Returns {series (normalized, ids kept), mode, errors, bases}.
export async function fetchRange(c, sn, { from, to, ids }) {
  const params = ids.length ? ids : DEFAULT_PARAMS;
  const days = daysBetween(from, to);
  const errors = [];
  let bases = [ALT_BASE, DEFAULT_BASE];
  const once = async (date, edate) => {
    const r = await c.inverterDayRaw(sn, { date, edate, params, bases });
    if (!r.ok) { errors.push(r.msg || `HTTP ${r.status}`); return null; }
    bases = [r.base, ...bases.filter((b) => b !== r.base)];
    return normalizeInverterDay(r.json.data !== undefined ? r.json.data : r.json);
  };
  if (days.length > 1) {
    const r = await once(from, to);
    // The range answer must carry dates, else several days collapse onto one clock.
    if (r && r.series.length && hasDatePart(r.series)) return { series: r.series, mode: "range", errors, shape: r.shape, days };
  }
  const per = [];
  let shape = null;
  for (let i = 0; i < days.length; i += 4) {
    const part = await Promise.all(days.slice(i, i + 4).map(async (d) => ({ d, r: await once(d, d) })));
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
  return { series: [...merged.values()], mode: "perday", errors, shape, days };
}

// inverterenergy kind=day|month for ONE inverter. Same shape the plant energy panel already draws; empty series when Sol-Ark says no.
export async function inverterEnergyFromDay(c, sn, kind, date, catalogRows, model = "") {
  const ids = idsForRoles(buildCatalog(catalogRows, model).params);
  const base = { sn, kind, unit: kind === "day" ? "W" : "kWh", series: [], totals: null, labels: [], breakdown: {}, strings: [], sources: {} };
  try {
    if (kind === "day") {
      const r = await fetchRange(c, sn, { from: date, to: date, ids });
      const built = buildDayRows(r.series, { multi: false });
      return { ...base, series: built.series, strings: built.strings, labels: r.series.map((s) => s.label), source: "inverterday", used: built.used, params: ids, sources: { inverterday: { ok: built.series.length > 0, shape: r.shape, mode: r.mode, errors: r.errors.slice(0, 3) } } };
    }
    if (kind === "month") {
      const from = `${date}-01`, to = monthEnd(date);
      const r = await fetchRange(c, sn, { from, to, ids });
      const built = buildDayRows(r.series, { multi: true, dayFallback: from });
      const rows = aggregateDaily(built.series);
      const sum = (f) => rows.reduce((s, x) => s + (x[f] || 0), 0);
      return { ...base, series: rows, totals: { pv: sum("pv"), pvDc: sum("pv"), micro: 0, load: sum("load"), grid: sum("grid"), export: sum("export"), charge: sum("charge"), discharge: sum("discharge") },
        source: "inverterday", used: built.used, params: ids, sources: { inverterday: { ok: rows.length > 0, shape: r.shape, mode: r.mode, errors: r.errors.slice(0, 3) } } };
    }
  } catch (e) {
    if (e instanceof SolArkError && e.status === 401) throw e;
    return { ...base, sources: { inverterday: { ok: false, errors: [String(e.message || e).slice(0, 200)] } } };
  }
  return { ...base, sources: { inverterday: { ok: false, errors: [`Per-inverter ${kind} history is not derived from the day endpoint`] } } };
}

// Explorer: chosen catalog ids over date..edate. -> {sn, from, to, mode, series:[{key,id,label,unit,points:[{t,v}]}], errors}
export async function inverterParams(c, sn, { from, to, ids, catalogRows, model = "" }) {
  const cat = Object.fromEntries(buildCatalog(catalogRows, model).params.filter((p) => ids.includes(p.id)).map((p) => [p.id, p]));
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
