// Per PV string energy: PURE functions (no network, no DB). Used by lib/noah/strings.js, the nightly cron and the Strings view.
// A string = one MPPT of an inverter, keyed by inverter SERIAL + MPPT number (never by INV-N). On the 15K family the string power
// ids are 600/601/602 (mppt n = id 599 + n), see docs/noah-api-notes.md. Series come from lib/noah/invserver.js fetchRange.
import { pickSeries, splitTime } from "./invday.js";

export const STRING_IDS = [600, 601, 602];
export const idOfMppt = (n) => 599 + Number(n);
export const mpptOfId = (id) => Number(id) - 599;
export const MAX_GAP_MIN = 15;   // a gap longer than this between two samples is not bridged
export const ACTIVE_W = 1;       // a sample above this many watts counts as producing
export const strKey = (sn, mppt) => `${sn}:${mppt}`;
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r3 = (x) => Math.round(x * 1000) / 1000;
const toW = (unit) => (/^kw$/i.test(String(unit || "").trim()) ? 1000 : 1);

// "2026-11-29 12:02:41" | "12:02" -> minutes on a wall clock (date from the value, else `fallbackDate`). null when unreadable.
export function wallMinutes(raw, fallbackDate = null) {
  const sp = splitTime(raw);
  const date = sp.date || fallbackDate;
  if (!sp.hm || !date) return null;
  const [y, mo, d] = date.split("-").map(Number), [h, mi] = sp.hm.split(":").map(Number);
  const m = String(raw).match(/:(\d{2}):(\d{2})\b/); // seconds when the stamp has them
  return Date.UTC(y, mo - 1, d, h, mi, m ? Number(m[2]) : 0) / 60000;
}

// Trapezoid over the REAL sample times of one day. Gaps over maxGapMin are not bridged, negatives clamp to 0.
// series = normalized per-inverter series [{id, label, unit, points:[{t, v}]}]. date = the site-local day (points of another day are dropped).
// -> [{mppt, kwh, samples, active}] for the mppts whose series is present (samples = readings above ACTIVE_W).
export function computeStringDay(series, date, { maxGapMin = MAX_GAP_MIN, ids = STRING_IDS } = {}) {
  const out = [];
  for (const id of ids) {
    const s = pickSeries(series, id);
    if (!s) continue;
    const k = toW(s.unit);
    const pts = [];
    for (const p of s.points || []) {
      if (!Number.isFinite(p.v)) continue;
      const sp = splitTime(p.t);
      if (sp.date && date && sp.date !== date) continue;
      const m = wallMinutes(p.t, date);
      if (m != null) pts.push({ m, w: Math.max(0, p.v * k) });
    }
    pts.sort((a, b) => a.m - b.m);
    let wh = 0, samples = 0;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].w > ACTIVE_W) samples++;
      if (i > 0) { const dt = pts[i].m - pts[i - 1].m; if (dt > 0 && dt <= maxGapMin) wh += ((pts[i - 1].w + pts[i].w) / 2) * (dt / 60); }
    }
    out.push({ mppt: mpptOfId(id), kwh: r3(wh / 1000), samples, active: samples > 0 });
  }
  return out;
}

// Rows to store for one inverter-day: strings that produced, plus strings that ever did (so a dead string shows 0 kWh).
// everActive = Set of strKey(sn, mppt). -> [{sn, mppt, day, kwh, samples}]
export function rowsToStore(sn, day, computed, { everActive = new Set() } = {}) {
  return (computed || []).filter((c) => c.active || everActive.has(strKey(sn, c.mppt))).map((c) => ({ sn, mppt: c.mppt, day, kwh: c.kwh, samples: c.samples }));
}

// rows = noah_string_daily rows {sn, mppt, day, kwh}. sizes = {"sn:mppt": kW DC}.
// -> {strings:[{sn, mppt, kwh, days, kw_dc, kwh_per_kw, share}], byDay:[{day, total, "sn:mppt": kwh}], byMonth:[{month, total, ...}], total}
// share = fraction of that inverter's string total. No underperformer flags by design.
export function summarizeStrings(rows, { sizes = {} } = {}) {
  const per = new Map(), invTot = new Map(), dayMap = new Map(), monMap = new Map();
  for (const r of rows || []) {
    const day = String(r.day).slice(0, 10), mon = day.slice(0, 7), k = strKey(r.sn, r.mppt), kwh = num(r.kwh);
    const s = per.get(k) || { sn: r.sn, mppt: Number(r.mppt), kwh: 0, days: 0 };
    s.kwh += kwh; s.days++;
    per.set(k, s);
    invTot.set(r.sn, (invTot.get(r.sn) || 0) + kwh);
    for (const [map, key, field] of [[dayMap, day, "day"], [monMap, mon, "month"]]) {
      const b = map.get(key) || { [field]: key, total: 0 };
      b[k] = r3((b[k] || 0) + kwh);
      b.total = r3(b.total + kwh);
      map.set(key, b);
    }
  }
  const strings = [...per.values()].map((s) => {
    const kw = num(sizes[strKey(s.sn, s.mppt)]) || null, it = invTot.get(s.sn) || 0;
    return { ...s, kwh: r3(s.kwh), kw_dc: kw, kwh_per_kw: kw ? Math.round((s.kwh / kw) * 100) / 100 : null, share: it > 0 ? s.kwh / it : null };
  }).sort((a, b) => (a.sn === b.sn ? a.mppt - b.mppt : a.sn < b.sn ? -1 : 1));
  return {
    strings,
    byDay: [...dayMap.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
    byMonth: [...monMap.values()].sort((a, b) => (a.month < b.month ? -1 : 1)),
    total: r3(strings.reduce((a, s) => a + s.kwh, 0)),
  };
}

// {label, kw_dc} -> {label|null, kw_dc|null} or {error}. Empty label and empty size = delete the row (caller checks both null).
export function validateLabel({ label, kw_dc } = {}) {
  const l = label == null ? "" : String(label).trim();
  if (l.length > 40) return { error: "Name can be at most 40 characters." };
  let kw = null;
  if (kw_dc !== null && kw_dc !== undefined && String(kw_dc).trim() !== "") {
    kw = Number(kw_dc);
    if (!Number.isFinite(kw) || kw <= 0 || kw > 100) return { error: "Size must be more than 0 and at most 100 kW DC." };
    kw = r3(kw);
  }
  return { label: l || null, kw_dc: kw };
}

// Inclusive YYYY-MM-DD list (noon UTC math).
export function dateRange(from, to, max = 400) {
  const out = []; let d = new Date(`${from}T12:00:00Z`); const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < max) { out.push(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 86400000); }
  return out;
}

// The plant's local calendar from a UTC instant and its offset (minutes east of UTC).
// -> {date, hour, yesterday}. The nightly job is due while hour is startHour..endHour.
export function localDay(nowMs, offsetMin = 0) {
  const d = new Date(nowMs + offsetMin * 60000);
  const date = d.toISOString().slice(0, 10);
  const yesterday = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
  return { date, hour: d.getUTCHours(), yesterday };
}
export function nightlyDue(nowMs, offsetMin = 0, { startHour = 1, endHour = 5 } = {}) {
  const l = localDay(nowMs, offsetMin);
  return { due: l.hour >= startHour && l.hour <= endHour, hour: l.hour, yesterday: l.yesterday };
}

// Month "YYYY-MM" or year "YYYY" -> {from, to} (to is the last day of the period).
export function periodRange(kind, value) {
  const v = String(value || "");
  if (kind === "year" && /^\d{4}$/.test(v)) return { from: `${v}-01-01`, to: `${v}-12-31` };
  if (kind === "month" && /^\d{4}-\d{2}$/.test(v)) { const [y, m] = v.split("-").map(Number); return { from: `${v}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }; }
  return null;
}

// Jobs not started before the deadline are returned as skipped (in job order) so the caller can report them.
export async function runPool(jobs, { concurrency = 4, deadline = Infinity, now = Date.now } = {}) {
  const results = [], skipped = [];
  let i = 0;
  async function worker() {
    while (i < jobs.length) {
      const j = jobs[i++];
      if (now() > deadline) { skipped.push(j); continue; }
      try { results.push({ job: j, ok: true, value: await j.run() }); } catch (e) { results.push({ job: j, ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return { results, skipped };
}
