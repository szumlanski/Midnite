// Pure normalizers for faults, settings compare, full inverter data, per-inverter energy and selection sums.
// Everything is tolerant of missing fields and keeps unknown keys under `extra`. Event shape VERIFIED (data.record[]), other shapes UNVERIFIED (see docs/noah-api-notes.md).
import { balanceLoad, normalizeEnergy } from "./solark.js";

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const numOr = (v) => { const n = typeof v === "string" ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };
const sumN = (a) => a.reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);

export function humanize(key) {
  return String(key)
    .replace(/\[(\d+)\]/g, " $1")
    .replace(/[._-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim().replace(/\s+/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
}

// Flatten nested objects/arrays to dotted keys ("vip.0.volt"). Primitives and nulls are leaves.
export function flattenObject(obj, prefix = "", out = {}, depth = 0) {
  if (Array.isArray(obj)) {
    if (!obj.length && prefix) out[prefix] = [];
    obj.slice(0, 300).forEach((v, i) => flattenObject(v, prefix ? `${prefix}.${i}` : String(i), out, depth + 1));
  } else if (isObj(obj) && depth < 8) {
    const ks = Object.keys(obj);
    if (!ks.length && prefix) out[prefix] = {};
    for (const k of ks) flattenObject(obj[k], prefix ? `${prefix}.${k}` : k, out, depth + 1);
  } else if (prefix) out[prefix] = obj === undefined ? null : obj;
  return out;
}

// Unit from key name. Order matters ("loadCurrpac" is power, not current).
export function inferUnit(key) {
  const k = String(key).split(".").filter((s) => !/^\d+$/.test(s)).pop() || String(key);
  if (/temp/i.test(k)) return "C";
  if (/soc|soh|percent|pct/i.test(k)) return "%";
  if (/freq|hz|fac$/i.test(k)) return "Hz";
  if (/power|pac|watt|^p(pv|bat|load|grid|gen)?\d*$|ppv/i.test(k)) return "W";
  if (/volt|^v(pv|ac|bat|bus|grid|load)?\d*$|vpv|vac|vbat|vbus/i.test(k)) return "V";
  if (/curr|amp|^i(pv|ac|bat)?\d*$|ipv|iac|ibat/i.test(k)) return "A";
  if (/capacity|ah$/i.test(k)) return "Ah";
  if (/etoday|etotal|energy|kwh|chg|dischg|today|total/i.test(k)) return "kWh";
  return null;
}

export function rowsFromObject(section, obj) {
  const flat = flattenObject(obj);
  return Object.entries(flat).map(([key, value]) => ({ section, key, label: humanize(key), value, unit: inferUnit(key) }));
}

export function flattenSections(sections) {
  return Object.entries(sections || {}).flatMap(([name, d]) => (d == null ? [] : rowsFromObject(name, d)));
}

export function guessGroup(key) {
  const k = String(key).toLowerCase();
  const first = k.split(".")[0];
  if (/^(batt|bat|soc|lithium|bms|capacity|float|equal|absorb)/.test(first) || /batt|soc/.test(first)) return "Battery";
  if (/^(grid|meter|export|sell|peak|feed|zero)/.test(first)) return "Grid";
  if (/^(gen|generator)/.test(first)) return "Generator";
  if (/^(pv|mppt|solar|string)/.test(first)) return "Solar";
  if (/^(load|eps|backup|smart)/.test(first)) return "Load";
  if (/^(time|tou|sell(time)?|cap|zone|slot)/.test(first) || /time|tou/.test(first)) return "Time of use";
  if (/^(work|mode|system|sys|model|firmware|version|fw|sn|alias)/.test(first)) return "System";
  return first ? humanize(first) : "General";
}

// Normalized value key for equality: null/""/undefined all equal "n/a", numeric strings equal numbers ("50" == 50 == "50.0"), strings are trimmed.
export function normValue(v) {
  if (v == null) return "n/a";
  if (typeof v === "boolean") return `b:${v}`;
  if (typeof v === "number") return Number.isFinite(v) ? `n:${v}` : "n/a";
  if (typeof v === "object") return `j:${JSON.stringify(v)}`;
  const t = String(v).trim();
  if (t === "") return "n/a";
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return `n:${Number(t)}`;
  return `s:${t}`;
}

// Per-device by nature (serials, bus addresses, versions, MAC/IP, stamps): expected to differ, never counted as a difference.
export function isIdentityKey(key) {
  const k = String(key).split(".").pop();
  return /^(sn|gsn|serial|mac|ip|ipAddr|ipAddress|modbusSn)$/i.test(k)
    || /^parallelRegister/i.test(k)
    || /(Sn|SN|Serial)$/.test(k)
    || /^(ver|version|fw|firmware)\d*$/i.test(k) || /(Version|Ver)\d*$/.test(k)
    || /^(date|time|timestamp|ts|updateAt|updatedAt|createAt|createdAt|updateTime|createTime|updateDate)$/i.test(k) || /[a-z]At$/.test(k);
}

// Inverters whose value is not the majority value. No strict majority: the unique largest group wins, a tie makes every inverter an outlier.
export function findOutliers(values, readable) {
  const groups = new Map();
  for (const sn of readable) { const n = normValue(values[sn]); if (!groups.has(n)) groups.set(n, []); groups.get(n).push(sn); }
  if (groups.size < 2) return [];
  const list = [...groups.values()].sort((x, y) => y.length - x.length);
  if (list[0].length === list[1].length) return list.flat();
  return list.slice(1).flat();
}

// settingsBySn: {sn: data|null}. inverters: [{sn, alias}]
export function buildCompare(inverters, settingsBySn) {
  const invs = (inverters || []).map((i) => ({ sn: i.sn, alias: i.alias || null }));
  const flats = {};
  const unreadable = [];
  for (const i of invs) {
    const d = settingsBySn[i.sn];
    if (d == null) { unreadable.push(i.sn); continue; }
    flats[i.sn] = flattenObject(d);
  }
  const keys = [];
  const seen = new Set();
  for (const sn of Object.keys(flats)) for (const k of Object.keys(flats[sn])) if (!seen.has(k)) { seen.add(k); keys.push(k); }
  const readable = Object.keys(flats);
  const rows = keys.map((key) => {
    const values = {};
    for (const i of invs) values[i.sn] = flats[i.sn] ? (key in flats[i.sn] ? flats[i.sn][key] : null) : null;
    const outliers = readable.length > 1 ? findOutliers(values, readable) : [];
    const identity = isIdentityKey(key);
    const row = { key, label: humanize(key), group: guessGroup(key), values, differs: outliers.length > 0 };
    if (identity) row.identity = true;
    if (row.differs) row.outliers = outliers;
    return row;
  });
  const differing = rows.filter((r) => r.differs && !r.identity).length;
  const identityCount = rows.filter((r) => r.identity).length;
  return { inverters: invs, rows, unreadable, differing, summary: { total: rows.length, differing, identity: identityCount, unreadable: unreadable.length } };
}

// ── faults ───────────────────────────────────────────────────────────────────
const F_ALIASES = {
  id: ["id", "alarmId", "eventId", "faultId", "uuid"],
  sn: ["sn", "inverterSn", "deviceSn", "serialNo", "gsn", "inverterSN"],
  code: ["code", "eventCode", "errorCode", "alarmCode", "faultCode", "errCode"],
  name: ["name", "alarmName", "eventName", "faultName", "title", "errorName", "alarmType"],
  message: ["message", "msg", "describe", "description", "eventDescription", "content", "detail", "remark"],
  level: ["level", "severity", "alarmLevel", "grade", "priority"],
  startedAt: ["startTime", "beginTime", "occurTime", "occurredAt", "createTime", "createAt", "startAt", "happenTime", "time", "dateTime"],
  endedAt: ["endTime", "recoverTime", "closeTime", "endAt", "recoveryTime", "resolveTime", "clearTime"],
  status: ["status", "state"],
  kind: ["type"],
};
const firstKey = (o, keys) => keys.find((k) => o[k] != null && o[k] !== "");

export function toMs(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number" || /^\d+$/.test(String(v))) { const n = Number(v); return n < 1e12 ? n * 1000 : n; }
  const t = Date.parse(String(v).replace(" ", "T"));
  return Number.isFinite(t) ? t : 0;
}

export function normalizeFaultItem(raw, defaultStatus = "active") {
  const r = isObj(raw) ? raw : { message: String(raw) };
  const used = new Set();
  const get = (f) => { const k = firstKey(r, F_ALIASES[f]); F_ALIASES[f].forEach((a) => used.add(a)); return k ? r[k] : null; };
  const out = {
    id: get("id"), sn: get("sn"), code: get("code"), name: get("name"), message: get("message"), level: get("level"),
    startedAt: get("startedAt"), endedAt: get("endedAt"), rawStatus: get("status"), kind: get("kind"),
  };
  if (out.id != null) out.id = String(out.id);
  if (out.sn != null) out.sn = String(out.sn);
  // Sol-Ark's numeric eventCode IS the fault number: 41 -> "F41". Codes that are already text (F13, W07) are kept.
  if (out.code != null) out.code = /^\d+$/.test(String(out.code).trim()) ? `F${Number(out.code)}` : String(out.code);
  if (out.kind != null) out.kind = numOr(out.kind);
  if (!out.name && out.message) out.name = out.message;
  const closedWord = /^(resolved|recovered|closed|cleared|ended|history|finished)$/i.test(String(out.rawStatus ?? ""));
  out.status = out.endedAt || closedWord ? "resolved" : defaultStatus;
  out.extra = Object.fromEntries(Object.entries(r).filter(([k]) => !used.has(k)));
  // Real events have id:null, so the identity is sn + time + code.
  if (out.id == null) out.id = [out.sn, out.startedAt, out.code].filter((x) => x != null).join("|") || null;
  return out;
}

export function listFrom(data, depth = 0) {
  if (Array.isArray(data)) return data;
  if (!isObj(data) || depth > 2) return [];
  for (const k of ["record", "infos", "records", "list", "rows", "items", "alarms", "events", "faults", "data"]) {
    if (data[k] != null) { const l = listFrom(data[k], depth + 1); if (l.length || Array.isArray(data[k])) return l; }
  }
  return [];
}

export function countFromList(data) {
  if (data == null) return null;
  if (isObj(data)) for (const k of ["total", "count", "totalCount", "alarmCount"]) { const n = numOr(data[k]); if (n != null) return n; }
  return listFrom(data).length;
}

export const normalizeFaultList = (data, defaultStatus = "active") =>
  listFrom(data).map((x) => normalizeFaultItem(x, defaultStatus)).sort((a, b) => toMs(b.startedAt) - toMs(a.startedAt));

export function buildFaults({ active, history, source = {} }) {
  const a = normalizeFaultList(active, "active");
  const h = normalizeFaultList(history, "resolved");
  return { active: a, history: h, source, counts: { active: a.length, history: h.length } };
}

// ── full inverter data ───────────────────────────────────────────────────────
const findNum = (rows, re) => { const r = rows.find((x) => re.test(x.key) && numOr(x.value) != null); return r ? numOr(r.value) : null; };

// sections: {name: {path, data, errors}} from client.inverterSections
export function buildInverterData(sn, sections) {
  const raw = {}, sources = {};
  for (const [n, s] of Object.entries(sections || {})) {
    sources[n] = { path: s.path || null, ok: s.data != null, errors: s.errors || [] };
    if (s.data != null) raw[n] = s.data;
  }
  const rows = flattenSections(raw);
  const bat = rows.filter((r) => r.section === "battery" || r.section === "bms");
  const cellRe = /cell/i, modRe = /module|pack|unit/i;
  const vRows = bat.filter((r) => r.unit === "V" && numOr(r.value) != null);
  const cellVoltages = vRows.filter((r) => cellRe.test(r.key)).map((r) => ({ key: r.key, label: r.label, value: numOr(r.value) }));
  const moduleVoltages = vRows.filter((r) => modRe.test(r.key) && !cellRe.test(r.key)).map((r) => ({ key: r.key, label: r.label, value: numOr(r.value) }));
  const voltages = vRows.filter((r) => !cellRe.test(r.key) && !modRe.test(r.key)).map((r) => ({ key: r.key, label: r.label, value: numOr(r.value) }));
  const cv = cellVoltages.map((c) => c.value);
  const flags = bat.filter((r) => /status|flag|alarm|fault|state|protect|warn/i.test(r.key)).map((r) => ({ key: r.key, label: r.label, value: r.value }));
  return {
    sn, sections: sources, rows, raw,
    battery: { voltages, cellVoltages, moduleVoltages, cellMin: cv.length ? Math.min(...cv) : null, cellMax: cv.length ? Math.max(...cv) : null },
    bms: {
      soc: findNum(bat, /soc/i), soh: findNum(bat, /soh/i),
      tempMax: findNum(bat, /temp.*max|max.*temp/i), tempMin: findNum(bat, /temp.*min|min.*temp/i), temp: findNum(bat, /temp/i),
      cycles: findNum(bat, /cycle/i),
      chargeLimitA: findNum(bat, /(charg).*(curr|limit)|limit.*charg/i), dischargeLimitA: findNum(bat, /(dischg|discharg).*(curr|limit)|limit.*dischg/i),
      chargeVoltLimit: findNum(bat, /(charg|chg).*volt/i), flags,
    },
  };
}

// ── per-inverter energy ──────────────────────────────────────────────────────
const stringRe = /(^|[^a-z])(pv|mppt|string)\s*\d+/i;

const totalsOf = (sum) => ({ pv: sum("pv"), pvDc: sum("pvDc"), micro: sum("micro"), load: sum("load"), grid: sum("grid"), export: sum("export"), charge: sum("charge"), discharge: sum("discharge") });

// sections: {pv, grid, load, battery, output} each {path, data, errors}
export function normalizeInverterEnergy(sn, kind, sections) {
  const per = {}, sources = {};
  for (const [n, s] of Object.entries(sections || {})) {
    sources[n] = { path: s.path || null, ok: s.data != null, errors: s.errors || [] };
    if (s.data != null) per[n] = normalizeEnergy(s.data, kind);
  }
  const rows = new Map();
  const take = (sec, fields) => {
    if (!per[sec]) return;
    for (const r of per[sec].series) {
      const row = rows.get(r.t) || { t: r.t };
      for (const f of fields) if (r[f] != null && row[f] == null) row[f] = r[f];
      rows.set(r.t, row);
    }
  };
  take("pv", ["pv", "pvDc", "micro"]); take("load", ["load"]); take("output", ["load"]);
  take("grid", ["grid", "export"]); take("battery", ["battery", "soc"]);
  take("pv", ["load", "grid", "export", "battery", "soc", "charge", "discharge"]); // some endpoints return one combined block
  const series = [...rows.values()].sort((a, b) => String(a.t).localeCompare(String(b.t), undefined, { numeric: true }));
  const sum = (f) => series.reduce((s, r) => s + (r[f] || 0), 0);
  // PV strings: pv-section infos labelled PV1/PV2/MPPT1...
  const strings = [];
  const pvRaw = sections && sections.pv && sections.pv.data;
  for (const s of (pvRaw && pvRaw.infos) || []) {
    const label = s.label || s.name || "";
    if (!stringRe.test(label)) continue;
    const recs = (s.records || []).map((r) => ({ t: r.time ?? r.date ?? r.label, value: numOr(r.value) || 0 }));
    strings.push({ label, unit: s.unit || null, series: recs, total: sumN(recs.map((r) => r.value)) });
  }
  const first = Object.values(per)[0];
  return {
    sn, kind, unit: (first && first.unit) || (kind === "day" ? "W" : "kWh"), series,
    totals: kind === "day" ? null : totalsOf(sum),
    labels: Object.values(per).flatMap((p) => p.labels),
    breakdown: per, strings, sources,
  };
}

// Sum several inverters' energy results by time bucket (day = same unit assumed).
export function sumEnergy(list) {
  const rows = new Map();
  const socs = new Map(); // SOC is a level, not a flow: averaged across the inverters that report it (parallel units share one bank)
  for (const e of list) for (const r of e.series || []) {
    const row = rows.get(r.t) || { t: r.t };
    for (const [k, v] of Object.entries(r)) if (k !== "t" && k !== "soc" && Number.isFinite(v)) row[k] = (row[k] || 0) + v;
    if (Number.isFinite(r.soc)) { const a = socs.get(r.t) || []; a.push(r.soc); socs.set(r.t, a); }
    rows.set(r.t, row);
  }
  for (const [t, a] of socs) rows.get(t).soc = a.reduce((x, y) => x + y, 0) / a.length;
  const series = [...rows.values()].sort((a, b) => String(a.t).localeCompare(String(b.t), undefined, { numeric: true }));
  const kind = list[0] && list[0].kind;
  const sum = (f) => series.reduce((s, r) => s + (r[f] || 0), 0);
  return { kind, unit: list[0] && list[0].unit, series, totals: kind === "day" ? null : totalsOf(sum), sns: list.map((e) => e.sn) };
}

// ── selection flow ───────────────────────────────────────────────────────────
// inverters: [{pvInput, grid, load, battery}] already normalized. Sign: grid +import/-export, battery +discharge/-charge.
export function sumFlow(inverters) {
  const pvOf = (i) => { const b = i.pvInput; if (!b) return 0; return b.power || sumN((b.pv || []).map((s) => s.w)); };
  const pv = sumN(inverters.map(pvOf));
  const grid = sumN(inverters.map((i) => (i.grid ? i.grid.power : 0)));
  const battery = sumN(inverters.map((i) => (i.battery ? i.battery.power : 0)));
  const loadRaw = sumN(inverters.map((i) => (i.load ? i.load.power : 0)));
  const withSoc = inverters.filter((i) => i.battery && i.battery.soc > 0);
  const caps = withSoc.map((i) => i.battery.capacity);
  let soc = 0;
  if (withSoc.length) {
    soc = caps.every((c) => c > 0)
      ? withSoc.reduce((s, i) => s + i.battery.soc * i.battery.capacity, 0) / sumN(caps)
      : sumN(withSoc.map((i) => i.battery.soc)) / withSoc.length;
  }
  const f = { pv, load: loadRaw, grid, battery, gen: 0, soc };
  return { ...f, load: balanceLoad(f) };
}

export function selectInverters(invs, sns) {
  if (!Array.isArray(sns) || !sns.length) return null;
  const want = new Set(sns.map(String));
  const sel = invs.filter((i) => want.has(i.sn));
  return sel.length && sel.length < invs.length ? sel : null;
}
