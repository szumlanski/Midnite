// Plant events (alarms / warnings / faults) from MySolArk. REQUEST and RESPONSE both VERIFIED from a real capture (2026-11-30, plant 123673):
//   GET /api/v1/plant/{id}/events?lan=en&id={id}&page=1&limit=50&sdate=YYYY-MM-DD&edate=YYYY-MM-DD&order=2&type=3&sn=&eventCode=
//   -> {code:0, msg:"Success", data:{nextToken:null, record:[{id:null, sn, time:"2026-11-29 15:40:24", type:3, eventCode:41,
//      eventDescription:"Parallel_System_Stop", alias, plantType:null, custCode:29, src:1, plantName, plantId}]}, success:true}
// Items live in data.record. `id` is always null (identity = sn + time + eventCode). type 3 = faults; types 1 and 2 answered with
// empty records for this plant (meaning unknown, so all three are queried and each item keeps the type it came from).
// There is NO end time on an event, so "active" is derived (see buildEvents). Paging: `nextToken` was null in every captured
// response, so extra pages are requested with page=N until a page comes back short or empty.
import { normalizeFaultItem, listFrom, toMs } from "./extra.js";
import { siteLocalToMs, formatSiteTime, siteDay } from "./sitetime.js";

export const EVENT_LIMIT = 50;
export const EVENT_MAX_PAGES = 10;
export const EVENT_TYPES = [1, 2, 3];

export const ymdOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function eventsQuery(plantId, { type, page = 1, sn = "", from, to }) {
  return { lan: "en", id: plantId, page, limit: EVENT_LIMIT, sdate: from, edate: to, order: 2, type, sn: sn || "", eventCode: "" };
}

// Default range: the last 7 days ending today (the SITE's calendar day when a site is given, else UTC; inclusive). from/to are site-local days.
export function eventRange({ from, to } = {}, now = Date.now(), site = null) {
  const edate = to || (site ? siteDay(now, site) : ymdOf(now));
  const sdate = from || ymdOf(toMs(edate) - 6 * 86400000 || now - 6 * 86400000);
  return { from: sdate, to: edate };
}

// get(path, query) is the client getter. Never throws: failures are reported per type.
export async function fetchEvents(get, plantId, { sn = "", from, to, types = EVENT_TYPES, pathFn = (id) => `/api/v1/plant/${id}/events`, site = null } = {}, now = Date.now()) {
  const range = eventRange({ from, to }, now, site);
  const path = pathFn(plantId);
  const errors = [];
  let answered = 0;
  const perType = await Promise.all(types.map(async (type) => {
    const items = [];
    let firstRow;
    for (let page = 1; page <= EVENT_MAX_PAGES; page++) {
      let data;
      try { data = await get(path, eventsQuery(plantId, { type, page, sn, ...range })); }
      catch (e) { errors.push({ type, page, error: String(e.message || e) }); break; }
      if (page === 1) answered++;
      const list = listFrom(data);
      // A server that ignores `page` would repeat page 1 forever: stop when the first row repeats.
      if (page > 1 && list.length && JSON.stringify(list[0]) === JSON.stringify(firstRow)) break;
      if (page === 1) firstRow = list[0];
      for (const x of list) items.push({ raw: x, type });
      if (list.length < EVENT_LIMIT) break;
    }
    return items;
  }));
  return { items: perType.flat(), range, path, answered, errors };
}

// Event times carry no zone ("2026-11-29 15:40:24"): they are the plant's LOCAL clock (VERIFIED against inverter pvIV times 2026-11-30).
// `site` ({offsetMinutes, label, tz?, source}, lib/noah/sitetime.js) turns them into true UTC instants. Without a site they read as UTC (old behavior).
export const eventMs = (v, site = null) => {
  if (v == null || v === "") return 0;
  if (typeof v === "number" || /^\d+$/.test(String(v))) return toMs(v);
  return siteLocalToMs(String(v).trim(), site || { offsetMinutes: 0 }) || 0;
};
export const ACTIVE_WINDOW_MS = 60 * 60 * 1000;

// Merge types, dedupe by sn + time + code (first seen wins, `eventTypes` lists every type it appeared under), newest first by true UTC instant.
// Each event keeps `time` (original local string, also `startedAt`), `timeLocal` (site-local text with zone label) and `at` (UTC epoch ms).
// ACTIVE RULE (events have no end time): an event is Active only when plant/{id}/inverterCount reports warning + fault > 0 (`alarms`)
// AND it is the latest event of its inverter AND its UTC instant is within 60 minutes of NOW. Everything else is History.
export function buildEvents(items, { alarms = null, now = Date.now(), site = null } = {}) {
  const byId = new Map();
  for (const { raw, type } of items) {
    const f = normalizeFaultItem(raw, "resolved");
    const key = [f.sn, f.startedAt, f.code].join("|");
    const hit = byId.get(key);
    if (hit) { if (!hit.eventTypes.includes(type)) hit.eventTypes.push(type); continue; }
    const at = eventMs(f.startedAt, site);
    byId.set(key, { ...f, time: f.startedAt, at, timeLocal: at ? formatSiteTime(f.startedAt, site || { offsetMinutes: 0, label: "UTC" }) : String(f.startedAt || ""), eventType: type, eventTypes: [type] });
  }
  const all = [...byId.values()].sort((a, b) => b.at - a.at);
  const latest = new Map();
  for (const f of all) if (!latest.has(f.sn || "")) latest.set(f.sn || "", f);
  const isActive = (f) => alarms > 0 && latest.get(f.sn || "") === f && f.at > 0 && Math.abs(now - f.at) <= ACTIVE_WINDOW_MS;
  const active = [], history = [];
  for (const f of all) {
    if (isActive(f)) active.push({ ...f, status: "active" }); else history.push({ ...f, status: "resolved" });
  }
  return { active, history };
}
