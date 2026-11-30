// Per-inverter history from the MySolArk web app endpoint (pure: no fetch, no Supabase).
//   GET /api/v1/inverter/{sn}/day?sn=&date=&edate=&lan=en&params=16,18,29,600,601,602,44,45,23   (host p2.api.solarkcloud.com)
// The REQUEST is VERIFIED (copied from a real web request, 2026-11-30). The RESPONSE SHAPE is UNVERIFIED: the normalizer
// accepts several shapes (infos[{label,unit,records}], wide rows, keyed by id, columns+rows) and keeps unknowns under `extra`.
// The id to name catalog is not known either: the admin "paramscan" action discovers it and stores it in noah_param_catalog.
import { pool } from "./sweep.js";

export const DEFAULT_PARAMS = [16, 18, 29, 600, 601, 602, 44, 45, 23];

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const numOr = (v) => { if (v == null || v === "" || typeof v === "boolean") return null; const n = typeof v === "string" ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };
const pickKey = (o, keys) => keys.find((k) => o && o[k] != null && o[k] !== "");
const get = (o, keys) => { const k = pickKey(o, keys); return k == null ? undefined : o[k]; };

const ID_KEYS = ["id", "paramId", "param", "paramNo", "paramCode", "columnId", "column", "code", "key"];
const LABEL_KEYS = ["label", "name", "title", "paramName", "columnName", "desc", "description"];
const UNIT_KEYS = ["unit", "units", "uom"];
const REC_KEYS = ["records", "record", "points", "values", "data", "list", "rows"];
const TIME_KEYS = ["time", "t", "date", "dateTime", "dataTime", "collectTime", "updateTime", "ts", "timestamp", "x", "label"];
const VAL_KEYS = ["value", "v", "val", "y", "data"];
const LIST_KEYS = ["infos", "series", "lines", "items", "params", "list", "columns", "records", "record", "rows", "data"];

const idOf = (v) => { if (v == null || v === "") return null; if (typeof v === "number") return Number.isInteger(v) ? v : null; return /^\d+$/.test(String(v).trim()) ? Number(v) : null; };

function pointsFrom(recs) {
  const out = [];
  for (const r of Array.isArray(recs) ? recs : []) {
    if (Array.isArray(r)) { out.push({ t: r[0], v: numOr(r[1]) }); continue; }
    if (isObj(r)) {
      const tk = pickKey(r, TIME_KEYS);
      if (tk == null) continue;
      const vk = pickKey(r, VAL_KEYS.filter((k) => k !== tk));
      out.push({ t: r[tk], v: vk == null ? null : numOr(r[vk]) });
    }
  }
  return out;
}

function seriesFromItem(item, fallbackKey) {
  if (!isObj(item)) return null;
  const recKey = REC_KEYS.find((k) => Array.isArray(item[k]));
  if (!recKey) return null;
  const points = pointsFrom(item[recKey]);
  const idRaw = get(item, ID_KEYS);
  let id = idOf(idRaw);
  let key = id == null && idRaw != null ? String(idRaw) : null;
  if (id == null && key == null && fallbackKey != null) { id = idOf(fallbackKey); if (id == null) key = String(fallbackKey); }
  const label = get(item, LABEL_KEYS);
  const unit = get(item, UNIT_KEYS);
  const used = new Set([...ID_KEYS, ...LABEL_KEYS, ...UNIT_KEYS, recKey]);
  const extra = Object.fromEntries(Object.entries(item).filter(([k, v]) => !used.has(k) && (v == null || typeof v !== "object")));
  return { id, key, label: label != null ? String(label) : key || (id != null ? `Parameter ${id}` : "Unnamed"), unit: unit != null && unit !== "" ? String(unit) : null, points, ...(Object.keys(extra).length ? { extra } : {}) };
}

// Wide rows: [{time, "16": 1200, "18": 40}] or [{time, pac: 1200}]. Every numeric field becomes a series.
function seriesFromWide(rows) {
  const first = rows.find(isObj);
  if (!first) return [];
  const tk = pickKey(first, TIME_KEYS.filter((k) => k !== "label" && k !== "x")) || pickKey(first, TIME_KEYS);
  if (tk == null) return [];
  const fields = new Map();
  for (const r of rows) {
    if (!isObj(r) || r[tk] == null) continue;
    for (const [k, v] of Object.entries(r)) {
      if (k === tk) continue;
      const n = numOr(v);
      if (n == null && !fields.has(k)) continue;
      if (!fields.has(k)) fields.set(k, []);
      fields.get(k).push({ t: r[tk], v: n });
    }
  }
  return [...fields.entries()].map(([k, points]) => ({ id: idOf(k), key: idOf(k) == null ? k : null, label: idOf(k) == null ? k : `Parameter ${k}`, unit: null, points }));
}

// columns:[{id,label,unit}|string], rows:[[time, v1, v2...]] (or times:[..] + values:[[..],[..]])
function seriesFromColumns(d) {
  const cols = Array.isArray(d.columns) ? d.columns : Array.isArray(d.headers) ? d.headers : null;
  const rows = Array.isArray(d.rows) ? d.rows : Array.isArray(d.records) ? d.records : null;
  if (!cols || !rows || !rows.every(Array.isArray)) return [];
  const meta = cols.map((c) => (isObj(c) ? c : { label: String(c) }));
  const timeCol = meta.findIndex((m) => /^(time|date|t)$/i.test(String(m.label || m.name || m.id || "")));
  const ti = timeCol >= 0 ? timeCol : 0;
  return meta.map((m, i) => {
    if (i === ti) return null;
    const idRaw = get(m, ID_KEYS);
    return { id: idOf(idRaw), key: idOf(idRaw) == null && idRaw != null ? String(idRaw) : null, label: String(get(m, LABEL_KEYS) ?? idRaw ?? `Column ${i}`), unit: get(m, UNIT_KEYS) ?? null,
      points: rows.map((r) => ({ t: r[ti], v: numOr(r[i]) })) };
  }).filter(Boolean);
}

// {"16": [{time,value}], "18": {label, unit, records:[...]}}
function seriesFromKeyed(d) {
  const out = [];
  for (const [k, v] of Object.entries(d)) {
    if (LIST_KEYS.includes(k) && !/^\d+$/.test(k)) continue; // lists were tried already
    if (Array.isArray(v) && v.length && (isObj(v[0]) || Array.isArray(v[0]))) {
      const pts = pointsFrom(v);
      if (pts.length) out.push({ id: idOf(k), key: idOf(k) == null ? k : null, label: idOf(k) == null ? k : `Parameter ${k}`, unit: null, points: pts });
    } else if (isObj(v)) { const s = seriesFromItem(v, k); if (s) out.push(s); }
  }
  return out;
}

const unwrap = (d) => (isObj(d) && d.data != null && !LIST_KEYS.slice(0, -1).some((k) => d[k] != null) && (isObj(d.data) || Array.isArray(d.data)) ? unwrap(d.data) : d);

// -> {series:[{id, key, label, unit, points:[{t,v}], extra?}], shape, keys:[top-level keys], extra:{...unknown primitives}}
export function normalizeInverterDay(data) {
  const d = unwrap(data);
  const out = { series: [], shape: "none", keys: isObj(d) ? Object.keys(d) : Array.isArray(d) ? [`[array:${d.length}]`] : [], extra: {} };
  if (d == null) return out;
  const accept = (series, shape) => { const ok = series.filter((s) => s.points.length); if (ok.length) { out.series = ok; out.shape = shape; return true; } return false; };
  const lists = [];
  if (Array.isArray(d)) lists.push(["array", d]);
  else if (isObj(d)) for (const k of LIST_KEYS) if (Array.isArray(d[k])) lists.push([k, d[k]]);
  for (const [k, list] of lists) {
    const items = list.map((x) => seriesFromItem(x)).filter(Boolean);
    if (items.length && accept(items, `list:${k}`)) break;
  }
  if (!out.series.length && isObj(d)) {
    if (accept(seriesFromColumns(d), "columns")) { /* done */ }
    else for (const [k, list] of lists) if (list.length && list.every(isObj) && accept(seriesFromWide(list), `wide:${k}`)) break;
  }
  if (!out.series.length && Array.isArray(d) && d.every(isObj)) accept(seriesFromWide(d), "wide:array");
  if (!out.series.length && isObj(d)) accept(seriesFromKeyed(d), "keyed");
  if (isObj(d)) for (const [k, v] of Object.entries(d)) if (v == null || typeof v !== "object") out.extra[k] = v;
  return out;
}

// ── time helpers ────────────────────────────────────────────────────────────
// "2026-11-30 08:15:00" | "2026-11-30T08:15" | "08:15" | epoch -> {date: "YYYY-MM-DD"|null, hm: "HH:mm"|null}
export function splitTime(raw) {
  if (raw == null || raw === "") return { date: null, hm: null };
  if (typeof raw === "number" || /^\d{10,13}$/.test(String(raw))) {
    const n = Number(raw);
    const iso = new Date(n < 1e12 ? n * 1000 : n).toISOString();
    return { date: iso.slice(0, 10), hm: iso.slice(11, 16) };
  }
  const s = String(raw).trim();
  const m = /^(?:(\d{4}-\d{2}-\d{2})[ T])?(\d{1,2}):(\d{2})/.exec(s);
  if (m) return { date: m[1] || null, hm: `${m[2].padStart(2, "0")}:${m[3]}` };
  const d = /^(\d{4}-\d{2}-\d{2})$/.exec(s);
  return { date: d ? d[1] : null, hm: null };
}
// Label for a point: single day -> "HH:mm"; multi day -> "YYYY-MM-DD HH:mm" (the date comes from the point, else `dayFallback`).
export function pointLabel(raw, { multi = false, dayFallback = null } = {}) {
  const { date, hm } = splitTime(raw);
  if (!hm) return String(raw);
  if (!multi) return hm;
  const day = date || dayFallback;
  return day ? `${day} ${hm}` : hm;
}
export const hasDatePart = (series) => series.some((s) => s.points.some((p) => splitTime(p.t).date));

export const lastValue = (points) => { for (let i = points.length - 1; i >= 0; i--) if (Number.isFinite(points[i].v)) return points[i].v; return null; };

// ── categories ──────────────────────────────────────────────────────────────
export const CATEGORIES = ["PV", "Grid", "Load", "Battery", "Output", "Generator", "Temperature", "Energy today", "Energy total", "Frequency", "Voltage", "Current", "Other"];

export function categorize(label, unit) {
  const l = String(label || "").toLowerCase(), u = String(unit || "").trim().toLowerCase();
  if (/temp/.test(l) || /^(°c|℃|c|°f|f)$/.test(u)) return "Temperature";
  if (/freq|\bhz\b|\bfac\b/.test(l) || u === "hz") return "Frequency";
  if (/^(kwh|wh|mwh)$/.test(u) || /energy|yield|\bkwh\b/.test(l) || (/today|daily|total|lifetime|cumul/.test(l) && !/power|volt|curr|soc/.test(l) && u !== "w" && u !== "kw")) {
    return /total|lifetime|cumul|all.?time/.test(l) ? "Energy total" : "Energy today";
  }
  if (/gen\b|generator/.test(l)) return "Generator";
  if (u === "v" || /volt|\bv(pv|ac|bat|bus|grid)\d*\b|vac\d*|vpv\d*/.test(l)) return "Voltage";
  if (u === "a" || /current|\bamp\b|\bi(pv|ac|bat)\d*\b|ipv\d*|iac\d*/.test(l)) return "Current";
  if (/\bpv\b|pv\s*\d|mppt|solar|photovolt|string|dc power/.test(l)) return "PV";
  if (/batt|soc|soh|bms|charge|discharge/.test(l)) return "Battery";
  if (/grid|meter|export|import|feed|utility/.test(l)) return "Grid";
  if (/load|consum|eps|backup|home/.test(l)) return "Load";
  if (/output|inverter|\bac\b|apparent|reactive|power factor/.test(l)) return "Output";
  return "Other";
}

// ── roles (what the Day chart needs) ─────────────────────────────────────────
const NOT_POWER = /volt|current|freq|temp|energy|today|daily|yield|kwh|cycle|status|mode|limit|\bsoh\b|health|capacity|time|count|lifetime|total\s*(energy|prod|yield|gen)/i;
const BAD_UNIT = /^(v|a|hz|c|°c|℃|kwh|wh|ah|va|var)$/i;

// -> {role: "soc"|"string"|"battery"|"grid"|"load"|"pv", index?} or null. Power roles need a power-like (or missing) unit.
export function roleOf(label, unit) {
  const l = String(label || "").trim();
  const u = String(unit || "").trim();
  if (/\bsoc\b|state of charge/i.test(l) && !/limit|setting/i.test(l)) return { role: "soc" };
  if (NOT_POWER.test(l) || BAD_UNIT.test(u)) return null;
  const s = /^(?:input\s*)?(pv|mppt|string)\s*-?\s*(\d+)\b/i.exec(l);
  if (s && !/grid|load|batt/i.test(l)) return { role: "string", index: Number(s[2]) };
  if (/batt/i.test(l)) return { role: "battery" };
  if (/grid|meter|utility/i.test(l)) return { role: "grid" };
  if (/load|consum|\beps\b|backup/i.test(l)) return { role: "load" };
  if (/\bpv\b|solar|photovolt|dc power|mppt/i.test(l)) return { role: "pv" };
  return null;
}
const rolePref = (s) => (/total|sum/i.test(s.label) ? 0 : 1) * 100 + String(s.label).length;
const toW = (unit) => (/^kw$/i.test(String(unit || "").trim()) ? 1000 : 1);

// Pick the series that feeds each Day-chart role. -> {pv, load, grid, battery, soc, strings:[{index, ...series}]} (series objects or null)
export function mapRoles(series) {
  const by = { pv: [], load: [], grid: [], battery: [], soc: [] }, strings = [];
  for (const s of series || []) {
    const r = roleOf(s.label, s.unit);
    if (!r) continue;
    if (r.role === "string") strings.push({ ...s, index: r.index }); else by[r.role].push(s);
  }
  const best = (l) => (l.length ? [...l].sort((a, b) => rolePref(a) - rolePref(b))[0] : null);
  // A bare "PV Power" wins over the sum of strings; strings only draw the per-string areas.
  const byIndex = new Map();
  for (const s of strings) if (!byIndex.has(s.index)) byIndex.set(s.index, s);
  return { pv: best(by.pv), load: best(by.load), grid: best(by.grid), battery: best(by.battery), soc: best(by.soc), strings: [...byIndex.values()].sort((a, b) => a.index - b.index) };
}

// Param ids to request: the catalog's role matches (strings capped at 6) plus the web app's own list.
export function idsForRoles(catalog) {
  const ids = new Set(DEFAULT_PARAMS);
  const cands = (catalog || []).map((p) => ({ id: p.id ?? p.param_id, label: p.label, unit: p.unit, role: roleOf(p.label, p.unit) })).filter((p) => p.role && p.id != null);
  for (const role of ["pv", "load", "grid", "battery", "soc"]) {
    const l = cands.filter((p) => p.role.role === role).sort((a, b) => rolePref(a) - rolePref(b));
    if (l[0]) ids.add(Number(l[0].id));
  }
  for (const p of cands.filter((x) => x.role.role === "string").sort((a, b) => a.role.index - b.role.index).slice(0, 6)) ids.add(Number(p.id));
  return [...ids];
}

// Role series -> Day rows [{t, pv, pvDc, load, grid, battery, soc}] (W, signed grid +import, battery +discharge) and PV strings.
// Sign conventions on this endpoint are UNVERIFIED: assumed to match the plant day series.
export function buildDayRows(series, { multi = false, dayFallback = null } = {}) {
  const m = mapRoles(series);
  const rows = new Map();
  const put = (field, s) => {
    if (!s) return;
    const k = toW(s.unit);
    for (const p of s.points) {
      if (!Number.isFinite(p.v)) continue;
      const t = pointLabel(p.t, { multi, dayFallback });
      const row = rows.get(t) || { t };
      row[field] = field === "soc" ? p.v : p.v * k;
      rows.set(t, row);
    }
  };
  put("pv", m.pv); put("load", m.load); put("grid", m.grid); put("battery", m.battery); put("soc", m.soc);
  // No total PV series: sum the strings.
  if (!m.pv && m.strings.length) {
    for (const s of m.strings) { const k = toW(s.unit); for (const p of s.points) { if (!Number.isFinite(p.v)) continue; const t = pointLabel(p.t, { multi, dayFallback }); const row = rows.get(t) || { t }; row.pv = (row.pv || 0) + p.v * k; rows.set(t, row); } }
  }
  const out = [...rows.values()].sort((a, b) => String(a.t).localeCompare(String(b.t)));
  for (const r of out) if (r.pv != null) r.pvDc = r.pv;
  const strings = m.strings.map((s) => ({ label: s.label, unit: "W", series: s.points.filter((p) => Number.isFinite(p.v)).map((p) => ({ t: pointLabel(p.t, { multi, dayFallback }), value: p.v * toW(s.unit) })), total: 0 }));
  const used = { pv: m.pv && m.pv.label, load: m.load && m.load.label, grid: m.grid && m.grid.label, battery: m.battery && m.battery.label, soc: m.soc && m.soc.label, strings: m.strings.map((s) => s.label) };
  return { series: out, strings, used };
}

// Daily kWh from power rows ("YYYY-MM-DD HH:mm" in t): month view per inverter derived from the day endpoint over a date range.
export function aggregateDaily(rows) {
  const byDay = new Map();
  for (const r of rows) {
    const { date } = splitTime(r.t);
    if (!date) continue;
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(r);
  }
  const out = [];
  for (const [date, list] of [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const mins = list.map((r) => { const h = splitTime(r.t).hm; return h ? Number(h.slice(0, 2)) * 60 + Number(h.slice(3)) : null; }).filter((x) => x != null);
    const diffs = mins.slice(1).map((m, i) => m - mins[i]).filter((x) => x > 0).sort((a, b) => a - b);
    const step = (diffs.length ? diffs[Math.floor(diffs.length / 2)] : 5) / 60;
    const row = { t: String(Number(date.slice(8))), date, pv: 0, load: 0, grid: 0, export: 0, charge: 0, discharge: 0 };
    for (const r of list) {
      const k = step / 1000;
      row.pv += (r.pv || 0) * k; row.load += (r.load || 0) * k;
      if (r.grid > 0) row.grid += r.grid * k; else if (r.grid < 0) row.export += -r.grid * k;
      if (r.battery > 0) row.discharge += r.battery * k; else if (r.battery < 0) row.charge += -r.battery * k;
    }
    out.push(row);
  }
  return out;
}

// ── catalog ──────────────────────────────────────────────────────────────────
export function catalogRow(id, s, model = "") {
  const label = s && s.label && !/^Parameter \d+$/.test(s.label) ? s.label : `Parameter ${id}`;
  return { param_id: id, model, label, unit: (s && s.unit) || null, sample: s ? lastValue(s.points) : null, category: categorize(label, s && s.unit), updated_at: new Date().toISOString() };
}

// Rows from noah_param_catalog -> {params:[{id,label,unit,sample,category,model}], groups:[{category, items}], count}. One entry per id; the plant's model wins.
export function buildCatalog(rows, model = "") {
  const best = new Map();
  for (const r of rows || []) {
    const id = Number(r.param_id);
    if (!Number.isFinite(id)) continue;
    const score = r.model === model && model ? 2 : r.model === "" ? 1 : 0;
    const cur = best.get(id);
    if (!cur || score > cur.score) best.set(id, { score, r });
  }
  const params = [...best.entries()].map(([id, { r }]) => ({ id, label: r.label || `Parameter ${id}`, unit: r.unit || null, sample: r.sample == null ? null : Number(r.sample), category: r.category || categorize(r.label, r.unit), model: r.model || "" }));
  const order = (c) => { const i = CATEGORIES.indexOf(c); return i < 0 ? CATEGORIES.length : i; };
  params.sort((a, b) => order(a.category) - order(b.category) || a.id - b.id);
  const groups = [];
  for (const p of params) { let g = groups.find((x) => x.category === p.category); if (!g) groups.push((g = { category: p.category, items: [] })); g.items.push(p); }
  return { params, groups, count: params.length };
}

// Attach response series to requested catalog ids: by id when present, else by label. Unmatched keep a label key.
export function attributeSeries(series, ids, catalogById = {}) {
  const want = new Set(ids.map(Number));
  const byLabel = new Map(Object.entries(catalogById).map(([id, p]) => [String(p.label || "").toLowerCase().trim(), Number(id)]));
  const taken = new Set();
  return (series || []).map((s) => {
    let id = s.id != null && want.has(s.id) ? s.id : null;
    if (id == null) { const m = byLabel.get(String(s.label || "").toLowerCase().trim()); if (m != null && want.has(m) && !taken.has(m)) id = m; }
    if (id != null) taken.add(id);
    const cat = id != null ? catalogById[id] : null;
    return { key: id != null ? `p.${id}` : `x.${s.label}`, id, label: (cat && cat.label) || s.label, unit: s.unit || (cat && cat.unit) || null, points: s.points };
  });
}

// ── scan ─────────────────────────────────────────────────────────────────────
// fetchBatch(ids) -> {ok, status, msg, raw, series}. Finds which ids answer with a series. A failed or id-less merged answer
// is split in halves down to single ids, so every found series is attributed to the right id. The first incomplete batch
// start comes back as `next` (null when the whole range is done) so the caller can loop.
export async function scanRange({ from, to, batch = 20, concurrency = 4, fetchBatch, deadline, now = Date.now }) {
  const chunks = [];
  for (let s = from; s <= to; s += batch) chunks.push(Array.from({ length: Math.min(batch, to - s + 1) }, (_, i) => s + i));
  const found = new Map(), errors = new Map();
  let firstRaw = null, shape = null, requests = 0;
  const err = (msg) => errors.set(msg, (errors.get(msg) || 0) + 1);
  async function resolve(ids) {
    if (now() > deadline) return false;
    requests++;
    const r = await fetchBatch(ids);
    if (!r.ok) { err(r.msg || `HTTP ${r.status}`); return ids.length === 1 ? true : split(ids); }
    if (!firstRaw && r.series && r.series.length) { firstRaw = r.raw; shape = r.shape || null; }
    const series = r.series || [];
    if (!series.length) return true;
    const set = new Set(ids);
    if (ids.length === 1) { const s = series.find((x) => x.id === ids[0]) || series[0]; found.set(ids[0], s); return true; }
    if (series.every((s) => s.id != null && set.has(s.id))) { for (const s of series) found.set(s.id, s); return true; }
    return split(ids);
  }
  async function split(ids) {
    const mid = Math.ceil(ids.length / 2);
    const a = await resolve(ids.slice(0, mid));
    const b = await resolve(ids.slice(mid));
    return a && b;
  }
  const done = new Array(chunks.length).fill(false);
  await pool(chunks.map((ids, i) => async () => { done[i] = await resolve(ids); }), concurrency, deadline);
  const firstOpen = done.findIndex((x) => !x);
  return { found, errors: [...errors.entries()].map(([msg, count]) => ({ msg, count })), next: firstOpen < 0 ? null : chunks[firstOpen][0], done: firstOpen < 0, firstRaw, shape, requests, batches: chunks.length };
}
