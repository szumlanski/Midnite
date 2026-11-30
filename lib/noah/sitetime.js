// Site clock helpers (pure). Sol-Ark event times ("2026-11-29 15:40:24") carry NO zone; they are the plant's LOCAL clock.
// VERIFIED 2026-11-30 (plant 123673, The Cottages, Naples FL): inverter input pvIV[].time "2026-11-30 08:20:57" (local clock) vs the inverter
// list item updateAt "2026-11-30T13:20:59Z" (UTC) -> offset -300 minutes. The offset is derived per plant from that pair.
// If an IANA zone is ever known (plant detail field, see docs), Intl resolves the offset per timestamp (DST safe). Otherwise a single numeric
// offset is used, which is wrong by one hour for events on the other side of a DST change.

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
export const MAX_OFFSET_MIN = 14 * 60;

// Wall-clock fields of a zone-less local string, read as if they were UTC (ms). 0 when it does not look like a date.
export function localAsUtcMs(str) {
  const m = LOCAL_RE.exec(String(str == null ? "" : str).trim());
  if (!m) return 0;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  return Number.isFinite(t) ? t : 0;
}

// localStr: plant local clock reading, utcIso: the same instant in UTC. -> minutes east of UTC (rounded to 15), or null.
export function deriveUtcOffsetMinutes(localStr, utcIso) {
  const l = localAsUtcMs(localStr);
  const u = Date.parse(String(utcIso == null ? "" : utcIso));
  if (!l || !Number.isFinite(u)) return null;
  const off = Math.round((l - u) / 60000 / 15) * 15;
  if (Math.abs(off) > MAX_OFFSET_MIN) return null;
  return off === 0 ? 0 : off; // no -0
}

// Zone-less local string + numeric offset -> UTC epoch ms (0 when unparseable).
export function parseSiteLocal(str, offsetMin = 0) {
  const l = localAsUtcMs(str);
  return l ? l - offsetMin * 60000 : 0;
}

// Offset (minutes east of UTC) of an IANA zone at an instant, via Intl. null when the zone is unknown.
export function zoneOffsetMinutes(ms, tz) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms));
    const g = (t) => +parts.find((p) => p.type === t).value;
    return Math.round((Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(ms / 1000) * 1000) / 60000);
  } catch { return null; }
}

// Zone-less local string in an IANA zone -> UTC epoch ms (two passes so the DST side of the guess settles).
export function parseSiteLocalTz(str, tz) {
  const l = localAsUtcMs(str);
  if (!l) return 0;
  let off = zoneOffsetMinutes(l, tz);
  if (off == null) return 0;
  let t = l - off * 60000;
  const off2 = zoneOffsetMinutes(t, tz);
  if (off2 != null && off2 !== off) t = l - off2 * 60000;
  return t;
}

// A site descriptor is {offsetMinutes, label, tz?, source}. One parse entry point for both kinds.
export const siteLocalToMs = (str, site) => (site && site.tz ? parseSiteLocalTz(str, site.tz) : parseSiteLocal(str, site ? site.offsetMinutes || 0 : 0));

// "UTC-5", "UTC+5:30", "UTC".
export function offsetLabel(offsetMin) {
  if (!Number.isFinite(offsetMin) || offsetMin === 0) return "UTC";
  const a = Math.abs(offsetMin), h = Math.floor(a / 60), m = a % 60;
  return `UTC${offsetMin < 0 ? "-" : "+"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

// US-style abbreviation when the DST state is KNOWN. -300 standard = EST, -240 daylight = EDT, and so on. Anything else: "UTC-5" style.
const US = { "-300:false": "EST", "-240:true": "EDT", "-360:false": "CST", "-300:true": "CDT", "-420:false": "MST", "-360:true": "MDT", "-480:false": "PST", "-420:true": "PDT" };
export function usZoneLabel(offsetMin, isDst) {
  if (typeof isDst !== "boolean") return offsetLabel(offsetMin);
  return US[`${offsetMin}:${isDst}`] || offsetLabel(offsetMin);
}

// Short zone name for an instant in an IANA zone ("EST", "EDT"); falls back to the numeric label.
export function zoneAbbrev(ms, tz) {
  try {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(ms)).find((x) => x.type === "timeZoneName");
    if (p && p.value && !/^GMT/.test(p.value)) return p.value;
  } catch { /* fall through */ }
  const off = zoneOffsetMinutes(ms, tz);
  return off == null ? "" : offsetLabel(off);
}

// Label for one instant on one site: IANA zone gives EST/EDT per instant, numeric offset gives the fixed label.
export const siteLabelAt = (ms, site) => (site && site.tz ? zoneAbbrev(ms, site.tz) : site ? site.label || offsetLabel(site.offsetMinutes) : "");

const FMT = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
// epochMs (UTC instant) or a zone-less local string -> "Nov 29, 3:40 PM EST". The string is already site local, so only the label is added.
// site = {offsetMinutes, label, tz?}; a bare string label is also accepted as the second argument.
export function formatSiteTime(v, siteOrLabel, { withZone = true } = {}) {
  const site = typeof siteOrLabel === "string" ? { offsetMinutes: 0, label: siteOrLabel } : siteOrLabel || { offsetMinutes: 0, label: "" };
  let shiftMs, labelMs;
  if (typeof v === "string" && !/^\d+$/.test(v)) {
    shiftMs = localAsUtcMs(v);
    if (!shiftMs) return String(v);
    labelMs = siteLocalToMs(v, site);
  } else {
    const ms = Number(v);
    if (!Number.isFinite(ms) || ms <= 0) return "";
    const off = site.tz ? zoneOffsetMinutes(ms, site.tz) : site.offsetMinutes;
    shiftMs = ms + (off || 0) * 60000;
    labelMs = ms;
  }
  const text = new Intl.DateTimeFormat("en-US", { ...FMT, timeZone: "UTC" }).format(new Date(shiftMs));
  const label = withZone ? siteLabelAt(labelMs, site) : "";
  return label ? `${text} ${label}` : text;
}

// Site-local calendar day (YYYY-MM-DD) of a UTC instant.
export function siteDay(ms, site) {
  const off = site && site.tz ? zoneOffsetMinutes(ms, site.tz) : site ? site.offsetMinutes || 0 : 0;
  return new Date(ms + (off || 0) * 60000).toISOString().slice(0, 10);
}
// UTC instant of 00:00 local on a YYYY-MM-DD site day.
export const siteDayStartMs = (ymd, site) => siteLocalToMs(`${ymd} 00:00:00`, site);

export function ageText(ms, now = Date.now()) {
  const d = now - ms;
  if (!Number.isFinite(d)) return "";
  if (d < 0) return "just now";
  const min = Math.round(d / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = d / 3600000;
  if (h < 48) return `${Math.round(h)} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

// Pick a site descriptor. Order: IANA zone, derived numeric offset, browser fallback (never a US guess).
export function buildSite({ tz = null, derivedMin = null, fallbackMin = null, now = Date.now() } = {}) {
  if (tz && zoneOffsetMinutes(now, tz) != null) return { offsetMinutes: zoneOffsetMinutes(now, tz), label: zoneAbbrev(now, tz), tz, source: "iana" };
  if (Number.isFinite(derivedMin)) return { offsetMinutes: derivedMin, label: offsetLabel(derivedMin), source: "derived" };
  const fb = Number.isFinite(fallbackMin) && Math.abs(fallbackMin) <= MAX_OFFSET_MIN ? fallbackMin : 0;
  return { offsetMinutes: fb, label: offsetLabel(fb), source: "fallback" };
}

// IANA-looking zone out of a plant detail object (first key that looks like a zone).
export function extractTimezone(o) {
  if (!o || typeof o !== "object") return null;
  for (const k of ["timezone", "timeZone", "tz", "zoneId", "timezoneId", "timeZoneId", "zone"]) {
    const v = o[k];
    if (typeof v === "string" && /^[A-Za-z_]+\/[A-Za-z_\/+-]+$/.test(v) && zoneOffsetMinutes(Date.now(), v) != null) return v;
  }
  return null;
}

// Newest zone-less `time` among pvIV rows (the reading's own clock) from a realtime input block.
export function latestPvTime(input) {
  const rows = input && Array.isArray(input.pvIV) ? input.pvIV : [];
  let best = null, bestMs = 0;
  for (const r of rows) { const ms = localAsUtcMs(r && r.time); if (ms > bestMs) { bestMs = ms; best = r.time; } }
  return best;
}

// This browser's offset, minutes EAST of UTC (the fallback sent to the faults action).
export const browserOffsetMin = () => { try { return -new Date().getTimezoneOffset() || 0; } catch { return 0; } };

// Footnote wording for where the site clock came from.
export function siteNote(site) {
  if (!site) return "";
  const lab = site.label || offsetLabel(site.offsetMinutes);
  if (site.source === "iana") return `Times shown in site time (${lab}, from the plant's time zone).`;
  if (site.source === "derived") return `Times shown in site time (${lab}, derived from the inverter clock).`;
  return `Sol-Ark gave no site time zone and the inverter clock could not be read, so times use this browser's zone (${lab}) and may be off.`;
}
