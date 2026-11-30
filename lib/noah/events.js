// Plant events (alarms / warnings / faults) from MySolArk. The REQUEST is VERIFIED from a real web-app call (2026-11-30):
//   GET /api/v1/plant/{id}/events?lan=en&id={id}&page=1&limit=50&sdate=YYYY-MM-DD&edate=YYYY-MM-DD&order=2&type=3&sn=&eventCode=
// The RESPONSE shape is UNVERIFIED (tolerant parsing, see listFrom/normalizeFaultItem in extra.js). type 1/2/3 are all
// queried and merged; their meaning is unknown, so each item keeps the `eventType` it came from.
import { normalizeFaultItem, listFrom, toMs } from "./extra.js";

export const EVENT_LIMIT = 50;
export const EVENT_MAX_PAGES = 10;
export const EVENT_TYPES = [1, 2, 3];

export const ymdOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function eventsQuery(plantId, { type, page = 1, sn = "", from, to }) {
  return { lan: "en", id: plantId, page, limit: EVENT_LIMIT, sdate: from, edate: to, order: 2, type, sn: sn || "", eventCode: "" };
}

// Default range: the last 7 days ending today (UTC date, inclusive).
export function eventRange({ from, to } = {}, now = Date.now()) {
  const edate = to || ymdOf(now);
  const sdate = from || ymdOf(toMs(edate) - 6 * 86400000 || now - 6 * 86400000);
  return { from: sdate, to: edate };
}

// get(path, query) is the client getter. Never throws: failures are reported per type.
export async function fetchEvents(get, plantId, { sn = "", from, to, types = EVENT_TYPES, pathFn = (id) => `/api/v1/plant/${id}/events` } = {}, now = Date.now()) {
  const range = eventRange({ from, to }, now);
  const path = pathFn(plantId);
  const errors = [];
  let answered = 0;
  const perType = await Promise.all(types.map(async (type) => {
    const items = [];
    for (let page = 1; page <= EVENT_MAX_PAGES; page++) {
      let data;
      try { data = await get(path, eventsQuery(plantId, { type, page, sn, ...range })); }
      catch (e) { errors.push({ type, page, error: String(e.message || e) }); break; }
      if (page === 1) answered++;
      const list = listFrom(data);
      for (const x of list) items.push({ raw: x, type });
      if (list.length < EVENT_LIMIT) break;
    }
    return items;
  }));
  return { items: perType.flat(), range, path, answered, errors };
}

// Merge types, dedupe by id (first seen wins, `eventTypes` lists every type it appeared under), newest first.
// Open = no end time and no closed-looking status (normalizeFaultItem decides).
export function buildEvents(items) {
  const byId = new Map();
  for (const { raw, type } of items) {
    const f = normalizeFaultItem(raw, "active");
    const key = f.id || JSON.stringify(raw);
    const hit = byId.get(key);
    if (hit) { if (!hit.eventTypes.includes(type)) hit.eventTypes.push(type); continue; }
    byId.set(key, { ...f, eventType: type, eventTypes: [type] });
  }
  const all = [...byId.values()].sort((a, b) => toMs(b.startedAt) - toMs(a.startedAt));
  return { active: all.filter((f) => f.status === "active"), history: all.filter((f) => f.status !== "active") };
}
