// Per-plant site clock (impure): derive the plant's UTC offset from data the plant already returns.
// inverter list item `updateAt` (UTC ISO) vs the same report's realtime input pvIV[].time (plant local clock). Cached 6 h per plant in memory.
import { normalizeInverters } from "./solark.js";
import { buildSite, deriveUtcOffsetMinutes, latestPvTime } from "./sitetime.js";

export const CLOCK_TTL_MS = 6 * 3600 * 1000;
const cache = new Map();
export const clearClockCache = () => cache.clear();

// c = Sol-Ark client. Never throws. fallbackMin = the browser's offset (minutes east of UTC) sent by the UI, used only when nothing derives.
export async function resolveSite(c, plantId, { fallbackMin = null, now = Date.now(), ttl = CLOCK_TTL_MS } = {}) {
  const hit = cache.get(String(plantId));
  if (hit && now - hit.at < ttl) return hit.site;
  let derived = null, tz = null;
  try {
    const invs = normalizeInverters(await c.plantInverters(plantId)).filter((i) => i.updatedAt).slice(0, 3);
    const offs = (await Promise.all(invs.map(async (i) => {
      try { return deriveUtcOffsetMinutes(latestPvTime(await c.inverterInput(i.sn)), i.updatedAt); } catch { return null; }
    }))).filter((x) => x != null);
    if (offs.length) { const n = new Map(); offs.forEach((o) => n.set(o, (n.get(o) || 0) + 1)); derived = [...n.entries()].sort((a, b) => b[1] - a[1])[0][0]; }
  } catch { /* fall through to the fallback */ }
  const site = buildSite({ tz, derivedMin: derived, fallbackMin, now });
  if (site.source !== "fallback") cache.set(String(plantId), { at: now, site });
  return site;
}
