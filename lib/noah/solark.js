// MySolArk cloud client + normalizers. Pure of Next/Supabase so it is testable with a mocked fetch.
// Endpoint shapes follow the documented Sol-Ark / Sunsynk cloud API (api.solarkcloud.com) and are
// UNVERIFIED against Jason's live account: every normalizer is tolerant and the admin "diagnostics"
// action captures raw responses so shapes can be corrected from real data.

import * as CAND from "./candidates.js";

export const DEFAULT_BASE = "https://api.solarkcloud.com";

const LOGIN_BODIES = [
  (u, p) => ({ username: u, password: p, grant_type: "password", client_id: "csp-web", source: "elinter", areaCode: "sunsynk" }),
  (u, p) => ({ username: u, password: p, grant_type: "password", client_id: "csp-web" }),
  (u, p) => ({ username: u, password: p, grant_type: "password", client_id: "csp-web", source: "sunsynk", areaCode: "sunsynk" }),
];

const num = (v) => { const n = typeof v === "string" ? parseFloat(v) : v; return Number.isFinite(n) ? n : 0; };
const pick = (o, keys, d = 0) => { for (const k of keys) if (o && o[k] != null && o[k] !== "") return num(o[k]); return d; };

export class SolArkError extends Error {
  constructor(msg, status = 502, extra) { super(msg); this.status = status; this.extra = extra; }
}

async function getJson(fetchFn, url, init) {
  const r = await fetchFn(url, init);
  let j = null;
  try { j = await r.json(); } catch { /* non-JSON */ }
  return { ok: r.ok, status: r.status, json: j };
}

export async function login(username, password, { base = DEFAULT_BASE, fetchFn = fetch } = {}) {
  let last = null;
  for (const mk of LOGIN_BODIES) {
    const { ok, status, json } = await getJson(fetchFn, `${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(mk(username, password)),
    });
    const d = json && json.data;
    if (ok && d && d.access_token) {
      return { token: d.access_token, refresh: d.refresh_token || null, expiresAt: Date.now() + (num(d.expires_in) || 3600) * 1000 - 60000, base };
    }
    last = { status, msg: json && (json.msg || json.message) };
    if (json && json.code === 102) break; // wrong password: do not retry other bodies
  }
  throw new SolArkError(last?.msg || "Sol-Ark login failed", last?.status === 401 ? 401 : 401, last);
}

// Does a response carry anything? (null, [] and {} do not.)
export function hasContent(d) {
  if (d == null) return false;
  if (Array.isArray(d)) return d.length > 0;
  if (typeof d === "object") return Object.keys(d).length > 0;
  return true;
}

// Try candidate endpoints in order; first usable response wins. Never throws on failures (a 401 is rethrown so the
// caller can re-login). If none has content but some answered, the first empty answer is returned.
// candidates: ["/path" | {path, query}]; get(path, query) is the client getter.
export async function firstOk(get, candidates, { accept = hasContent } = {}) {
  const errors = [];
  let empty = null;
  for (const c of candidates || []) {
    const { path, query } = typeof c === "string" ? { path: c } : c;
    try {
      const data = await get(path, query);
      if (data == null) { errors.push({ path, error: "empty response" }); continue; }
      if (accept(data)) return { path, data, errors };
      if (!empty) empty = { path, data };
    } catch (e) {
      if (e instanceof SolArkError && e.status === 401) throw e;
      errors.push({ path, error: String(e.message || e), status: e.status });
    }
  }
  if (empty) return { ...empty, errors };
  return { path: null, data: null, errors };
}

export function client(session, { fetchFn = fetch } = {}) {
  const base = session.base || DEFAULT_BASE;
  async function get(path, query) {
    const qs = query ? "?" + new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])) : "";
    const { ok, status, json } = await getJson(fetchFn, `${base}${path}${qs}`, {
      headers: { Authorization: `Bearer ${session.token}`, Accept: "application/json" },
    });
    if (status === 401) throw new SolArkError("Sol-Ark session expired", 401);
    if (!ok || !json) throw new SolArkError(`Sol-Ark ${path} failed (${status})`, 502);
    if (json.success === false && json.code && json.code !== 0) throw new SolArkError(json.msg || "Sol-Ark error", 502, json);
    return json.data !== undefined ? json.data : json;
  }
  const fo = (candidates, opts) => firstOk(get, candidates, opts);
  // Every candidate, none short-circuits (diagnostics).
  const probe = async (candidates) => Promise.all((candidates || []).map(async (c) => {
    const { path, query } = typeof c === "string" ? { path: c } : c;
    try { return { path, ok: true, data: await get(path, query) }; }
    catch (e) { return { path, ok: false, error: String(e.message || e), status: e.status }; }
  }));
  return {
    get,
    firstOk: fo,
    probe,
    plantAlarms: (id, o) => fo(CAND.plantAlarms(id, o)),
    plantAlarmCount: (id) => { const c = CAND.plantAlarms(id, { state: "active", limit: 1 })[0]; return get(c.path, c.query); },
    inverterAlarms: (sn, o) => fo(CAND.inverterAlarms(sn, o)),
    inverterSections: async (sn) => {
      const sec = CAND.realtimeSections(sn);
      const names = Object.keys(sec);
      const res = await Promise.all(names.map((n) => fo(sec[n])));
      return Object.fromEntries(names.map((n, i) => [n, res[i]]));
    },
    inverterEnergySections: async (sn, kind, date) => {
      const sec = CAND.inverterEnergySections(sn, kind, date);
      const names = Object.keys(sec);
      const res = await Promise.all(names.map((n) => fo(sec[n])));
      return Object.fromEntries(names.map((n, i) => [n, res[i]]));
    },
    plants: () => get("/api/v1/plants", { page: 1, limit: 100 }),
    plantInverters: (id) => get(`/api/v1/plant/${id}/inverters`, { page: 1, limit: 100, status: -1, type: -2 }),
    flow: (id) => get(`/api/v1/plant/energy/${id}/flow`),
    energy: (id, kind, date) => get(`/api/v1/plant/energy/${id}/${kind}`, { lan: "en", date, id }),
    inverterRealtime: (sn) => get(`/api/v1/inverter/${sn}/realtime`, { sn, lan: "en" }),
    inverterInput: (sn) => get(`/api/v1/inverter/${sn}/realtime/input`),
    inverterGrid: (sn) => get(`/api/v1/inverter/grid/${sn}/realtime`, { sn }),
    inverterLoad: (sn) => get(`/api/v1/inverter/load/${sn}/realtime`, { sn }),
    inverterOutput: (sn) => get(`/api/v1/inverter/${sn}/realtime/output`),
    inverterBattery: (sn) => get(`/api/v1/inverter/battery/${sn}/realtime`, { sn, lan: "en" }),
    inverterDay: (sn, kind, date) => get(`/api/v1/inverter/${sn}/${kind}/day`, { lan: "en", date }),
    inverterSettings: (sn) => get(`/api/v1/common/setting/${sn}/read`),
  };
}

// ── normalizers ──────────────────────────────────────────────────────────────

export function normalizePlants(data) {
  const infos = (data && (data.infos || data.records || data)) || [];
  return (Array.isArray(infos) ? infos : []).map((p) => ({
    id: String(p.id), name: p.name || `Plant ${p.id}`,
    status: p.status, address: p.address || null, pac: pick(p, ["pac", "power"]), etoday: pick(p, ["etoday", "eToday"]),
    etotal: pick(p, ["etotal", "eTotal"]), updatedAt: p.updateAt || p.updateTime || null,
  }));
}

export function normalizeInverters(data) {
  const infos = (data && (data.infos || data.records || data)) || [];
  return (Array.isArray(infos) ? infos : []).map((i) => ({
    sn: String(i.sn || i.serialNo || ""), alias: i.alias || null, model: i.model || i.type || null,
    status: i.status, pac: pick(i, ["pac"]), etoday: pick(i, ["etoday"]), etotal: pick(i, ["etotal"]),
    gsn: i.gsn || null, updatedAt: i.updateAt || null,
  })).filter((i) => i.sn);
}

// Live power-flow for one plant. Sign conventions: grid +import/-export, battery +discharge/-charge.
export function normalizeFlow(d) {
  d = d || {};
  const pv = pick(d, ["pvPower", "pv"]);
  const load = pick(d, ["loadOrEpsPower", "loadPower", "load"]);
  const grid = pick(d, ["gridOrMeterPower", "gridPower", "grid"]);
  const battRaw = pick(d, ["battPower", "batteryPower", "batt"]);
  const gen = pick(d, ["genPower", "gen"]);
  const soc = pick(d, ["soc", "SOC"]);
  // Flags tell us direction: battTo = true means battery discharging to the house.
  const toBat = d.toBat === true || d.toBat === "true";
  const batTo = d.batTo === true || d.batTo === "true";
  const toGrid = d.toGrid === true || d.toGrid === "true";
  const gridTo = d.gridTo === true || d.gridTo === "true";
  const battery = batTo ? Math.abs(battRaw) : toBat ? -Math.abs(battRaw) : battRaw;
  const gridNet = gridTo ? Math.abs(grid) : toGrid ? -Math.abs(grid) : grid;
  return { pv, load, grid: gridNet, battery, gen, soc, raw: undefined };
}

// Home load is balance-derived when the reported value is missing (mirrors the Midnite lesson).
export const balanceLoad = (f) => f.load > 0 ? f.load : Math.max(0, f.pv + f.grid + f.battery + f.gen);

// Energy series: infos = [{label, unit, records:[{time,value}]}]
export function normalizeEnergy(data, kind) {
  const infos = (data && data.infos) || [];
  const by = {};
  for (const s of infos) by[(s.label || s.name || "").toLowerCase()] = s;
  const rows = new Map();
  const put = (field, series, unitScale = 1) => {
    if (!series) return;
    for (const r of series.records || []) {
      const t = r.time ?? r.date ?? r.label;
      if (t == null) continue;
      const row = rows.get(t) || { t };
      row[field] = num(r.value) * unitScale;
      rows.set(t, row);
    }
  };
  const find = (...names) => { for (const n of names) for (const k of Object.keys(by)) if (k.includes(n)) return by[k]; return null; };
  put("pv", find("pv", "solar", "production"));
  put("load", find("load", "consumption"));
  put("grid", find("grid", "import"));
  put("export", find("export", "feed"));
  put("battery", find("batt"));
  put("soc", find("soc"));
  const out = [...rows.values()].sort((a, b) => String(a.t).localeCompare(String(b.t), undefined, { numeric: true }));
  const sum = (f) => out.reduce((s, r) => s + (r[f] || 0), 0);
  return { kind, unit: (infos[0] && infos[0].unit) || (kind === "day" ? "W" : "kWh"), series: out,
    totals: kind === "day" ? null : { pv: sum("pv"), load: sum("load"), grid: sum("grid"), export: sum("export") },
    labels: infos.map((s) => s.label) };
}

export function normalizeBattery(d) {
  d = d || {};
  return {
    soc: pick(d, ["soc", "capacity"]), voltage: pick(d, ["voltage", "batteryVolt"]), current: pick(d, ["current"]),
    power: pick(d, ["power", "batteryPower"]), temp: pick(d, ["temp", "temperature"]),
    chargeToday: pick(d, ["etodayChg", "todayCharge"]), dischargeToday: pick(d, ["etodayDischg", "todayDischarge"]),
    chargeTotal: pick(d, ["etotalChg"]), dischargeTotal: pick(d, ["etotalDischg"]),
    status: d.status ?? null, bmsSoh: pick(d, ["soh", "bmsSoh"], null),
    capacity: pick(d, ["batteryCapacity", "capacityAh", "ratedCapacity", "bmsCapacity"], null),
  };
}

// Sol-Ark "realtime" blocks arrive as {vip:[{volt,current,power}], pac, fac, ...}
export function normalizeRealtimeBlock(d) {
  d = d || {};
  const vip = Array.isArray(d.vip) ? d.vip : [];
  return {
    power: pick(d, ["pac", "totalPower", "power"]), freq: pick(d, ["fac", "freq"]),
    legs: vip.map((v) => ({ v: num(v.volt), a: num(v.current), w: num(v.power) })),
    etoday: pick(d, ["etoday"]), etotal: pick(d, ["etotal"]),
    pv: Array.isArray(d.pvIV) ? d.pvIV.map((s) => ({ v: num(s.vpv), a: num(s.ipv), w: num(s.ppv), todayKwh: num(s.todayPv) })) : [],
  };
}
