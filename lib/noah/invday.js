// Per-inverter history from the MySolArk web app endpoint (pure: no fetch, no Supabase).
//   GET /api/v1/inverter/{sn}/day?sn=&date=&edate=&lan=en&params=16,18,29,600,601,602,44,45,23   (host p2.api.solarkcloud.com)
// REQUEST and RESPONSE are VERIFIED (real capture 2026-11-30, inverter 2211023743, plant The Cottages, 603 ids found):
//   {code:0, msg:"Success", data:{infos:[{unit:"F", records:[{time:"2026-11-29 00:02:41", value:"32.0", updateTime:null}, ...], <id + label>}]}}
// one info per requested id, value is a STRING, time is "YYYY-MM-DD HH:mm:ss" on a 5 minute clock with an inverter specific second offset.
// The normalizer stays tolerant (other shapes become `shape` values) but this one is the real one ("list:infos").
// The id to name catalog is the admin "paramscan" result in noah_param_catalog. Labels repeat across id ranges (the catalog mixes model
// families), so this file never trusts a label regex for the STROG/15K family: it uses the explicit role map (FAMILY) below.
import { pool } from "./sweep.js";
import { floorMicro } from "./micro.js";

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
export const CATEGORIES = ["PV", "Solar (micro inverter)", "Battery", "Load", "Grid", "Output", "Generator", "Voltage", "Current", "Frequency", "Temperature", "Energy today", "Energy total", "Status", "Other"];
const TEMP_UNIT = /^(\u2109|\u2103|\u00b0\s?[cf]|[cf])$/i;
const ENERGY_UNIT = /^(kwh|wh|mwh)$/i;

// Semantic category from the REAL Sol-Ark labels (VERIFIED scan 2026-11-30, e.g. P-bat, P-inv, P-micro, MI Power, P-Internal-CT-L1,
// P-Load-L1, BMS Temperature, T-inv). Order matters: units decide first, labels decide power-like readings.
export function categorize(label, unit) {
  const l = String(label || "").trim().toLowerCase(), u = String(unit || "").trim();
  if (!l || /^parameter\s*\d+$/.test(l)) return "Other";
  if (/fault|relay|alarm|warn|status|\bmode\b|error/.test(l)) return "Status";
  if (/temp/.test(l) || /^t-/.test(l) || TEMP_UNIT.test(u)) return "Temperature";
  if (ENERGY_UNIT.test(u) || /\bkwh\b|etoday|etotal/.test(l)) return /total|lifetime|cumul|all.?time|etotal/.test(l) ? "Energy total" : "Energy today";
  if (/^hz$/i.test(u) || /freq|fequency|^f-/.test(l)) return "Frequency";
  if (/\bmi\b|micro/.test(l) && /^(w|kw)?$/i.test(u)) return "Solar (micro inverter)";
  if (/\bgen\b|generator|gen port|^p-gen|^v-gen/.test(l)) return "Generator";
  if (/^v$/i.test(u) || /volt|^v-/.test(l)) return "Voltage";
  if (/^a$/i.test(u) || /current|^i-/.test(l)) return "Current";
  if (/^soc$|^bms soc|^soh$|capacity|\bbat|^p-bat|bms|charge|discharge/.test(l)) return "Battery";
  if (/^p-inv|^p-ac|output|\binv\b|apparent|reactive|power factor/.test(l)) return "Output";
  if (/grid|\bct\b|-ct-|meter|utility|import|export/.test(l)) return "Grid";
  if (/load|consum|\beps\b|backup|ups/.test(l)) return "Load";
  if (/\bpv\b|pv-|pv\s*\d|mppt|solar|photovolt|string/.test(l)) return "PV";
  return "Other";
}

// ── friendly names ───────────────────────────────────────────────────────────
// Sol-Ark labels like "P-pv-L1" become "PV string 1 power". The raw label stays as the subtitle in the UI.
const QTY = { p: "power", v: "voltage", i: "current", f: "frequency", t: "temperature" };
const SUBJECT = { grid: "Grid", ac: "AC output", "ac-output": "AC output", bat: "Battery", load: "Load", "load-side": "Load side", eps: "EPS", gen: "Generator", micro: "Micro inverter",
  "internal-ct": "Internal CT", "external-ct": "External CT", inv: "Inverter" };
const EXACT = {
  "soc": "Battery state of charge", "bms soc": "BMS state of charge", "p-inv": "Inverter output power", "t-inv": "Inverter temperature", "p-load": "Load power", "p-eps": "EPS power",
  "dc temp": "DC temperature", "ac temp": "AC temperature", "pv etoday": "PV energy today", "pv etotal": "PV energy total", "daily consumption": "Consumption today", "cumulative consumption": "Consumption total",
  "today charging": "Battery charged today", "today discharging": "Battery discharged today", "total charging": "Battery charged total", "total discharging": "Battery discharged total",
  "import": "Grid import today", "export": "Grid export today", "total import": "Grid import total", "total export": "Grid export total",
  "mi power": "Micro inverter power", "mi voltage": "Micro inverter voltage", "mi fequency": "Micro inverter frequency", "daily production mi": "Micro inverter energy today", "total production mi": "Micro inverter energy total",
  "gen power": "Generator power", "gen voltage": "Generator voltage", "gen fequency": "Generator frequency", "daily production generator": "Generator energy today", "total production generator": "Generator energy total",
  "bms voltage": "BMS voltage", "bms charge voltage": "BMS charge voltage", "bms discharge voltage": "BMS discharge voltage", "bms current": "BMS current", "bms temperature": "BMS temperature",
  "charge current limit": "BMS charge current limit", "discharge current limit": "BMS discharge current limit", "total load power": "Load power (total)", "upsload power l1": "UPS load power L1",
};
export function friendlyName(label) {
  const raw = String(label || "").trim();
  if (!raw) return "Unnamed";
  const lower = raw.toLowerCase().replace(/\s+/g, " ");
  if (EXACT[lower]) return EXACT[lower];
  const m = /^([pvift])-([a-z-]+?)(?:-(l\d))?$/i.exec(lower);
  if (m) {
    const qty = QTY[m[1]], subj = m[2], ph = m[3] ? m[3].toUpperCase() : "";
    if (subj === "pv") return `PV string ${ph ? ph.slice(1) : ""}${ph ? " " : ""}${qty}`.replace(/\s+/g, " ").trim();
    if (SUBJECT[subj]) return `${SUBJECT[subj]} ${qty}${ph ? ` ${ph}` : ""}`;
  }
  const fixed = raw.replace(/fequency/i, "frequency").replace(/\s+/g, " ");
  return fixed.charAt(0).toUpperCase() + fixed.slice(1);
}

// Explorer groups: the useful ones first. BMS, then by unit, then the semantic category.
export const EXPLORER_GROUPS = ["Power", "Battery", "Voltage", "Current", "Energy today", "Temperature", "BMS", "Frequency", "Energy total", "Status", "Other"];
export function explorerGroup(label, unit, category = categorize(label, unit)) {
  const l = String(label || "").toLowerCase(), u = String(unit || "").trim().toLowerCase();
  if (/bms|current limit/.test(l)) return "BMS";
  if (category === "Temperature") return "Temperature";
  if (category === "Energy today" || category === "Energy total") return category;
  if (category === "Frequency") return "Frequency";
  if (category === "Status") return "Status";
  if (/^soc$|^soh$|capacity|\bbat/.test(l)) return "Battery";
  if (u === "v") return "Voltage";
  if (u === "a") return "Current";
  if (u === "w" || u === "kw" || u === "va") return "Power";
  if (category === "Battery") return "Battery";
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

// ── explicit role map for the Sol-Ark 15K family (ids 1..100 and 600..625, VERIFIED on a real inverter) ──────
export const FAMILY = { soc: 16, battery: 20, load: 21, eps: 22, grid: 23, output: 29, gen: 77, micro: 78, strings: [600, 601, 602],
  energy: { pv: 96, load: 83, charge: 81, discharge: 82, import: 91, export: 92, micro: 615 } };
// Raw labels of those ids (used to attribute a series when the response carries no id).
export const FAMILY_LABELS = { 16: "SOC", 20: "P-bat", 21: "P-load", 22: "P-EPS", 23: "P-grid", 29: "P-inv", 77: "P-Gen", 78: "P-micro", 600: "P-pv-L1", 601: "P-pv-L2", 602: "P-pv-L3",
  96: "Pv Etoday", 83: "Daily Consumption", 81: "Today Charging", 82: "Today Discharging", 91: "Import", 92: "Export", 615: "Daily Production MI" };
export const FAMILY_DAY_IDS = [16, 20, 21, 23, 29, 78, 600, 601, 602];
export const FAMILY_ENERGY_IDS = [96, 83, 81, 82, 91, 92, 615];
const FAMILY_CORE = [16, 20, 21, 600, 601, 602];
export const isFamilyId = (id) => (id >= 1 && id <= 100) || (id >= 600 && id <= 625);
const normLabel = (x) => String(x || "").trim().toLowerCase().replace(/\s+/g, " ");

// The series for one family id: by id, else (series with no id) by the family's raw label.
export function pickSeries(series, id) {
  const list = series || [];
  return list.find((s) => s.id === id) || list.find((s) => s.id == null && normLabel(s.label) === normLabel(FAMILY_LABELS[id])) || null;
}
const hasPts = (s) => Boolean(s) && s.points.some((p) => Number.isFinite(p.v));
// Which family answered? "strog" = the real 15K ids carry data; null = not this family (use the catalog regex fallback).
export function detectFamily(series) { return FAMILY_CORE.some((id) => hasPts(pickSeries(series, id))) ? "strog" : null; }

const pad2 = (n) => String(n).padStart(2, "0");
// Records sit on a 5 minute clock with an inverter specific second/minute offset, so two inverters rarely share an exact HH:mm.
// Floor to 5 minutes so rows of different inverters line up and sum.
export const bucket5 = (hm) => { const [h, m] = String(hm).split(":").map(Number); return `${pad2(h)}:${pad2(m - (m % 5))}`; };

// Day rows for the family from the explicit role map. W, grid split into grid (import) and export, battery + = discharging.
//   -> {series:[{t, pvDc, micro, pv(=pvDc+micro), load, grid, export, battery, soc, out}], strings:[{label:"PV1",unit,series,total}], used}
// Sign of P-grid is UNVERIFIED (read 0 in the capture): assumed + import like the plant series. P-bat VERIFIED (+ discharging).
export function buildFamilyDay(series, { multi = false, dayFallback = null, date = null } = {}) {
  const rows = new Map();
  const labelOf = (raw) => {
    const sp = splitTime(raw);
    if (date && !multi && sp.date && sp.date !== date) return null; // the day answer can carry a neighbouring day
    if (!sp.hm) return null;
    const hm = bucket5(sp.hm);
    return multi ? `${sp.date || dayFallback} ${hm}` : hm;
  };
  const eachPoint = (id, fn) => { const s = pickSeries(series, id); if (!s) return; const k = toW(s.unit); for (const p of s.points) { if (!Number.isFinite(p.v)) continue; const t = labelOf(p.t); if (t) fn(t, p.v * k, p.v); } };
  const row = (t) => { let r = rows.get(t); if (!r) { r = { t }; rows.set(t, r); } return r; };
  eachPoint(FAMILY.soc, (t, _w, v) => { row(t).soc = v; });
  eachPoint(FAMILY.battery, (t, w) => { row(t).battery = w; });
  eachPoint(FAMILY.load, (t, w) => { row(t).load = w; });
  eachPoint(FAMILY.output, (t, w) => { row(t).out = w; });
  eachPoint(FAMILY.grid, (t, w) => { const r = row(t); r.grid = Math.max(0, w); r.export = Math.max(0, -w); });
  eachPoint(FAMILY.micro, (t, w) => { row(t).micro = floorMicro(w); });
  const perString = FAMILY.strings.map(() => new Map());
  FAMILY.strings.forEach((id, i) => eachPoint(id, (t, w) => { const r = row(t); r.pvDc = (r.pvDc || 0) + w; perString[i].set(t, w); }));
  const out = [...rows.values()].sort((a, b) => String(a.t).localeCompare(String(b.t)));
  for (const r of out) { if (r.pvDc != null || r.micro != null) r.pv = (r.pvDc || 0) + (r.micro || 0); }
  const strings = FAMILY.strings.map((id, i) => ({ label: `PV${i + 1}`, unit: "W", id, series: [...perString[i].entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([t, value]) => ({ t, value })), total: 0 }))
    .filter((s) => s.series.some((x) => x.value > 0));
  return { series: out, strings, used: { family: "strog", ids: { pv: FAMILY.strings, load: FAMILY.load, grid: FAMILY.grid, battery: FAMILY.battery, soc: FAMILY.soc, output: FAMILY.output, micro: FAMILY.micro } } };
}

// Month rows from the "energy today" counters (96 PV, 83 consumption, 81/82 battery, 91/92 grid, 615 micro): the day's value is the largest
// reading of that day (the counter resets at midnight). -> [{t:"1".."31", date, pvDc, micro, pv, load, grid, export, charge, discharge}]
export function buildFamilyMonth(series) {
  const days = new Map();
  const take = (id, field) => {
    const s = pickSeries(series, id); if (!s) return;
    for (const p of s.points) {
      const date = splitTime(p.t).date; if (!date || !Number.isFinite(p.v)) continue;
      const r = days.get(date) || { date }; days.set(date, r);
      r[field] = Math.max(r[field] ?? 0, p.v);
    }
  };
  const E = FAMILY.energy;
  take(E.pv, "pvDc"); take(E.micro, "micro"); take(E.load, "load"); take(E.import, "grid"); take(E.export, "export"); take(E.charge, "charge"); take(E.discharge, "discharge");
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({ t: String(Number(r.date.slice(8))), date: r.date, pvDc: r.pvDc || 0, micro: r.micro || 0, pv: (r.pvDc || 0) + (r.micro || 0),
    load: r.load || 0, grid: r.grid || 0, export: r.export || 0, charge: r.charge || 0, discharge: r.discharge || 0 }));
}

// ── catalog ──────────────────────────────────────────────────────────────────
export function catalogRow(id, s, model = "") {
  const label = s && s.label && !/^Parameter \d+$/.test(s.label) ? s.label : `Parameter ${id}`;
  return { param_id: id, model, label, unit: (s && s.unit) || null, sample: s ? lastValue(s.points) : null, category: categorize(label, s && s.unit), updated_at: new Date().toISOString() };
}

// Rows from noah_param_catalog -> {params:[{id,label,name,unit,sample,category,group,model,also:[ids],hasData}], groups:[{category,items}], count, total}.
// One entry per id (the plant's model wins), categories are recomputed from the label (stored ones predate the real-label rules), and ids that
// share label+unit collapse into ONE entry: the id of the 15K family (1..100, 600..625) first, then the lowest id; the rest go to `also`.
// dedupe:false keeps every id (server side lookups of whatever id a client sends).
export function buildCatalog(rows, model = "", { dedupe = true } = {}) {
  const best = new Map();
  for (const r of rows || []) {
    const id = Number(r.param_id);
    if (!Number.isFinite(id)) continue;
    const score = r.model === model && model ? 2 : r.model === "" ? 1 : 0;
    const cur = best.get(id);
    if (!cur || score > cur.score) best.set(id, { score, r });
  }
  const all = [...best.entries()].map(([id, { r }]) => {
    const label = String(r.label || `Parameter ${id}`).trim();
    const unit = r.unit || null;
    const category = categorize(label, unit);
    return { id, label, name: friendlyName(label), unit, sample: r.sample == null ? null : Number(r.sample), category, group: explorerGroup(label, unit, category), model: r.model || "", also: [], hasData: r.sample != null };
  });
  let params = all;
  if (dedupe) {
    const byKey = new Map();
    for (const p of [...all].sort((a, b) => (isFamilyId(b.id) ? 1 : 0) - (isFamilyId(a.id) ? 1 : 0) || a.id - b.id)) {
      const k = `${normLabel(p.label)}|${normLabel(p.unit)}`;
      const head = byKey.get(k);
      if (!head) byKey.set(k, p); else head.also.push(p.id);
    }
    params = [...byKey.values()];
    for (const p of params) p.also.sort((a, b) => a - b);
  }
  const order = (g) => { const i = EXPLORER_GROUPS.indexOf(g); return i < 0 ? EXPLORER_GROUPS.length : i; };
  params.sort((a, b) => order(a.group) - order(b.group) || a.name.localeCompare(b.name) || a.id - b.id);
  const groups = [];
  for (const p of params) { let g = groups.find((x) => x.category === p.group); if (!g) groups.push((g = { category: p.group, items: [] })); g.items.push(p); }
  return { params, groups, count: params.length, total: all.length };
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
