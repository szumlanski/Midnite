// Daily digest: PURE compute and render. No I/O. Charts are email-safe HTML tables with fixed-pixel-height <div> bars (no SVG).
import { esc, shell, appUrl } from "./deliver.js";
import { faultInfo, SEVERITY_WORD } from "../faultDb.js";

export const MAX_PLANTS = 12;
const SOLAR = "#F0A81C", LOADC = "#2F6FE4", MUTED = "#55656B", LINE = "#D9DFE2", INK = "#0E1A1D", OK = "#17794F", DANGER = "#C22F3D";
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const pad = (n) => String(n).padStart(2, "0");
const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);

export const ymdAdd = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// Map date -> {pv, load, grid, export, charge, discharge} (kWh) from a normalized month series. Row t may be "YYYY-MM-DD", "MM-DD" or a day number.
export function monthRows(month, ym) {
  const out = new Map();
  for (const r of (month && month.series) || []) {
    const t = String(r.t == null ? "" : r.t).trim();
    let date = null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) date = t;
    else if (/^\d{2}-\d{2}$/.test(t)) date = `${ym.slice(0, 4)}-${t}`;
    else if (/^\d{1,2}$/.test(t) && +t >= 1 && +t <= 31) date = `${ym}-${pad(+t)}`;
    if (date) out.set(date, r);
  }
  return out;
}

// Integrate a 5 minute W series into hourly kWh. rows: [{t:"HH:mm", pv, load, grid, export, battery, soc}]
export function hourlyFromDay(series) {
  const hours = Array.from({ length: 24 }, () => ({ produced: 0, consumed: 0 }));
  for (const r of series || []) {
    const h = parseInt(String(r.t).slice(0, 2), 10);
    if (!(h >= 0 && h < 24)) continue;
    hours[h].produced += Math.max(0, r.pv || 0) * (5 / 60) / 1000;
    hours[h].consumed += Math.max(0, r.load || 0) * (5 / 60) / 1000;
  }
  return hours.map((x) => ({ produced: r1(x.produced) || 0, consumed: r1(x.consumed) || 0 }));
}

const pctDelta = (now, was) => (isNum(now) && isNum(was) && was > 0 ? Math.round(((now - was) / was) * 100) : null);

// day, month, prevMonth: normalized energy results (normalizeEnergy). faults: built events for the day. hub: optional {socMin, socMax}.
export function computePlantDigest({ plantName, dateStr, day, month, prevMonth = null, faults = [], hub = null } = {}) {
  const series = (day && day.series) || [];
  const hourly = hourlyFromDay(series);
  const ym = dateStr.slice(0, 7);
  const rows = monthRows(month, ym);
  if (prevMonth) for (const [k, v] of monthRows(prevMonth, ymAdd(ym, -1))) if (!rows.has(k)) rows.set(k, v);
  const rollup = rows.get(dateStr) || null;
  const integ = (f) => series.reduce((s, r) => s + (isNum(r[f]) ? r[f] : 0), 0) * (5 / 60) / 1000;
  const impInt = series.reduce((s, r) => s + Math.max(0, r.grid || 0), 0) * (5 / 60) / 1000;
  const expInt = series.reduce((s, r) => s + (isNum(r.export) ? r.export : Math.max(0, -(r.grid || 0))), 0) * (5 / 60) / 1000;
  const batNet = series.reduce((s, r) => s + (r.battery || 0), 0) * (5 / 60) / 1000; // + discharge
  const fromRoll = (k) => (rollup && isNum(rollup[k]) ? rollup[k] : null);
  const produced = fromRoll("pv") ?? integ("pv");
  const consumed = fromRoll("load") ?? integ("load");
  const imported = fromRoll("grid") ?? impInt;
  const exported = fromRoll("export") ?? expInt;
  const charged = fromRoll("charge") ?? Math.max(0, -batNet);
  const discharged = fromRoll("discharge") ?? Math.max(0, batNet);
  const socs = series.map((r) => r.soc).filter((v) => isNum(v) && v > 0);
  const socMin = hub && isNum(hub.socMin) ? hub.socMin : socs.length ? Math.min(...socs) : null;
  const socMax = hub && isNum(hub.socMax) ? hub.socMax : socs.length ? Math.max(...socs) : null;
  const prev = rows.get(ymAddDay(dateStr, -1)) || null;
  const trend = Array.from({ length: 7 }, (_, i) => { const d = ymdAdd(dateStr, i - 6); const r = rows.get(d); return { date: d, produced: r && isNum(r.pv) ? r1(r.pv) : d === dateStr ? r1(produced) : null, consumed: r && isNum(r.load) ? r1(r.load) : d === dateStr ? r1(consumed) : null }; });
  const selfSufficiency = consumed > 0 ? Math.max(0, Math.min(100, (1 - imported / consumed) * 100)) : null;
  const faultList = (faults || []).map((f) => { const info = faultInfo(f.code); return { code: f.code || null, name: (info && (info.manual_name || info.name)) || f.name || f.message || "Event", plain: info ? info.plain_english : "Not in the 15K manual.", severity: info ? info.severity : "warning", severityWord: SEVERITY_WORD[info ? info.severity : "warning"], time: f.time || f.startedAt || null, sn: f.sn || null }; });
  const dead = !series.length && !(produced > 0) && !(consumed > 0);
  return {
    plantName: plantName || "Plant", dateStr, dead, source: rollup ? "month rollup" : "5 minute series",
    produced: r1(produced), consumed: r1(consumed), imported: r1(imported), exported: r1(exported), charged: r1(charged), discharged: r1(discharged),
    selfSufficiency: selfSufficiency == null ? null : Math.round(selfSufficiency), socMin, socMax, socSource: hub && (isNum(hub.socMin) || isNum(hub.socMax)) ? "Comm Hub" : "inverter",
    producedDelta: pctDelta(produced, prev && prev.pv), consumedDelta: pctDelta(consumed, prev && prev.load),
    hourly, trend, faults: faultList,
  };
}
const ymAdd = (ym, n) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
const ymAddDay = ymdAdd;

export function sumTotals(plants) {
  const s = (k) => r1(plants.reduce((a, p) => a + (isNum(p[k]) ? p[k] : 0), 0));
  return { produced: s("produced"), consumed: s("consumed"), imported: s("imported"), exported: s("exported"), charged: s("charged"), discharged: s("discharged"), faults: plants.reduce((a, p) => a + p.faults.length, 0) };
}

// ── render ───────────────────────────────────────────────────────────────────
const kwh = (v) => (isNum(v) ? `${v.toFixed(v >= 100 ? 0 : 1)} kWh` : "n/a");
const delta = (d) => (d == null ? "" : ` <span style="color:${d >= 0 ? OK : DANGER};font-size:12px">${d >= 0 ? "+" : "-"}${Math.abs(d)}% vs day before</span>`);

function kpiCell(label, value, extra = "") {
  return `<td width="33%" valign="top" style="padding:10px 8px;border-top:1px solid ${LINE}"><div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${MUTED}">${esc(label)}</div><div style="font-size:18px;font-weight:700;color:${INK}">${esc(value)}</div>${extra}</td>`;
}
function bars(values, color, max, h = 60) {
  const cells = values.map((v) => { const px = isNum(v) && max > 0 ? Math.max(v > 0 ? 1 : 0, Math.round((v / max) * h)) : 0; return `<td valign="bottom" align="center" style="padding:0 1px;height:${h}px"><div style="height:${px}px;background:${color};font-size:0;line-height:0">&nbsp;</div></td>`; });
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;border-bottom:1px solid ${LINE}"><tr>${cells.join("")}</tr></table>`;
}
function hourChart(hourly) {
  const max = Math.max(0.1, ...hourly.map((h) => Math.max(h.produced, h.consumed)));
  const lab = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>${hourly.map((_, i) => `<td align="center" style="font-size:9px;color:${MUTED};padding:2px 0">${i % 3 === 0 ? i : ""}</td>`).join("")}</tr></table>`;
  return `<div style="font-size:12px;color:${MUTED};margin:12px 0 4px">Produced (amber) and consumed (blue) by hour, kWh. Tallest bar ${max.toFixed(1)} kWh.</div>${bars(hourly.map((h) => h.produced), SOLAR, max)}<div style="height:6px;font-size:0">&nbsp;</div>${bars(hourly.map((h) => h.consumed), LOADC, max)}${lab}`;
}
function trendChart(trend) {
  const max = Math.max(0.1, ...trend.map((t) => Math.max(t.produced || 0, t.consumed || 0)));
  const h = 60, px = (v) => (isNum(v) ? Math.max(v > 0 ? 1 : 0, Math.round((v / max) * h)) : 0);
  const cell = (t) => `<td valign="bottom" align="center" style="padding:0 4px"><table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto"><tr><td valign="bottom" width="14" style="height:${h}px"><div style="height:${px(t.produced)}px;background:${SOLAR};font-size:0;line-height:0">&nbsp;</div></td><td width="2"></td><td valign="bottom" width="14"><div style="height:${px(t.consumed)}px;background:${LOADC};font-size:0;line-height:0">&nbsp;</div></td></tr></table></td>`;
  const labels = trend.map((t) => `<td align="center" style="font-size:10px;color:${MUTED};padding-top:3px">${esc(t.date.slice(5))}</td>`).join("");
  return `<div style="font-size:12px;color:${MUTED};margin:14px 0 4px">Last 7 days, kWh per day (amber produced, blue consumed)</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;border-bottom:1px solid ${LINE}"><tr>${trend.map(cell).join("")}</tr></table><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>${labels}</tr></table>`;
}

function plantSection(p) {
  const soc = isNum(p.socMin) && isNum(p.socMax) ? `${Math.round(p.socMin)}% to ${Math.round(p.socMax)}%` : "n/a";
  const faults = p.faults.length
    ? `<div style="margin-top:12px;font-size:13px;font-weight:700;color:${INK}">Faults and warnings (${p.faults.length})</div>` + p.faults.slice(0, 8).map((f) => `<div style="margin:4px 0;font-size:13px;color:${INK}"><span style="font-weight:700;color:${f.severity === "fault" ? DANGER : MUTED}">${esc(f.severityWord)} ${esc(f.code || "")}</span> ${esc(f.name)}. ${esc(f.plain)} <span style="color:${MUTED}">${esc(f.time || "")}</span></div>`).join("") + (p.faults.length > 8 ? `<div style="font-size:12px;color:${MUTED}">and ${p.faults.length - 8} more</div>` : "")
    : `<div style="margin-top:12px;font-size:13px;color:${OK}">No faults or warnings.</div>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr><td colspan="3" style="padding:6px 0 8px;font-size:16px;font-weight:700;color:${INK}">${esc(p.plantName)}</td></tr>
<tr>${kpiCell("Produced", kwh(p.produced), delta(p.producedDelta))}${kpiCell("Consumed", kwh(p.consumed), delta(p.consumedDelta))}${kpiCell("Self sufficiency", isNum(p.selfSufficiency) ? `${p.selfSufficiency}%` : "n/a")}</tr>
<tr>${kpiCell("Imported", kwh(p.imported))}${kpiCell("Exported", kwh(p.exported))}${kpiCell("Battery in / out", `${kwh(p.charged)} / ${kwh(p.discharged)}`)}</tr>
<tr>${kpiCell("Battery charge range", soc, `<div style="font-size:11px;color:${MUTED}">from the ${esc(p.socSource)}</div>`)}<td></td><td></td></tr>
<tr><td colspan="3">${hourChart(p.hourly)}${trendChart(p.trend)}${faults}</td></tr></table>`;
}

export function renderDigestEmail({ dateLabel, plants, totals = sumTotals(plants), note = null } = {}) {
  const many = plants.length > 1;
  const title = `Daily summary for ${dateLabel}`;
  const blocks = [];
  if (note) blocks.push(`<p style="margin:0 0 10px;color:${MUTED}">${esc(note)}</p>`);
  if (many) blocks.push(`<p style="margin:0 0 14px">All plants: <strong>${esc(kwh(totals.produced))}</strong> produced, <strong>${esc(kwh(totals.consumed))}</strong> consumed, ${esc(kwh(totals.imported))} imported, ${esc(kwh(totals.exported))} exported${totals.faults ? `, <strong style="color:${DANGER}">${totals.faults} fault${totals.faults === 1 ? "" : "s"}</strong>` : ""}.</p>`);
  plants.forEach((p) => blocks.push(plantSection(p)));
  const lead = plants[0];
  const subject = many ? `Noah: ${dateLabel}, ${kwh(totals.produced)} produced across ${plants.length} plants` : lead ? `Noah: ${lead.plantName}, ${kwh(lead.produced)} produced on ${dateLabel}` : `Noah: daily summary for ${dateLabel}`;
  const text = [title, "", ...plants.map((p) => `${p.plantName}\n  Produced ${kwh(p.produced)}, consumed ${kwh(p.consumed)}, imported ${kwh(p.imported)}, exported ${kwh(p.exported)}\n  Battery in ${kwh(p.charged)}, out ${kwh(p.discharged)}, charge ${isNum(p.socMin) ? `${Math.round(p.socMin)}% to ${Math.round(p.socMax)}%` : "n/a"} (${p.socSource})\n  Self sufficiency ${isNum(p.selfSufficiency) ? p.selfSufficiency + "%" : "n/a"}\n  Faults: ${p.faults.length ? p.faults.map((f) => `${f.code || ""} ${f.name}`.trim()).join("; ") : "none"}`), appUrl() ? `\nOpen Noah: ${appUrl()}` : ""].join("\n");
  return { subject, html: shell({ title, blocks: blocks.length ? blocks : [`<p style="margin:0">No data yet. Email delivery works.</p>`], wide: true, footer: `You get this summary because the daily digest is on in Noah. Change the time or turn it off in Settings, Notifications.` }), text };
}
