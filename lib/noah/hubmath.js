// FourScoped Comm Hub math (pure: no fetch, no Supabase). See docs/hub-integration.md.
//
// Sign conventions:
//   hub pack_current_a: + = CHARGING the bank, - = discharging.  hubPowerW = pack V * pack A (+ charging). DIAGNOSTIC ONLY.
//   Noah battery W:     + = DISCHARGING, - = charging (what the inverters push into or pull from the bank). THIS is the headline power.
// VERIFIED 2026-12-20: the hub pack CURRENT undercounts at low current (bank A RS485 reads 0.0 A while bank B CAN reads -11 A), so it is never
// used for a headline power figure, an external charger estimate or a charging state. The hub SOC and remaining Ah (BMS coulomb counting) are
// trustworthy and drive the SOC ring; bank power over time comes from the slope of remaining Ah (lib/noah/bankbalance.js).
import { parseSiteLocalTz, zoneOffsetMinutes } from "./sitetime.js";

export const NOMINAL_V = 51.2;
export const BUCKET_MIN = 5;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => { if (v == null || v === "" || typeof v === "boolean") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const pad2 = (n) => String(n).padStart(2, "0");
export const roundTo = (v, d = 0) => { if (!isNum(v)) return null; const k = 10 ** d; return Math.round(v * k) / k; };

// Hub pack power in W, + = charging. Null when either input is missing.
export function hubPowerW(volts, amps) {
  const v = num(volts), a = num(amps);
  return v == null || a == null ? null : roundTo(v * a);
}

// kWh left at the nominal 51.2 V (not live volts), from the hub's remaining Ah.
export const kwhRemaining = (remainingAh, nominalV = NOMINAL_V) => (isNum(num(remainingAh)) ? roundTo(num(remainingAh) * nominalV / 1000, 1) : null);

// ---- inverter-side consistency (diagnostic) --------------------------------------------------------------------------------
// The Sol-Ark side should balance by itself:  load = pv + grid + gen + batteryW  (W, batteryW + = discharging, grid + = import).
// Sol-Ark's PV-to-battery path loses about 8 to 15 percent in conversion, so the tolerance scales with THROUGHPUT, not with load:
// tol = max(150 W, 12 percent of max(pv, load, |battery|)).
export const BALANCE_TOL_PCT = 0.12;
export const BALANCE_TOL_FLOOR_W = 150;
export const SMALL_SOURCE_W = 300;
export const DISCHARGE_SLACK_W = 300;

// -> {checked, ok, residual, tol, reason}. Needs load and battery; pv/grid/gen default to 0 when missing.
//   micro (optional, already floored): the real capture (2026-11-30) closed with DC PV only, so the balance may close with OR without micro.
//   Second check: with almost no source (pv+grid+gen <= 300 W) the inverters cannot discharge more than load + 300 W.
export function inverterConsistency({ pv, grid, gen, load, batteryW, micro = 0 } = {}) {
  const L = num(load), B = num(batteryW);
  if (L == null || B == null) return { checked: false, ok: true, residual: null, tol: null, reason: null };
  const P = num(pv) ?? 0, G = num(grid) ?? 0, N = num(gen) ?? 0, M = num(micro) ?? 0;
  const tol = Math.max(BALANCE_TOL_FLOOR_W, BALANCE_TOL_PCT * Math.max(P, L, Math.abs(B)));
  const withMicro = L - (P + G + N + B);
  const withoutMicro = M > 0 ? L - (P - M + G + N + B) : withMicro;
  const residual = Math.abs(withoutMicro) < Math.abs(withMicro) ? withoutMicro : withMicro;
  const small = P + G + N <= SMALL_SOURCE_W;
  const overDischarge = small && B > L + DISCHARGE_SLACK_W;
  const ok = Math.abs(residual) <= tol && !overDischarge;
  return { checked: true, ok, residual: Math.round(residual), tol: Math.round(tol), reason: ok ? null : "inverter-inconsistent" };
}

// Calm note under the flow diagram (Home node shows "readings differ") only when the residual exceeds the tolerance.
export const GATE_NOTE = "Sol-Ark power readings do not balance right now";

// ---- Comm Hub pack current, per bank (DIAGNOSTIC) ---------------------------------------------------------------------------
// Bank B = CAN (700 Ah), bank A = RS485 (2300 Ah). The hub reports packsFound 1 on RS485. partial = bank A reads exactly 0.0 A while bank B has
// |A| of 5 or more: the site current is then missing most of the real current.
export const PARTIAL_B_MIN_A = 5;
export function currentPartial(bankAA, bankBA) {
  const a = num(bankAA), b = num(bankBA);
  return a != null && b != null && a === 0 && Math.abs(b) >= PARTIAL_B_MIN_A;
}

// Hours to full (power < 0, charging) or to empty (power > 0, discharging) from the Sol-Ark battery power (+ discharging) and the hub's remaining Ah.
// Null when the power is below 200 W (idle).
export function timeToLimitW(remainingAh, totalAh, batteryW, nominalV = NOMINAL_V, minW = 200) {
  const r = num(remainingAh), t = num(totalAh), p = num(batteryW);
  if (r == null || t == null || p == null || Math.abs(p) < minW) return null;
  if (p < 0) return { dir: "full", hours: Math.max(0, ((t - r) * nominalV) / -p) };
  return { dir: "empty", hours: Math.max(0, (r * nominalV) / p) };
}

// ---- site-local time -------------------------------------------------------------------------------------------------------
export function localParts(ms, tz) {
  const off = zoneOffsetMinutes(ms, tz);
  const d = new Date(ms + (off == null ? 0 : off) * 60000);
  return { date: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`, h: d.getUTCHours(), m: d.getUTCMinutes() };
}
export const ymdAdd = (ymd, days) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10); };
// UTC ms of local midnight starting `date` in `tz`.
export const dayStartMs = (date, tz) => parseSiteLocalTz(`${date} 00:00:00`, tz);
// [fromMs, toMs) covering site-local days from..to inclusive.
export const rangeMs = (from, to, tz) => [dayStartMs(from, tz), dayStartMs(ymdAdd(to, 1), tz)];

// "HH:mm" floored to 5 minutes (same clock rule as lib/noah/invday bucket5).
export const bucketHm = (h, m) => `${pad2(h)}:${pad2(m - (m % BUCKET_MIN))}`;
export const bucket5 = (hm) => { const [h, m] = String(hm).split(":").map(Number); return Number.isFinite(h) && Number.isFinite(m) ? bucketHm(h, m) : String(hm); };

// Normalizes one comm_hub_readings row (numbers may arrive as strings). recordedMs = UTC epoch ms.
export function normalizeReading(r) {
  if (!r) return null;
  const ms = Date.parse(r.recorded_at);
  if (!Number.isFinite(ms)) return null;
  const volts = num(r.pack_voltage_v), amps = num(r.pack_current_a);
  const dec = r.decoded && typeof r.decoded === "object" ? r.decoded : null;
  const bankBA = num(r.bank_b_a ?? (dec && dec.can && dec.can.packCurrentA)), bankAA = num(r.bank_a_a ?? (dec && dec.inverter && dec.inverter.packCurrentA));
  const packsFound = num(r.packs ?? (dec && dec.device && dec.device.packsFound));
  return {
    bankBA, bankAA, packsFound,
    recordedMs: ms, soc: num(r.soc_pct), socMin: num(r.soc_min), socMax: num(r.soc_max), volts, amps, powerW: hubPowerW(volts, amps),
    remainingAh: num(r.remaining_ah), totalAh: num(r.total_ah), cellMinV: num(r.cell_min_v), cellMaxV: num(r.cell_max_v), cellDeltaMv: num(r.cell_delta_mv),
    tempMinC: num(r.temp_min_c), tempMaxC: num(r.temp_max_c), warnings: Array.isArray(r.warnings) ? r.warnings.filter(Boolean).map(String) : [],
  };
}

// Readings (normalized or raw rows) -> 5-minute buckets in site time.
//   multiDay false: key "HH:mm"; true: "YYYY-MM-DD HH:mm". Each bucket = mean soc, volts, amps and powerW (mean of the instantaneous V*A), n samples.
export function bucketReadings(rows, tz, { multiDay = false } = {}) {
  const acc = new Map();
  for (const raw of rows || []) {
    const r = raw && raw.recordedMs != null ? raw : normalizeReading(raw);
    if (!r) continue;
    const p = localParts(r.recordedMs, tz);
    const hm = bucketHm(p.h, p.m);
    const key = multiDay ? `${p.date} ${hm}` : hm;
    let a = acc.get(key);
    if (!a) { a = { t: key, n: 0, s: { soc: [0, 0], volts: [0, 0], amps: [0, 0], powerW: [0, 0] } }; acc.set(key, a); }
    a.n++;
    for (const f of ["soc", "volts", "amps", "powerW"]) if (isNum(r[f])) { a.s[f][0] += r[f]; a.s[f][1]++; }
  }
  return [...acc.values()].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0)).map((a) => {
    const mean = (f, d) => (a.s[f][1] ? roundTo(a.s[f][0] / a.s[f][1], d) : null);
    return { t: a.t, soc: mean("soc", 1), volts: mean("volts", 2), amps: mean("amps", 1), powerW: mean("powerW", 0), n: a.n };
  });
}

// Merge hub buckets with the plant Day series (rows {t:"HH:mm", battery: W + discharging}) on the 5-minute key.
//   -> {rows:[{t, hubSoc, hubChargeW, inverterBatteryW}], totals:{hubChargedKwh, hubDischargedKwh}}
// hubChargeW (V * A) is a DIAGNOSTIC only (it undercounts at low current); the Day chart uses the hub for SOC and Sol-Ark for power.
export function mergeHubDay(hubBuckets, planSeries, { stepMin = BUCKET_MIN } = {}) {
  const hub = new Map((hubBuckets || []).map((b) => [b.t, b]));
  const inv = new Map();
  for (const r of planSeries || []) { const k = bucket5(r.t); if (isNum(r.battery)) inv.set(k, r.battery); }
  const keys = [...new Set([...hub.keys(), ...inv.keys()])].sort();
  const k = stepMin / 60 / 1000;
  const totals = { hubChargedKwh: 0, hubDischargedKwh: 0 };
  const rows = keys.map((t) => {
    const h = hub.get(t), b = inv.has(t) ? inv.get(t) : null;
    const hubW = h ? h.powerW : null;
    if (isNum(hubW)) { if (hubW > 0) totals.hubChargedKwh += hubW * k; else totals.hubDischargedKwh += -hubW * k; }
    return { t, hubSoc: h ? h.soc : null, hubChargeW: hubW, inverterBatteryW: b };
  });
  totals.hubChargedKwh = roundTo(totals.hubChargedKwh, 2); totals.hubDischargedKwh = roundTo(totals.hubDischargedKwh, 2);
  return { rows, totals };
}

// The state object `hubstate` returns for an unlinked plant (every field null so the UI can read it blindly).
export const UNLINKED_HUB = Object.freeze({ linked: false, siteName: null, soc: null, socMin: null, socMax: null, volts: null, amps: null, powerW: null, remainingAh: null, totalAh: null,
  kwhRemaining: null, bankBA: null, bankAA: null, packsFound: null, currentPartial: false, cellMinV: null, cellMaxV: null, cellDeltaMv: null, tempC: null, tempMinC: null, tempMaxC: null, warnings: [], recordedAt: null, ageSec: null, stale: null, staleAfterMin: null, timezone: null });

// link {hubName}, site {name, nominal_pack_voltage, stale_after_minutes, timezone}, reading = normalizeReading(...) or null.
export function buildHubState(link, site, reading, nowMs = Date.now()) {
  if (!link) return { ...UNLINKED_HUB, warnings: [] };
  const staleMin = num(site && site.stale_after_minutes) || 20;
  const nominal = num(site && site.nominal_pack_voltage) || NOMINAL_V;
  const base = { ...UNLINKED_HUB, warnings: [], linked: true, siteName: (site && site.name) || link.hub_name || null, staleAfterMin: staleMin, timezone: (site && site.timezone) || "America/New_York", stale: true };
  if (!reading) return base;
  const ageSec = Math.round((nowMs - reading.recordedMs) / 1000);
  const tempC = isNum(reading.tempMinC) && isNum(reading.tempMaxC) ? roundTo((reading.tempMinC + reading.tempMaxC) / 2, 1) : reading.tempMaxC ?? reading.tempMinC ?? null;
  return { ...base, soc: reading.soc, socMin: reading.socMin, socMax: reading.socMax, volts: reading.volts, amps: reading.amps, powerW: reading.powerW,
    remainingAh: reading.remainingAh, totalAh: reading.totalAh, kwhRemaining: kwhRemaining(reading.remainingAh, nominal),
    bankBA: reading.bankBA, bankAA: reading.bankAA, packsFound: reading.packsFound, currentPartial: currentPartial(reading.bankAA, reading.bankBA),
    cellMinV: reading.cellMinV, cellMaxV: reading.cellMaxV, cellDeltaMv: reading.cellDeltaMv, tempC, tempMinC: reading.tempMinC, tempMaxC: reading.tempMaxC,
    warnings: reading.warnings, recordedAt: new Date(reading.recordedMs).toISOString(), ageSec, stale: ageSec > staleMin * 60 };
}

// Fresh and usable as the battery source (linked, not stale, has a SOC).
export const hubUsable = (h) => Boolean(h && h.linked && h.stale === false && isNum(h.soc));
