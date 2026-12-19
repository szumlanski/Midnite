// Impure: gather what the rules need for ONE plant from Sol-Ark (reusing the existing normalizers) and build a DeviceSnapshot.
// Only the data in `needs` (a Set, see needsFor in triggers.js) is requested. Every call is optional (settle); the plant counts as
// unreachable only when nothing at all answered.
import { normalizeInverters, normalizeFlow, normalizeBattery, normalizeRealtimeBlock, balanceLoad } from "../solark.js";
import { normalizeInverterCount } from "../solark.js";
import { flattenObject } from "../extra.js";
import { fetchEvents, buildEvents } from "../events.js";
import { resolveSite } from "../siteclock.js";
import { siteDay } from "../sitetime.js";
import { buildSnapshot } from "./snapshot.js";
import { loadHubState } from "../hub.js";

const settle = async (fn) => { try { return await fn(); } catch { return null; } };

// Comm Hub reading for a plant (lib/noah/hub.js loadHubState), or null when none is linked. hubFn is injectable for tests.
export async function hubFor(sb, plantId, now) {
  if (!sb) return null;
  const h = await loadHubState(sb, plantId, now);
  return h && h.linked ? h : null;
}

// Inverter temperature in Fahrenheit from the realtime block: the hottest numeric key mentioning temp (battery excluded). UNVERIFIED key names.
export function inverterTempF(realtime) {
  if (!realtime || typeof realtime !== "object") return null;
  const flat = flattenObject(realtime);
  const vals = Object.entries(flat).filter(([k, v]) => /temp/i.test(k) && !/bat|bms|cell/i.test(k) && Number.isFinite(typeof v === "string" ? parseFloat(v) : v)).map(([, v]) => (typeof v === "string" ? parseFloat(v) : v)).filter((v) => v > 0 && v < 400);
  return vals.length ? Math.max(...vals) : null;
}

export async function collectPlant(c, plant, needs, { sb = null, now = Date.now(), hubFn = null } = {}) {
  const id = String(plant.id);
  const wantBat = needs.has("battery"), wantTemp = needs.has("temp");
  const [flowRaw, invRaw, countRaw] = await Promise.all([
    needs.has("flow") ? settle(() => c.flow(id)) : null,
    settle(() => c.plantInverters(id)),
    needs.has("count") ? settle(() => c.inverterCount(id)) : null,
  ]);
  const invs = invRaw ? normalizeInverters(invRaw) : [];
  const flowN = flowRaw ? normalizeFlow(flowRaw) : null;
  const flow = flowN ? { ...flowN, load: balanceLoad(flowN) } : null;

  const full = await Promise.all(invs.map(async (i) => {
    const [bat, grid, load, rt] = await Promise.all([
      wantBat ? settle(() => c.inverterBattery(i.sn)) : null, wantBat ? settle(() => c.inverterGrid(i.sn)) : null,
      wantBat ? settle(() => c.inverterLoad(i.sn)) : null, wantTemp ? settle(() => c.inverterRealtime(i.sn)) : null,
    ]);
    return { ...i, battery: bat ? normalizeBattery(bat) : null, grid: grid ? normalizeRealtimeBlock(grid) : null, load: load ? normalizeRealtimeBlock(load) : null, tempF: inverterTempF(rt) };
  }));

  let site = null, events = null;
  if (needs.has("site") || needs.has("events")) site = await resolveSite(c, id, { now });
  if (needs.has("events")) {
    const r = await settle(() => fetchEvents(c.get, id, { from: siteDay(now - 86400000, site), to: siteDay(now, site), site }, now));
    if (r && r.answered > 0) { const b = buildEvents(r.items, { alarms: null, now, site }); events = [...b.active, ...b.history]; }
  }
  const hub = needs.has("hub") ? await settle(() => (hubFn ? hubFn(id) : hubFor(sb, id, now))) : null;

  const count = countRaw || null;
  if (!flow && !invs.length && !count && !events) throw Object.assign(new Error(`Sol-Ark did not answer for plant ${id}`), { code: 502 });
  const snap = buildSnapshot({ plant, flow, inverters: full, count, events: events || [], site, hub, now });
  snap.faultsFetched = events != null;
  return snap;
}
