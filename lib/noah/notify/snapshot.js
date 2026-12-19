// DeviceSnapshot builder: the portability boundary. Everything Sol-Ark or Comm Hub specific ends here; the rule engine
// (engine.js) only ever sees this flat shape. PURE: no I/O. Inputs are already normalized by lib/noah/solark.js and events.js.
//
// snapshot = {
//   plantId, plantName, ts (ms), localHour (0-23 or null),
//   metrics:   { batterySoc, socSource:"hub"|"inverter"|null, inverterSoc, hubSoc, batteryVoltage, inverterTempF, loadW, gridImportW, gridExportW,
//                pvTodayKwh, dataAgeMin, alarmCount, genW, genOn, genRunMin, hubStaleMin, hubLinked },
//   inverters: { [sn]: { sn, alias, batterySoc, batteryVoltage, inverterTempF, loadW, gridImportW, gridExportW, pvTodayKwh, dataAgeMin, status } },
//   faults:    [{ key, sn, code, time, at, name, message, alias }]   (events of the last 48 h, newest first)
//   context:   { seenFaultKeys: string[]|null }   filled by the server from the previous stored snapshot (null = no baseline yet)
// }

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v) => { const n = typeof v === "string" ? parseFloat(v) : v; return isNum(n) ? n : null; };

// Sol-Ark `updateAt` is a UTC ISO string; tolerate zone-less text (read as UTC) and epoch numbers.
export function parseUtcMs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n; }
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s.replace(" ", "T") : s.replace(" ", "T") + "Z");
  return Number.isFinite(t) ? t : null;
}
const ageMin = (ms, now) => (ms == null ? null : Math.max(0, (now - ms) / 60000));
const mean = (a) => { const v = a.filter(isNum); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
const pos = (v) => (isNum(v) && v > 0 ? v : null);

export function localHourOf(now, site) {
  if (!site || !isNum(site.offsetMinutes)) return null;
  return new Date(now + site.offsetMinutes * 60000).getUTCHours();
}

export const GEN_ON_W = 200;
export const FAULT_WINDOW_MS = 48 * 3600 * 1000;
export const faultKey = (f) => [f.sn || "", f.time || f.startedAt || "", f.code || ""].join("|");

function hubStaleMinutes(hub, now) {
  if (!hub || typeof hub !== "object") return null;
  const direct = numOrNull(hub.staleMin ?? hub.ageMin);
  if (direct != null) return direct;
  const sec = numOrNull(hub.ageSec ?? hub.staleSec);
  if (sec != null) return sec / 60;
  const at = parseUtcMs(hub.updatedAt ?? hub.at ?? hub.ts ?? hub.time);
  return at != null ? ageMin(at, now) : null;
}

export function inverterMetrics(i, now) {
  const b = i.battery || {}, g = i.grid || {}, l = i.load || {};
  const grid = isNum(g.power) ? g.power : null;
  const upd = parseUtcMs(i.updatedAt);
  return {
    sn: i.sn, alias: i.alias || null,
    batterySoc: pos(b.soc), batteryVoltage: pos(b.voltage), inverterTempF: pos(i.tempF),
    loadW: isNum(l.power) ? l.power : null,
    gridImportW: grid == null ? null : Math.max(0, grid), gridExportW: grid == null ? null : Math.max(0, -grid),
    pvTodayKwh: numOrNull(i.etoday), dataAgeMin: ageMin(upd, now), status: i.status ?? null,
  };
}

export function buildSnapshot({ plant = {}, flow = null, inverters = [], count = null, events = [], site = null, hub = null, now = Date.now() } = {}) {
  const per = {};
  for (const i of inverters) if (i && i.sn) per[i.sn] = inverterMetrics(i, now);
  const list = Object.values(per);

  const inverterSoc = pos(flow && flow.soc) ?? mean(list.map((i) => i.batterySoc));
  const hubSoc = hub && hub.stale !== true && isNum(hub.soc) && hub.soc >= 0 ? hub.soc : null; // fresh Comm Hub charge wins when present
  const volts = list.map((i) => i.batteryVoltage).filter(isNum);
  const temps = list.map((i) => i.inverterTempF).filter(isNum);
  const ages = list.map((i) => i.dataAgeMin).filter(isNum);
  const plantAge = ageMin(parseUtcMs(plant.updatedAt), now);
  const sumPv = list.map((i) => i.pvTodayKwh).filter(isNum);
  const sumOf = (k) => { const v = list.map((i) => i[k]).filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const gridNet = flow && isNum(flow.grid) ? flow.grid : null;
  const genW = flow && isNum(flow.gen) ? flow.gen : null;

  const metrics = {
    batterySoc: hubSoc ?? inverterSoc, socSource: hubSoc != null ? "hub" : inverterSoc != null ? "inverter" : null, inverterSoc, hubSoc,
    batteryVoltage: volts.length ? Math.min(...volts) : null,
    inverterTempF: temps.length ? Math.max(...temps) : null,
    loadW: flow && isNum(flow.load) ? flow.load : sumOf("loadW"),
    gridImportW: gridNet != null ? Math.max(0, gridNet) : sumOf("gridImportW"),
    gridExportW: gridNet != null ? Math.max(0, -gridNet) : sumOf("gridExportW"),
    pvTodayKwh: sumPv.length ? sumPv.reduce((a, b) => a + b, 0) : numOrNull(plant.etoday),
    dataAgeMin: ages.length ? Math.min(...ages) : plantAge,
    alarmCount: count && isNum(count.alarms) ? count.alarms : null,
    genW, genOn: genW != null && Math.abs(genW) > GEN_ON_W, genRunMin: null,
    hubLinked: Boolean(hub), hubStaleMin: hubStaleMinutes(hub, now),
  };

  const faults = (events || []).filter((f) => f && (!f.at || now - f.at <= FAULT_WINDOW_MS)).map((f) => ({
    key: faultKey(f), sn: f.sn || null, code: f.code || null, time: f.time || f.startedAt || null, at: f.at || null,
    name: f.name || null, message: f.message || null, alias: (per[f.sn] && per[f.sn].alias) || null,
  }));

  return { plantId: String(plant.id ?? ""), plantName: plant.name || `Plant ${plant.id ?? ""}`.trim(), ts: now, localHour: localHourOf(now, site), metrics, inverters: per, faults, context: { seenFaultKeys: null } };
}

// The thin row stored in noah_snapshots.data (and read back as the previous state).
export function thinSnapshot(s, { failedFaultKeys = [] } = {}) {
  const drop = new Set(failedFaultKeys);
  return { m: s.metrics, localHour: s.localHour, faultKeys: s.faults.map((f) => f.key).filter((k) => !drop.has(k)).slice(0, 200),
    inv: Object.fromEntries(Object.entries(s.inverters).map(([sn, i]) => [sn, { soc: i.batterySoc, v: i.batteryVoltage, t: i.inverterTempF, age: i.dataAgeMin }])) };
}

// Consecutive minutes the generator has been on, ending now. rows = [{ts (ISO or ms), data}] newest first (stored thin rows).
export function genRunMinutes(currentOn, rows, now) {
  if (!currentOn) return 0;
  let since = now;
  for (const r of rows || []) {
    if (!(r && r.data && r.data.m && r.data.m.genOn)) break;
    const t = typeof r.ts === "number" ? r.ts : Date.parse(r.ts);
    if (Number.isFinite(t)) since = Math.min(since, t);
  }
  return Math.max(0, (now - since) / 60000);
}
