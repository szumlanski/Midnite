// MySolArk cloud client + normalizers. Pure of Next/Supabase so it is testable with a mocked fetch.
// Endpoint shapes follow the documented Sol-Ark / Sunsynk cloud API (api.solarkcloud.com) and are
// UNVERIFIED against Jason's live account: every normalizer is tolerant and the admin "diagnostics"
// action captures raw responses so shapes can be corrected from real data.

import * as CAND from "./candidates.js";
import { floorMicro } from "./micro.js";

export const DEFAULT_BASE = "https://api.solarkcloud.com";
// The MySolArk web app calls this host (seen in a real browser request). Used as a second host by the sweep.
export const ALT_BASE = "https://p2.api.solarkcloud.com";
export const BASES = [DEFAULT_BASE, ALT_BASE];
// Headers the real web app sends (some endpoints may check them). The bearer token is added per request, never logged.
export const WEB_HEADERS = { Origin: "https://www.mysolark.com", Referer: "https://www.mysolark.com/", Accept: "application/json" };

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
      headers: { ...WEB_HEADERS, "Content-Type": "application/json" },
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

// A MySolArk HTTP 200 can still be a failure: {"msg":"No Permissions","code":2} (no data), or success:false.
// VERIFIED from a real capture 2026-11-30. Returns the failure message, or null when the body is a success.
export function apiFailure(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const code = typeof json.code === "string" && json.code.trim() !== "" ? Number(json.code) : json.code;
  const badCode = typeof code === "number" && Number.isFinite(code) && code !== 0;
  const noData = json.data === undefined || json.data === null;
  if (json.success === false || (badCode && noData)) return String(json.msg || json.message || `Sol-Ark error code ${json.code}`);
  return null;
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
  const defBase = session.base || DEFAULT_BASE;
  const qsOf = (query) => (query ? "?" + new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])) : "");
  // Never throws on HTTP status: returns {status, json, ok} so the sweep can record 400s and "No Permissions".
  async function rawGet(path, query, { base = defBase } = {}) {
    const r = await getJson(fetchFn, `${base}${path}${qsOf(query)}`, { headers: { ...WEB_HEADERS, Authorization: `Bearer ${session.token}` } });
    return { ...r, failure: apiFailure(r.json) };
  }
  async function get(path, query, opts) {
    const { ok, status, json, failure } = await rawGet(path, query, opts);
    if (status === 401) throw new SolArkError("Sol-Ark session expired", 401);
    if (!ok || !json) throw new SolArkError(`Sol-Ark ${path} failed (${status})`, 502);
    if (failure) { const e = new SolArkError(failure, 502, json); e.apiCode = json.code; throw e; }
    return json.data !== undefined ? json.data : json;
  }
  const fo = (candidates, opts) => firstOk(get, candidates, opts);
  // Per-inverter history (request VERIFIED from a real web request 2026-11-30, response shape UNVERIFIED):
  //   GET /api/v1/inverter/{sn}/day?sn&date&edate&lan=en&params=16,18,...  The web host (p2) is tried first, then api.solarkcloud.com.
  // inverterDayRaw never throws on HTTP status (a 401 still throws so withClient re-logs in): {ok, status, json, failure, msg, base}.
  async function inverterDayRaw(sn, { date, edate, params, bases } = {}) {
    const query = { sn, date, edate: edate || date, lan: "en", params: Array.isArray(params) ? params.join(",") : params };
    let last = null, last401 = null;
    for (const base of bases && bases.length ? bases : [ALT_BASE, DEFAULT_BASE]) {
      const r = await rawGet(`/api/v1/inverter/${sn}/day`, query, { base });
      if (r.status === 401) { last401 = r; continue; }  // try the other host before giving up: a 401 on one host must not kill the call
      const msg = r.failure || (r.json && (r.json.msg || r.json.message || r.json.error)) || (r.ok ? null : `HTTP ${r.status}`);
      last = { ok: r.status === 200 && !r.failure && Boolean(r.json), status: r.status, json: r.json, failure: r.failure, msg: msg ? String(msg).slice(0, 200) : null, base };
      if (last.ok) return last;
    }
    if (!last && last401) throw new SolArkError("Sol-Ark session expired", 401);
    return last || { ok: false, status: 401, json: null, failure: null, msg: "Sol-Ark session expired", base: null };
  }
  async function inverterDay(sn, opts) {
    const r = await inverterDayRaw(sn, opts);
    if (!r.ok) { const e = new SolArkError(r.msg || `Sol-Ark inverter day failed (${r.status})`, 502, { status: r.status }); e.httpStatus = r.status; throw e; }
    return r.json.data !== undefined ? r.json.data : r.json;
  }
  // Every candidate, none short-circuits (diagnostics).
  const probe = async (candidates) => Promise.all((candidates || []).map(async (c) => {
    const { path, query } = typeof c === "string" ? { path: c } : c;
    try { return { path, ok: true, data: await get(path, query) }; }
    catch (e) { return { path, ok: false, error: String(e.message || e), status: e.status }; }
  }));
  return {
    get,
    rawGet,
    firstOk: fo,
    probe,
    plantAlarms: (id, o) => fo(CAND.plantAlarms(id, o)),
    // VERIFIED 2026-11-30: {warning, fault, total, normal, offline, updateAt}
    inverterCount: async (id) => normalizeInverterCount(await get(`/api/v1/plant/${id}/inverterCount`, { invType: -1 })),
    inverterAlarms: (sn, o) => fo(CAND.inverterAlarms(sn, o)),
    inverterSections: async (sn) => {
      const sec = CAND.realtimeSections(sn);
      const names = Object.keys(sec);
      const res = await Promise.all(names.map((n) => fo(sec[n])));
      return Object.fromEntries(names.map((n, i) => [n, res[i]]));
    },
    inverterEnergySections: async (sn, kind, date, plantId) => {
      const sec = CAND.inverterEnergySections(sn, kind, date, plantId);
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
    inverterDayRaw,
    inverterDay,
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

// {warning, fault, total, normal, offline, updateAt} -> alarms = warning + fault (null fields when absent).
export function normalizeInverterCount(d) {
  if (!d || typeof d !== "object") return null;
  const n = (k) => (d[k] == null || d[k] === "" ? null : num(d[k]));
  const warning = n("warning"), fault = n("fault");
  return { warning, fault, total: n("total"), normal: n("normal"), offline: n("offline"), updateAt: d.updateAt || null,
    alarms: warning == null && fault == null ? null : (warning || 0) + (fault || 0) };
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
// VERIFIED against a real capture (2026-11-30, plant 123673): pvPower 2132, minPower 468 (micro inverter, AC-coupled
// solar), battPower 457 with batTo=true (battery -> load; toBat=true would mean charging), loadOrEpsPower 2533.
// pvPower + battPower = 2589 vs load 2533 (2.2% conversion loss), so load closes WITHOUT minPower: the micro
// inverter output is not in the metered balance. We still count it as solar (Jason's rule) and show it separately.
// The `existsMin` flag was false while minPower was 468 and minTo true, so the flag is ignored; the value decides.
export function normalizeFlow(d) {
  d = d || {};
  const pvDc = pick(d, ["pvPower", "pv"]);
  const micro = floorMicro(pick(d, ["minPower", "microPower"])); // meter artifact under MICRO_FLOOR_W (lib/noah/micro.js)
  const load = pick(d, ["loadOrEpsPower", "loadPower", "load"]);
  const grid = pick(d, ["gridOrMeterPower", "gridPower", "grid"]);
  const battRaw = pick(d, ["battPower", "batteryPower", "batt"]);
  const gen = pick(d, ["genPower", "gen"]);
  const soc = pick(d, ["soc", "SOC"]);
  const t = (v) => v === true || v === "true";
  const battery = t(d.batTo) ? Math.abs(battRaw) : t(d.toBat) ? -Math.abs(battRaw) : battRaw;
  const gridNet = t(d.gridTo) ? Math.abs(grid) : t(d.toGrid) ? -Math.abs(grid) : grid;
  return { pv: pvDc + micro, pvDc, micro, load, grid: gridNet, battery, gen, soc, raw: undefined };
}

// Home load is balance-derived when the reported value is missing (mirrors the Midnite lesson).
export const balanceLoad = (f) => f.load > 0 ? f.load : Math.max(0, f.pv + f.grid + f.battery + f.gen);

// Energy series: infos = [{label, unit, records:[{time,value}]}]
// VERIFIED real labels (2026-11-30). Day (W, 5-min): PV, Battery, SOC, Grid, Load, Micro Inverter.
// Month/Year (kWh): Load, PV, Export, Import, Charge, Discharge.
// Row fields: pvDc (label PV), micro (Micro Inverter, AC-coupled solar), pv = pvDc + micro (total solar), load,
// grid (Grid on day, Import on month/year), export, battery (day, W: + discharge / - charge, see docs), soc,
// charge, discharge (month/year kWh). Day Grid W is signed (+import/-export): export is split out by the chart.
export function normalizeEnergy(data, kind) {
  const infos = (data && data.infos) || [];
  const by = {};
  for (const s of infos) by[(s.label || s.name || "").toLowerCase().trim()] = s;
  const rows = new Map();
  const put = (field, series) => {
    if (!series) return;
    for (const r of series.records || []) {
      const t = r.time ?? r.date ?? r.label;
      if (t == null) continue;
      const row = rows.get(t) || { t };
      row[field] = num(r.value);
      rows.set(t, row);
    }
  };
  const exact = (...names) => { for (const n of names) if (by[n]) return by[n]; return null; };
  const find = (...names) => exact(...names) || (() => { for (const n of names) for (const k of Object.keys(by)) if (k.includes(n)) return by[k]; return null; })();
  const microS = find("micro");
  const pvS = exact("pv") || [...Object.keys(by)].filter((k) => !k.includes("micro")).map((k) => (/(pv|solar|production)/.test(k) ? by[k] : null)).find(Boolean) || null;
  put("pvDc", pvS);
  put("micro", microS);
  if (kind === "day") for (const r of rows.values()) if (r.micro != null) r.micro = floorMicro(r.micro); // overnight meter artifact is not solar
  put("load", find("load", "consumption"));
  put("grid", exact("grid", "import") || find("grid", "import"));
  put("export", find("export", "feed"));
  put("battery", exact("battery") || find("batt"));
  put("soc", find("soc"));
  put("charge", exact("charge"));
  put("discharge", exact("discharge"));
  const out = [...rows.values()].sort((a, b) => String(a.t).localeCompare(String(b.t), undefined, { numeric: true }));
  for (const r of out) if (r.pvDc != null || r.micro != null) r.pv = (r.pvDc || 0) + (r.micro || 0);
  const sum = (f) => out.reduce((s, r) => s + (r[f] || 0), 0);
  return { kind, unit: (infos[0] && infos[0].unit) || (kind === "day" ? "W" : "kWh"), series: out,
    totals: kind === "day" ? null : { pv: sum("pv"), pvDc: sum("pvDc"), micro: sum("micro"), load: sum("load"), grid: sum("grid"), export: sum("export"), charge: sum("charge"), discharge: sum("discharge") },
    hasMicro: Boolean(microS),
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
