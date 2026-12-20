// Diagnostics capture: raw + normalized Sol-Ark responses for one plant, secrets redacted.
import * as CAND from "./candidates.js";
import { fetchEvents } from "./events.js";
import { extractTimezone } from "./sitetime.js";
import { normalizeFlow, normalizeBattery, normalizeInverters, normalizeRealtimeBlock, balanceLoad } from "./solark.js";
import { inverterConsistency, externalChargeW } from "./hubmath.js";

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
  // New candidates (UNVERIFIED): every path is probed individually so each shows ok/error.
  out.plant.inverterCount = await settle(() => c.inverterCount(plantId));
  out.plant.events = await settle(async () => { const ev = await fetchEvents(c.get, plantId, {}); return { path: ev.path, range: ev.range, answered: ev.answered, errors: ev.errors, count: ev.items.length, sample: ev.items.slice(0, 5) }; });
  // UNVERIFIED: plant detail, captured only to look for a timezone field (admin diagnostics, never the main UI path).
  out.plant.detail = await settle(() => c.get(`/api/v1/plant/${plantId}`, { lan: "en" }));
  out.plant.timezone = out.plant.detail.ok ? extractTimezone(out.plant.detail.data) : null;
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
    e.bmsCandidates = await settle(() => c.probe(CAND.bms(i.sn)));
    e.extraSections = await settle(() => c.probe(["gen", "info"].flatMap((k) => CAND.realtimeSections(i.sn)[k])));
    e.faultsActive = await settle(() => c.probe(CAND.inverterAlarms(i.sn, { state: "active" })));
    e.faultsHistory = await settle(() => c.probe(CAND.inverterAlarms(i.sn, { state: "history" })));
    const es = CAND.inverterEnergySections(i.sn, "day", todayYmd, plantId);
    e.energyDay = {};
    for (const [name, cands] of Object.entries(es)) e.energyDay[name] = await settle(() => c.probe(cands));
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

// ---- livecheck: the plant flow, every inverter's blocks and the hub reading side by side, with the balance residual and gate result ----
const FLOW_FIELDS = ["pvPower", "minPower", "battPower", "loadOrEpsPower", "gridOrMeterPower", "genPower", "soc"];
const FLOW_FLAGS = ["pvTo", "minTo", "microOn", "batTo", "toBat", "gridTo", "toGrid", "toLoad", "genOn", "genTo", "existsMin", "existsGen", "existsMeter", "bmsCommFaultFlag"];

// PURE. flowRaw = raw plant flow, inverters = [{sn, battery, grid, input, load, output}] raw blocks (or null), hub = hubstate object (or null).
export function buildLiveCheck({ plantId = null, flowRaw = null, inverters = [], hub = null, now = Date.now() } = {}) {
  const raw = flowRaw || {};
  const rawFlow = { ...Object.fromEntries(FLOW_FIELDS.map((k) => [k, raw[k] ?? null])), flags: Object.fromEntries(FLOW_FLAGS.map((k) => [k, raw[k] ?? null])) };
  const flow = flowRaw ? normalizeFlow(flowRaw) : null;
  const load = flow ? balanceLoad(flow) : null;
  const inv = (inverters || []).map((i) => ({
    sn: i.sn,
    load: i.load ? normalizeRealtimeBlock(i.load) : null, grid: i.grid ? normalizeRealtimeBlock(i.grid) : null, battery: i.battery ? normalizeBattery(i.battery) : null,
    output: i.output ? normalizeRealtimeBlock(i.output) : null, input: i.input ? normalizeRealtimeBlock(i.input) : null,
  }));
  const hubW = hub && hub.linked && Number.isFinite(hub.powerW) ? hub.powerW : null;
  const gate = flow ? inverterConsistency({ pv: flow.pv, micro: flow.micro, grid: flow.grid, gen: flow.gen, load, batteryW: flow.battery }) : { checked: false, ok: true, residual: null, tol: null, reason: null };
  const ext = flow && hubW != null ? externalChargeW({ hubW, batteryW: flow.battery, ageSec: hub.ageSec, pv: flow.pv, micro: flow.micro, grid: flow.grid, gen: flow.gen, load }) : null;
  const key = { homeW: load, solarW: flow ? flow.pv : null, inverterBatteryW: flow ? flow.battery : null, hubBankW: hubW, residualW: gate.residual };
  return { plantId, at: new Date(now).toISOString(), rawFlow, flow, inverters: inv, hub, balance: { loadW: load, ...gate }, external: ext, key };
}

// Server side: fetch what is needed through the Sol-Ark client `c`, then build. Every call is isolated so one failure shows as null.
export async function captureLiveCheck(c, plantId, hub = null) {
  const flowRes = await settle(() => c.flow(plantId));
  const invs = await settle(async () => normalizeInverters(await c.plantInverters(plantId)));
  const per = [];
  for (const i of (invs.ok ? invs.data : [])) {
    const [battery, grid, input, load, output] = await Promise.all([c.inverterBattery, c.inverterGrid, c.inverterInput, c.inverterLoad, c.inverterOutput].map((fn) => settle(() => fn.call(c, i.sn))));
    per.push({ sn: i.sn, battery: battery.ok ? battery.data : null, grid: grid.ok ? grid.data : null, input: input.ok ? input.data : null, load: load.ok ? load.data : null, output: output.ok ? output.data : null });
  }
  const out = buildLiveCheck({ plantId, flowRaw: flowRes.ok ? flowRes.data : null, inverters: per, hub });
  if (!flowRes.ok) out.flowError = flowRes.error;
  return redact(out);
}
