// FourScoped Comm Hub math (pure: no fetch, no Supabase). See docs/hub-integration.md.
//
// Sign conventions (VERIFIED from 30 h of hub data):
//   hub pack_current_a: + = CHARGING the bank, - = discharging.  hubPowerW = pack V * pack A (+ charging).
//   Noah battery W:     + = DISCHARGING, - = charging (what the inverters push into or pull from the bank).
// Jason: the hub charge rate is accurate and is the sum of solar, load and external chargers wired straight to the batteries,
// which Sol-Ark cannot see. So external chargers = hub net into the bank - what the inverters put into it:
//   externalW = hubChargeW - (-batteryW_noah) = hubChargeW + batteryW_noah   (clamped by a deadband)
import { parseSiteLocalTz, zoneOffsetMinutes } from "./sitetime.js";

export const NOMINAL_V = 51.2;
export const DEADBAND_BASE_W = 150;
export const DEADBAND_PCT = 0.03;
export const LOW_CONF_AGE_SEC = 120;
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

// Estimated hours to full (amps > 0) or empty (amps < 0) from the hub current. Null when the current is below 2 A (idle).
export function timeToLimit(remainingAh, totalAh, amps, minAmps = 2) {
  const r = num(remainingAh), t = num(totalAh), a = num(amps);
  if (r == null || t == null || a == null || Math.abs(a) < minAmps) return null;
  if (a > 0) return { dir: "full", hours: Math.max(0, (t - r) / a) };
  return { dir: "empty", hours: Math.max(0, r / -a) };
}

export const deadbandW = (hubW) => DEADBAND_BASE_W + DEADBAND_PCT * Math.abs(isNum(hubW) ? hubW : 0);

// ---- inverter-side consistency gate ----------------------------------------------------------------------------------------
// LESSON (The Cottages, 2026-12-20 5 AM): the Sol-Ark live load and battery figures can be overstated by 1 to 1.5 kW. externalChargeW =
// hubW + batteryW then turned that error into a phantom 1.45 kW "charger" while the bank was really discharging. So the estimate is only
// trusted when the inverter side balances by itself:  load = pv + grid + gen + batteryW  (all in W, batteryW + = discharging, grid + = import).
export const BALANCE_TOL_PCT = 0.08;
export const BALANCE_TOL_FLOOR_W = 500;
export const SMALL_SOURCE_W = 300;
export const DISCHARGE_SLACK_W = 300;
export const EXT_AGREE_ABS_W = 200;
export const EXT_AGREE_PCT = 0.25;

// -> {checked, ok, residual, tol, reason}. Needs load and battery; pv/grid/gen default to 0 when missing.
//   micro (optional, already floored): the real capture (2026-11-30) closed with DC PV only, so the balance may close with OR without micro.
//   residual = load - (pv + grid + gen + batteryW); tol = 8 % of max(load, 500 W). Second check: with almost no source (pv+grid+gen <= 300 W)
//   the inverters cannot discharge more than load + 300 W.
export function inverterConsistency({ pv, grid, gen, load, batteryW, micro = 0 } = {}) {
  const L = num(load), B = num(batteryW);
  if (L == null || B == null) return { checked: false, ok: true, residual: null, tol: null, reason: null };
  const P = num(pv) ?? 0, G = num(grid) ?? 0, N = num(gen) ?? 0, M = num(micro) ?? 0;
  const tol = BALANCE_TOL_PCT * Math.max(L, BALANCE_TOL_FLOOR_W);
  const withMicro = L - (P + G + N + B);
  const withoutMicro = M > 0 ? L - (P - M + G + N + B) : withMicro;
  const residual = Math.abs(withoutMicro) < Math.abs(withMicro) ? withoutMicro : withMicro;
  const small = P + G + N <= SMALL_SOURCE_W;
  const overDischarge = small && B > L + DISCHARGE_SLACK_W;
  const ok = Math.abs(residual) <= tol && !overDischarge;
  return { checked: true, ok, residual: Math.round(residual), tol: Math.round(tol), reason: ok ? null : "inverter-inconsistent" };
}

// External charger power (W, >= 0) with a confidence. hubW is hubPowerW (+ charging), batteryW is the Noah battery W (+ discharging).
//   ageSec = age of the hub reading; skewSec = known disagreement between the hub clock and the Sol-Ark reading (optional).
//   pv (incl. micro, after the floor), grid (+ import), gen, load (Home), micro: inverter side, for the consistency gate (skipped without load).
// -> {w: number|null, raw: number|null, confidence: "high"|"low"|"none", reason?, residual?}
// w is null (confidence "none") when either source is missing, the hub is older than staleSec (default 20 min), or the inverter side does
// not balance (reason "inverter-inconsistent": NO estimate).
export function externalChargeW({ hubW, batteryW, ageSec = null, skewSec = null, staleSec = 20 * 60, pv, grid, gen, load, micro } = {}) {
  const h = num(hubW), b = num(batteryW);
  if (h == null || b == null) return { w: null, raw: null, confidence: "none", reason: "missing" };
  if (isNum(ageSec) && ageSec > staleSec) return { w: null, raw: null, confidence: "none", reason: "stale" };
  const gate = inverterConsistency({ pv, grid, gen, load, batteryW: b, micro });
  if (!gate.ok) return { w: null, raw: null, confidence: "none", reason: gate.reason, residual: gate.residual };
  const raw = h + b;
  const w = raw >= deadbandW(h) ? Math.round(raw) : 0;
  let reason;
  if (isNum(ageSec) && ageSec > LOW_CONF_AGE_SEC) reason = "age";
  else if (isNum(ageSec) && ageSec < -60) reason = "clock";
  else if (isNum(skewSec) && Math.abs(skewSec) > LOW_CONF_AGE_SEC) reason = "clock";
  return { w, raw: Math.round(raw), confidence: reason ? "low" : "high", ...(reason ? { reason } : {}) };
}

// Persistence: two consecutive polls must agree before the estimate is shown (client side). Both must be numbers.
export function extAgree(prevW, curW) {
  if (!isNum(prevW) || !isNum(curW)) return false;
  return Math.abs(curW - prevW) <= Math.max(EXT_AGREE_ABS_W, EXT_AGREE_PCT * Math.max(prevW, curW));
}

// Plain line for the battery card and flow when the estimate is present and high confidence.
//   "Inverters draw 2.0 kW, chargers add 1.4 kW, net bank -0.6 kW"   (invBatteryW + = discharging, hubW + = charging)
const kw = (w) => `${(Math.abs(w) / 1000).toFixed(1)} kW`;
export function bankLine({ invBatteryW, extW, hubW }) {
  if (!isNum(invBatteryW) || !isNum(extW) || !isNum(hubW)) return null;
  const inv = invBatteryW >= 0 ? `Inverters draw ${kw(invBatteryW)}` : `Inverters add ${kw(invBatteryW)}`;
  const net = `${hubW < 0 ? "-" : ""}${kw(hubW)}`;
  return `${inv}, chargers add ${kw(extW)}, net bank ${net}`;
}

export const GATE_NOTE = "Inverter and Comm Hub readings do not agree, external charging not estimated";
export const HOME_NOTE_W = 600;

// Home check: the inverter-implied bank discharge (load - pv - grid - gen) vs what the hub says the bank really does (-hubW).
// True when the hub discharge is >= 600 W smaller than implied.
export function homeDisagrees({ load, pv, grid, gen, hubW }) {
  const L = num(load), H = num(hubW);
  if (L == null || H == null) return false;
  const implied = L - (num(pv) ?? 0) - (num(grid) ?? 0) - (num(gen) ?? 0);
  return implied - -H >= HOME_NOTE_W;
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
  return {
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
//   -> {rows:[{t, hubSoc, hubChargeW, inverterBatteryW, externalW}], totals:{externalKwh, hubChargedKwh, hubDischargedKwh, coveredBuckets}}
// externalW per bucket uses the same deadband as the live value. A bucket with only one source has externalW null.
export function mergeHubDay(hubBuckets, planSeries, { stepMin = BUCKET_MIN } = {}) {
  const hub = new Map((hubBuckets || []).map((b) => [b.t, b]));
  const inv = new Map();
  for (const r of planSeries || []) {
    const k = bucket5(r.t);
    if (isNum(r.battery)) inv.set(k, r.battery);
    if (isNum(r.load)) inv.set(`${k}#row`, r);
  }
  const keys = [...new Set([...hub.keys(), ...[...inv.keys()].filter((x) => !x.endsWith("#row"))])].sort();
  const k = stepMin / 60 / 1000;
  const totals = { externalKwh: 0, hubChargedKwh: 0, hubDischargedKwh: 0, coveredBuckets: 0 };
  const rows = keys.map((t) => {
    const h = hub.get(t), b = inv.has(t) ? inv.get(t) : null;
    const hubW = h ? h.powerW : null;
    let ext = null;
    const pr = inv.get(`${t}#row`);
    if (isNum(hubW) && isNum(b)) {
      // Same gate as the live value: a bucket whose inverter side does not balance gets no estimate (null), not a phantom charger.
      ext = externalChargeW({ hubW, batteryW: b, ageSec: 0, ...(pr ? { pv: pr.pv, grid: (pr.grid || 0) - (pr.export || 0), load: pr.load, micro: pr.micro } : {}) }).w;
      if (isNum(ext)) { totals.externalKwh += ext * k; totals.coveredBuckets++; }
    }
    if (isNum(hubW)) { if (hubW > 0) totals.hubChargedKwh += hubW * k; else totals.hubDischargedKwh += -hubW * k; }
    return { t, hubSoc: h ? h.soc : null, hubChargeW: hubW, inverterBatteryW: b, externalW: ext };
  });
  totals.externalKwh = roundTo(totals.externalKwh, 2); totals.hubChargedKwh = roundTo(totals.hubChargedKwh, 2); totals.hubDischargedKwh = roundTo(totals.hubDischargedKwh, 2);
  return { rows, totals };
}

// kWh from [{externalW}] samples taken every stepMin minutes.
export const integrateKwh = (rows, key = "externalW", stepMin = BUCKET_MIN) => roundTo((rows || []).reduce((s, r) => s + (isNum(r[key]) ? r[key] : 0), 0) * stepMin / 60 / 1000, 2);

// The state object `hubstate` returns for an unlinked plant (every field null so the UI can read it blindly).
export const UNLINKED_HUB = Object.freeze({ linked: false, siteName: null, soc: null, socMin: null, socMax: null, volts: null, amps: null, powerW: null, remainingAh: null, totalAh: null,
  kwhRemaining: null, cellMinV: null, cellMaxV: null, cellDeltaMv: null, tempC: null, tempMinC: null, tempMaxC: null, warnings: [], recordedAt: null, ageSec: null, stale: null, staleAfterMin: null, timezone: null });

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
    cellMinV: reading.cellMinV, cellMaxV: reading.cellMaxV, cellDeltaMv: reading.cellDeltaMv, tempC, tempMinC: reading.tempMinC, tempMaxC: reading.tempMaxC,
    warnings: reading.warnings, recordedAt: new Date(reading.recordedMs).toISOString(), ageSec, stale: ageSec > staleMin * 60 };
}

// Fresh and usable as the battery source (linked, not stale, has a SOC).
export const hubUsable = (h) => Boolean(h && h.linked && h.stale === false && isNum(h.soc));
