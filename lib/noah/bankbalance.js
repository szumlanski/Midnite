// SOC-based bank balance (pure: no fetch, no Supabase). See docs/hub-integration.md.
//
// Why: the Comm Hub pack CURRENT undercounts at low current (VERIFIED 2026-12-20), but its remaining_ah (BMS coulomb counting) and SOC are
// trustworthy. So the bank's real net power over a window is the slope of remaining Ah times the pack voltage, and anything the Sol-Ark
// inverters do not explain is "unaccounted" (a charger or a load wired straight to the batteries, or a bad reading).
//
// Signs: bankNetW and inverterNetW are + = CHARGING the bank. unaccountedW = bankNetW - inverterNetW:
//   + the bank gained more (or lost less) than the inverters explain, so something else is charging it;
//   - the bank lost more (or gained less) than the inverters explain, so something else is draining it.
// Sol-Ark's own battery series is + = DISCHARGING, so inverterNetW = -mean(battery).
//
// remaining_ah is quantized in steps of about 24 Ah (about 1.3 kWh at 53 V). A short window is therefore only a coarse estimate: the slope is a
// least squares fit over every reading in the window (not endpoints), and confidence is "ok" only when the fitted change is at least 48 Ah
// (two steps) or the window is 12 h.
import { parseSiteLocalTz } from "./sitetime.js";
import { localParts } from "./hubmath.js";

export const WINDOWS_MIN = [30, 60, 180, 720];
export const DEFAULT_WINDOW_MIN = 180;
export const STEP_AH = 24;
export const MIN_DAH_OK = 2 * STEP_AH;
export const CONF_LOW = "low: window too short for the 24 Ah resolution";
export const BALANCED_W = 300;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, d = 0) => { if (!isNum(v)) return null; const k = 10 ** d; return Math.round(v * k) / k; };
const pad2 = (n) => String(n).padStart(2, "0");

export const validWindow = (m) => { const n = Number(m); return WINDOWS_MIN.includes(n) ? n : DEFAULT_WINDOW_MIN; };

// Ordinary least squares over [{x, y}] -> {slope, se, n}. se = standard error of the slope (null for n < 3 or no spread in x).
export function regress(points) {
  const p = (points || []).filter((q) => isNum(q.x) && isNum(q.y));
  const n = p.length;
  if (n < 2) return { slope: null, se: null, n };
  const mx = p.reduce((s, q) => s + q.x, 0) / n, my = p.reduce((s, q) => s + q.y, 0) / n;
  let sxx = 0, sxy = 0;
  for (const q of p) { sxx += (q.x - mx) ** 2; sxy += (q.x - mx) * (q.y - my); }
  if (sxx === 0) return { slope: null, se: null, n };
  const slope = sxy / sxx;
  let se = null;
  if (n >= 3) {
    let sse = 0;
    for (const q of p) sse += (q.y - (my + slope * (q.x - mx))) ** 2;
    se = Math.sqrt(sse / (n - 2) / sxx);
  }
  return { slope, se, n };
}

// Sol-Ark plant Day series rows [{t:"HH:mm", battery}] of ONE site-local date -> [{ms, batteryW}] (battery + = discharging). Site clock = IANA tz.
export function planPoints(series, date, tz) {
  const out = [];
  for (const r of series || []) {
    if (!r || !isNum(r.battery) || !/^\d{1,2}:\d{2}$/.test(String(r.t))) continue;
    const [h, m] = String(r.t).split(":").map(Number);
    const ms = parseSiteLocalTz(`${date} ${pad2(h)}:${pad2(m)}:00`, tz);
    if (ms) out.push({ ms, batteryW: r.battery });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

// readings = normalizeReading() results (needs recordedMs, remainingAh, volts), plan = planPoints() results (any dates), window = [fromMs, toMs].
export function bankBalance({ readings, plan, fromMs, toMs, windowMin }) {
  const hours = (toMs - fromMs) / 3600000;
  const base = { windowMin, fromMs, toMs, bankNetW: null, bankSeW: null, inverterNetW: null, unaccountedW: null, dAh: null, bankKwh: null, inverterKwh: null, unaccountedKwh: null, meanV: null, readings: 0, planPoints: 0, verdict: null };
  const inWin = (readings || []).filter((r) => r && r.recordedMs >= fromMs && r.recordedMs <= toMs && isNum(r.remainingAh));
  const pl = (plan || []).filter((q) => q.ms >= fromMs && q.ms <= toMs && isNum(q.batteryW));
  const invMean = pl.length ? pl.reduce((s, q) => s + q.batteryW, 0) / pl.length : null;
  const inverterNetW = invMean == null ? null : -invMean;
  const spanH = inWin.length ? (inWin[inWin.length - 1].recordedMs - inWin[0].recordedMs) / 3600000 : 0;
  if (inWin.length < 3 || spanH < hours * 0.5) {
    return { ...base, inverterNetW: round(inverterNetW), inverterKwh: inverterNetW == null ? null : round(inverterNetW * hours / 1000, 2), readings: inWin.length, planPoints: pl.length, confidence: "none: not enough Comm Hub readings in this window" };
  }
  const x0 = inWin[0].recordedMs;
  const reg = regress(inWin.map((r) => ({ x: (r.recordedMs - x0) / 3600000, y: r.remainingAh }))); // Ah per hour
  const vs = inWin.map((r) => r.volts).filter(isNum);
  const meanV = vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : 51.2;
  const bankNetW = reg.slope * meanV;
  const bankSeW = reg.se == null ? null : reg.se * meanV;
  const dAh = reg.slope * hours;
  const unaccountedW = inverterNetW == null ? null : bankNetW - inverterNetW;
  const confidence = Math.abs(dAh) >= MIN_DAH_OK || windowMin >= 720 ? "ok" : CONF_LOW;
  const kwh = (w) => (isNum(w) ? round(w * hours / 1000, 2) : null);
  return {
    ...base, bankNetW: round(bankNetW), bankSeW: round(bankSeW), inverterNetW: round(inverterNetW), unaccountedW: round(unaccountedW), dAh: round(dAh, 1),
    bankKwh: kwh(bankNetW), inverterKwh: kwh(inverterNetW), unaccountedKwh: kwh(unaccountedW), meanV: round(meanV, 2), readings: inWin.length, planPoints: pl.length,
    confidence, verdict: balanceVerdict(unaccountedW, bankSeW),
  };
}

// "drain" | "charge" | "balanced" | null. Balanced inside max(300 W, 2 standard errors).
export function balanceVerdict(unaccountedW, seW = null) {
  if (!isNum(unaccountedW)) return null;
  const tol = Math.max(BALANCED_W, 2 * (isNum(seW) ? seW : 0));
  if (Math.abs(unaccountedW) <= tol) return "balanced";
  return unaccountedW > 0 ? "charge" : "drain";
}

const kw = (w) => `${w < 0 ? "-" : ""}${(Math.abs(w) / 1000).toFixed(1)} kW`;
export const VERDICT_TEXT = { balanced: "Balanced", charge: "Something else is charging the bank", drain: "Something else is draining the bank" };

// "Bank (from SOC) -2.9 kW, inverters -1.9 kW, unaccounted -1.0 kW"
export function balanceLine(b) {
  if (!b || !isNum(b.bankNetW) || !isNum(b.inverterNetW) || !isNum(b.unaccountedW)) return null;
  return `Bank (from SOC) ${kw(b.bankNetW)}, inverters ${kw(b.inverterNetW)}, unaccounted ${kw(b.unaccountedW)}`;
}

// ---- hourly table for one site-local day ----------------------------------------------------------------------------------
// readings: normalizeReading() results for the day; plan: planPoints() for the day. -> {date, rows, totals}
// Per local hour: bankKwh = (last remaining Ah - first remaining Ah in that hour) * mean V (quantized, about 1.3 kWh per step),
// inverterKwh = integral of the 5 minute Sol-Ark battery series (+ charging), unaccountedKwh = bank - inverters,
// hubCurrentKwh = integral of the hub V * A for comparison (it undercounts at low current).
export function hourlyBalance({ readings, plan, date, tz, maxHour = 23, stepMin = 5 }) {
  const rows = [];
  const byHour = (ms) => { const p = localParts(ms, tz); return p.date === date ? p.h : null; };
  const rd = Array.from({ length: 24 }, () => []);
  for (const r of readings || []) { if (!r || !isNum(r.recordedMs)) continue; const h = byHour(r.recordedMs); if (h != null) rd[h].push(r); }
  const pl = Array.from({ length: 24 }, () => []);
  for (const q of plan || []) { const h = byHour(q.ms); if (h != null && isNum(q.batteryW)) pl[h].push(q); }
  const tot = { bankKwh: 0, inverterKwh: 0, unaccountedKwh: 0, hubCurrentKwh: 0 };
  for (let h = 0; h <= maxHour; h++) {
    const list = rd[h].sort((a, b) => a.recordedMs - b.recordedMs);
    const withAh = list.filter((r) => isNum(r.remainingAh));
    let bankKwh = null, dAh = null, hubKwh = null;
    if (withAh.length >= 2) {
      const vs = withAh.map((r) => r.volts).filter(isNum);
      const v = vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : 51.2;
      dAh = withAh[withAh.length - 1].remainingAh - withAh[0].remainingAh;
      bankKwh = dAh * v / 1000;
    }
    if (list.length >= 2) {
      let wh = 0;
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        if (!isNum(r.volts) || !isNum(r.amps)) continue;
        const next = list[i + 1];
        const dt = Math.min(next ? (next.recordedMs - r.recordedMs) / 3600000 : 30 / 3600, 120 / 3600); // cap gaps at 2 min
        wh += r.volts * r.amps * dt;
      }
      hubKwh = wh / 1000;
    }
    const invKwh = pl[h].length ? -pl[h].reduce((s, q) => s + q.batteryW, 0) * stepMin / 60 / 1000 : null;
    const un = bankKwh != null && invKwh != null ? bankKwh - invKwh : null;
    if (bankKwh != null) tot.bankKwh += bankKwh;
    if (invKwh != null) tot.inverterKwh += invKwh;
    if (un != null) tot.unaccountedKwh += un;
    if (hubKwh != null) tot.hubCurrentKwh += hubKwh;
    if (list.length || pl[h].length) rows.push({ hour: h, label: `${pad2(h)}:00`, bankKwh: round(bankKwh, 2), dAh: round(dAh, 1), inverterKwh: round(invKwh, 2), unaccountedKwh: round(un, 2), hubCurrentKwh: round(hubKwh, 2), readings: list.length });
  }
  return { date, rows, totals: Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, round(v, 2)])), note: "Bank kWh comes from remaining Ah, which moves in steps of about 24 Ah (about 1.3 kWh), so single hours are coarse." };
}
