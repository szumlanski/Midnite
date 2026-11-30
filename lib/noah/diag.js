// Diagnostics capture: raw + normalized Sol-Ark responses for one plant, secrets redacted.
import { normalizeFlow, normalizeBattery, normalizeInverters, normalizeRealtimeBlock } from "./solark.js";

const SECRET = /(token|password|secret|authorization|email|phone|address)/i;
export function redact(o) {
  if (Array.isArray(o)) return o.map(redact);
  if (o && typeof o === "object") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SECRET.test(k) ? "[redacted]" : redact(v)]));
  return o;
}
const settle = async (fn) => { try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: String(e.message || e), status: e.status }; } };

export async function captureDiagnostics(c, plantId, todayYmd) {
  const month = todayYmd.slice(0, 7), year = todayYmd.slice(0, 4);
  const out = { plantId, capturedAt: new Date().toISOString(), plant: {}, inverters: [] };
  out.plant.flow = await settle(() => c.flow(plantId));
  out.plant.day = await settle(() => c.energy(plantId, "day", todayYmd));
  out.plant.month = await settle(() => c.energy(plantId, "month", month));
  out.plant.year = await settle(() => c.energy(plantId, "year", year));
  const inv = await settle(() => c.plantInverters(plantId));
  out.plant.inverters = inv;
  const list = inv.ok ? normalizeInverters(inv.data) : [];
  for (const i of list) {
    const e = { sn: i.sn };
    e.realtime = await settle(() => c.inverterRealtime(i.sn));
    e.input = await settle(() => c.inverterInput(i.sn));
    e.grid = await settle(() => c.inverterGrid(i.sn));
    e.load = await settle(() => c.inverterLoad(i.sn));
    e.output = await settle(() => c.inverterOutput(i.sn));
    e.battery = await settle(() => c.inverterBattery(i.sn));
    e.settings = await settle(() => c.inverterSettings(i.sn));
    e.normalized = {
      battery: e.battery.ok ? normalizeBattery(e.battery.data) : null,
      grid: e.grid.ok ? normalizeRealtimeBlock(e.grid.data) : null,
      input: e.input.ok ? normalizeRealtimeBlock(e.input.data) : null,
    };
    out.inverters.push(e);
  }
  out.normalizedFlow = out.plant.flow.ok ? normalizeFlow(out.plant.flow.data) : null;
  return redact(out);
}
