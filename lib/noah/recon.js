// Raw reconciliation (pure: no fetch, no Supabase). Admin debug view: every raw number from one coherent fetch and every derived balance.
// Nothing here fixes or hides a number. A missing field is null in the data and "missing" on screen.
//
// Sign conventions used on every line below (Noah convention):
//   battery W: + = DISCHARGING (power leaves the bank), - = charging.   grid W: + = import.   load W: + = consumption.
//   hubChargeW (Comm Hub V * A): + = CHARGING (power enters the bank).  So the Noah-sign twin of the hub is  -hubChargeW.
import { normalizeFlow } from "./solark.js";

export const GAP_W = 300;
export const DAY_IDS = [16, 18, 19, 20, 21, 22, 23, 29, 78, 85, 86, 600, 601, 602];
export const DAY_ID_NAMES = { 16: "SOC", 18: "id 18", 19: "id 19", 20: "P-bat", 21: "P-load", 22: "P-EPS", 23: "P-grid", 29: "P-inv", 78: "P-micro", 85: "id 85", 86: "id 86", 600: "P-pv-L1", 601: "P-pv-L2", 602: "P-pv-L3" };

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => { if (v == null || v === "" || typeof v === "boolean") return null; const n = typeof v === "string" ? parseFloat(v) : Number(v); return Number.isFinite(n) ? n : null; };
const round = (v, d = 0) => { if (!isNum(v)) return null; const k = 10 ** d; return Math.round(v * k) / k; };
const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const first = (o, keys) => { if (!isObj(o)) return null; for (const k of keys) { const n = num(o[k]); if (n != null) return n; } return null; };
const sumOf = (xs) => { const v = xs.filter(isNum); return v.length ? round(v.reduce((a, b) => a + b, 0), 1) : null; };

// ---- flatten: {a:{b:[1,2]}} -> [["a.b[0]",1],["a.b[1]",2]]; null stays null so it shows as "missing" ----
export function flatten(value, prefix = "", out = []) {
  if (Array.isArray(value)) {
    if (!value.length) out.push([prefix, "[]"]);
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (isObj(value)) {
    const keys = Object.keys(value);
    if (!keys.length && prefix) out.push([prefix, "{}"]);
    for (const k of keys) flatten(value[k], prefix ? `${prefix}.${k}` : k, out);
  } else out.push([prefix, value === undefined ? null : value]);
  return out;
}

// Rows for the per inverter table: union of field paths in first-seen order, one cell per inverter ("undefined" = the inverter has no such field).
export function fieldRows(maps) {
  const order = [], seen = new Set();
  for (const m of maps) for (const [k] of m) if (!seen.has(k)) { seen.add(k); order.push(k); }
  const lookups = maps.map((m) => new Map(m));
  return order.map((path) => ({ path, cells: lookups.map((l) => (l.has(path) ? l.get(path) : undefined)) }));
}

// ---- time ----
const TIME_KEYS = ["updateAt", "updateTime", "dataTime", "collectTime", "time", "dataRefreshInfo"];
export function ownTime(raw) {
  if (!isObj(raw)) return null;
  for (const k of TIME_KEYS) if (raw[k] != null && raw[k] !== "") return { key: k, value: raw[k] };
  const pv = Array.isArray(raw.pvIV) ? raw.pvIV.find((s) => s && s.time) : null;
  if (pv) return { key: "pvIV[].time", value: pv.time };
  return null;
}
// Parse a Sol-Ark time. ISO with zone or epoch = absolute ms. A naive "YYYY-MM-DD HH:mm:ss" is the plant LOCAL clock: returned with local:true (read as UTC, offset unknown).
export function parseStamp(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return { ms: v < 1e12 ? v * 1000 : v, local: false };
  const s = String(v).trim();
  if (/^\d{10,13}$/.test(s)) { const n = Number(s); return { ms: n < 1e12 ? n * 1000 : n, local: false }; }
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(s);
  const ms = Date.parse(zoned ? s.replace(" ", "T") : `${s.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? { ms, local: !zoned } : null;
}
// Hours between an inverter's UTC updateAt and the plant-local time strings it carries (pvIV time); rounded to 5 min.
export function timeCompare(item, input) {
  const upd = parseStamp(item && item.updateAt);
  const local = ownTime(input);
  const lp = local ? parseStamp(local.value) : null;
  const deltaMin = upd && lp && !upd.local && lp.local ? round((lp.ms - upd.ms) / 60000 / 5) * 5 : null;
  return { updateAt: item && item.updateAt != null ? item.updateAt : null, localTimeKey: local ? local.key : null, localTime: local ? local.value : null, localMinusUtcMin: deltaMin, localMinusUtcHours: deltaMin == null ? null : round(deltaMin / 60, 2) };
}

// ---- pure per inverter extraction from the RAW blocks (as received) ----
const vipSum = (b) => (isObj(b) && Array.isArray(b.vip) ? sumOf(b.vip.map((l) => num(l && (l.power ?? l.pac)))) : null);
export function extractInverter({ item, blocks }) {
  const input = blocks && blocks.input && blocks.input.raw, output = blocks && blocks.output && blocks.output.raw, grid = blocks && blocks.grid && blocks.grid.raw;
  const load = blocks && blocks.load && blocks.load.raw, bat = blocks && blocks.battery && blocks.battery.raw, gen = blocks && blocks.gen && blocks.gen.raw;
  const strings = isObj(input) && Array.isArray(input.pvIV) ? input.pvIV.map((s) => num(s && s.ppv)) : [];
  return {
    pvInputPac: first(input, ["pac"]), pvStringsSum: sumOf(strings),
    pv: first(input, ["pac"]) ?? sumOf(strings),
    outputPac: first(output, ["pac"]), outputPinv: first(output, ["pinv"]),
    loadTotalPower: first(load, ["totalPower", "pac", "power"]), loadLegsSum: vipSum(load),
    loadUpsTotal: first(load, ["upsPowerTotal"]), loadUpsLegsSum: sumOf([first(load, ["upsPowerL1"]), first(load, ["upsPowerL2"]), first(load, ["upsPowerL3"])]),
    gridPac: first(grid, ["pac", "power", "totalPower"]), gridLegsSum: vipSum(grid),
    genPac: first(gen, ["pac", "totalPower", "power"]),
    batteryPower: first(bat, ["power", "batteryPower"]), batteryCurrent: first(bat, ["current"]), batteryVoltage: first(bat, ["voltage", "batteryVolt"]),
    batterySoc: first(bat, ["soc", "capacity"]), batteryBmsSoc: first(bat, ["bmsSoc"]),
    sn: item && item.sn ? String(item.sn) : null, listPac: first(item, ["pac"]), listEtoday: first(item, ["etoday"]),
  };
}

// ---- hub summary from raw rows (newest first or any order) ----
const HUB_PICK = /window|sample|count|min.*cur|max.*cur|cur.*(min|max)|amps_(min|max)/i;
export function hubReconFromRows({ link, site, rows, nowMs = Date.now(), startedAt = null, fetchedAt = null }) {
  if (!link) return { linked: false };
  const list = (rows || []).map((r) => ({ raw: r, ms: Date.parse(r.recorded_at), v: num(r.pack_voltage_v), a: num(r.pack_current_a) })).filter((r) => Number.isFinite(r.ms)).sort((x, y) => y.ms - x.ms);
  const latest = list[0] || null;
  const avg = (sec) => {
    const rs = list.filter((r) => r.ms >= nowMs - sec * 1000 && isNum(r.v) && isNum(r.a));
    if (!rs.length) return { n: 0, seconds: sec, amps: null, volts: null, watts: null, wattsOfMeans: null };
    const m = (f) => rs.reduce((s, r) => s + f(r), 0) / rs.length;
    const amps = m((r) => r.a), volts = m((r) => r.v);
    return { n: rs.length, seconds: sec, amps: round(amps, 2), volts: round(volts, 2), watts: round(m((r) => r.v * r.a)), wattsOfMeans: round(amps * volts) };
  };
  const raw = latest ? latest.raw : null;
  const picked = raw ? Object.fromEntries(Object.entries(raw).filter(([k]) => HUB_PICK.test(k))) : {};
  return {
    linked: true, hubName: link.hub_name || null, siteName: (site && site.name) || null, siteId: link.hub_site_id || null, startedAt, fetchedAt,
    latestRaw: raw, picked, rowsInWindow: list.length,
    latest: latest ? { recordedAt: raw.recorded_at, ageSec: Math.round((nowMs - latest.ms) / 1000), soc: num(raw.soc_pct), volts: latest.v, amps: latest.a, watts: isNum(latest.v) && isNum(latest.a) ? round(latest.v * latest.a) : null, remainingAh: num(raw.remaining_ah) } : null,
    avg60: avg(60), avg5m: avg(300),
  };
}

// ---- reconciliation math ----
// Hub-implied: what the Sol-Ark side says should enter the bank (pv + micro + grid + gen - load) against what the hub sees enter it.
//   unexplainedW > 0: Sol-Ark says more goes into the bank than the hub sees (power leaves the bank by a path Sol-Ark does not show, or load is overstated).
//   unexplainedW < 0: the hub sees more entering (or less leaving) than Sol-Ark explains (an unseen source, or load / battery overstated).
export function hubImplied({ pv, micro = 0, grid = 0, gen = 0, load, hubChargeW, packV = null }) {
  const L = num(load), H = num(hubChargeW);
  if (L == null || H == null) return { impliedChargeW: null, unexplainedW: null, unexplainedA: null };
  const implied = (num(pv) ?? 0) + (num(micro) ?? 0) + (num(grid) ?? 0) + (num(gen) ?? 0) - L;
  const un = implied - H;
  const v = num(packV);
  return { impliedChargeW: round(implied), unexplainedW: round(un), unexplainedA: v && v > 0 ? round(un / v, 1) : null };
}

// One reconciliation line. value = the computed number (W), residual = the gap (W), gap = |residual| > 300 W.
const line = (id, title, formula, value, residual, extra = {}) => {
  const r = isNum(residual) ? round(residual) : null;
  return { id, title, formula, value: isNum(value) ? round(value) : null, residual: r, gap: r != null && Math.abs(r) > GAP_W, ...extra };
};
const sub = (a, b) => (isNum(a) && isNum(b) ? a - b : null);

export function computeRecon({ flow, flowNormalized, invs, hub }) {
  const fn = flowNormalized || {};
  const rawFlow = flow || {};
  const sums = {
    sumPvInput: sumOf(invs.map((i) => i.pv)), sumPvInputPac: sumOf(invs.map((i) => i.pvInputPac)), sumPvStrings: sumOf(invs.map((i) => i.pvStringsSum)),
    sumOutputPac: sumOf(invs.map((i) => i.outputPac)), sumLoadTotalPower: sumOf(invs.map((i) => i.loadTotalPower)), sumLoadLegs: sumOf(invs.map((i) => i.loadLegsSum)),
    sumGridPac: sumOf(invs.map((i) => i.gridPac)), sumGenPac: sumOf(invs.map((i) => i.genPac)),
    sumBatteryPower: sumOf(invs.map((i) => i.batteryPower)), sumBatteryCurrent: sumOf(invs.map((i) => i.batteryCurrent)),
  };
  const micro = isNum(fn.micro) ? fn.micro : 0, microRaw = num(rawFlow.minPower);
  const hubW = hub && hub.linked && hub.latest ? hub.latest.watts : null;
  const hubAvg60 = hub && hub.linked ? hub.avg60.watts : null;
  const sPv = sums.sumPvInput, sGrid = sums.sumGridPac ?? 0, sGen = sums.sumGenPac ?? 0, sLoad = sums.sumLoadTotalPower, sBat = sums.sumBatteryPower;
  const pvSource = "pv = sum of inverter input pac (else sum of string ppv)";
  const lines = [];

  // R1 plant flow: sources (pv + micro + grid + gen + battery discharge) minus load.
  const r1 = isNum(fn.pvDc) && isNum(fn.load) ? fn.pvDc + micro + (fn.grid || 0) + (fn.gen || 0) - fn.load - -(fn.battery || 0) : null;
  lines.push(line("R1", "Plant flow balance", "pvPower + micro + grid + gen - load - (-battery)   [flow, Noah signs, micro floored under 100 W]", r1, r1));
  const r1b = isNum(fn.pvDc) && isNum(fn.load) ? fn.pvDc + (fn.grid || 0) + (fn.gen || 0) - fn.load - -(fn.battery || 0) : null;
  lines.push(line("R1b", "Plant flow balance without micro", "pvPower + grid + gen - load - (-battery)", r1b, r1b, { note: "The 2026-11-30 real capture closed without minPower." }));
  const r1c = isNum(microRaw) && isNum(fn.pvDc) && isNum(fn.load) ? fn.pvDc + microRaw + (fn.grid || 0) + (fn.gen || 0) - fn.load - -(fn.battery || 0) : null;
  lines.push(line("R1c", "Plant flow balance with raw micro", "pvPower + minPower(raw, unfloored) + grid + gen - load - (-battery)", r1c, r1c));

  // R2 per inverter sums, same formula.
  const r2 = isNum(sPv) && isNum(sLoad) ? sPv + micro + sGrid + sGen + (sBat ?? 0) - sLoad : null;
  lines.push(line("R2", "Inverter sums balance", `sumPvInput + micro + sumGridPac + sumGenPac + sumBatteryPower - sumLoadTotalPower   [${pvSource}]`, r2, r2));
  const r2b = isNum(sPv) && isNum(sums.sumLoadLegs) ? sPv + micro + sGrid + sGen + (sBat ?? 0) - sums.sumLoadLegs : null;
  lines.push(line("R2b", "Inverter sums balance, load from legs", "sumPvInput + micro + sumGridPac + sumGenPac + sumBatteryPower - sumLoadLegs (vip power)", r2b, r2b));

  // R3 three battery numbers, all in Noah sign (+ discharging). Hub twin = -hubChargeW.
  const flowBat = isNum(fn.battery) ? fn.battery : null, hubNoah = isNum(hubW) ? -hubW : null;
  const signNote = (a, b) => (isNum(a) && isNum(b) && Math.abs(a) > 100 && Math.abs(a + b) < Math.abs(a - b) * 0.25 ? "signs look OPPOSITE (a + b is near zero)" : null);
  const r3a = sub(flowBat, sBat);
  lines.push(line("R3a", "Battery: Sol-Ark flow vs sum of inverters", "A = flow battery (battPower with batTo/toBat sign), B = sumBatteryPower (battery block power as received).  value = A, residual = A - B", flowBat, r3a, { a: flowBat, b: sBat, note: signNote(flowBat, sBat) }));
  const r3b = sub(flowBat, hubNoah);
  lines.push(line("R3b", "Battery: Sol-Ark flow vs Comm Hub current (partial)", "A = flow battery (+ discharging), B = -hubChargeW (hub V * A latest, sign flipped to Noah).  value = A, residual = A - B ", flowBat, r3b, { a: flowBat, b: hubNoah, note: signNote(flowBat, hubNoah) }));
  const r3c = sub(sBat, hubNoah);
  lines.push(line("R3c", "Battery: sum of inverters vs Comm Hub current (partial)", "A = sumBatteryPower, B = -hubChargeW.  value = A, residual = A - B", sBat, r3c, { a: sBat, b: hubNoah, note: signNote(sBat, hubNoah) }));
  const r3d = sub(flowBat, hubAvg60 != null ? -hubAvg60 : null);
  lines.push(line("R3d", "Battery: Sol-Ark flow vs Comm Hub current (partial, 60 s mean)", "A = flow battery, B = -(mean of V*A over the last 60 s).  value = A, residual = A - B", flowBat, r3d, { a: flowBat, b: hubAvg60 != null ? -hubAvg60 : null }));

  // R4 / R5 hub implied.
  const packV = hub && hub.linked && hub.latest ? hub.latest.volts : null;
  const implied = hubImplied({ pv: sPv, micro, grid: sGrid, gen: sGen, load: sLoad, hubChargeW: hubW, packV });
  lines.push(line("R4", "Hub current (partial) vs what Sol-Ark implies", "implied = sumPvInput + micro + sumGridPac + sumGenPac - sumLoadTotalPower  (into the bank, +);  hubChargeW = pack V * pack A.  value = implied, residual = hubChargeW - implied", implied.impliedChargeW, isNum(implied.unexplainedW) ? -implied.unexplainedW : null, { a: implied.impliedChargeW, b: hubW }));
  lines.push(line("R5", "Unexplained at the bank (hub current is partial)", "(sumPvInput + micro + sumGridPac + sumGenPac - sumLoadTotalPower) - hubChargeW.  + = Sol-Ark says more enters the bank than the hub sees (power leaves some other way, or load is overstated). - = hub sees more than Sol-Ark explains.", implied.unexplainedW, implied.unexplainedW, { amps: implied.unexplainedA, packV }));
  const impliedFlow = hubImplied({ pv: fn.pvDc, micro, grid: fn.grid, gen: fn.gen, load: fn.load, hubChargeW: hubW, packV });
  lines.push(line("R5b", "Unexplained at the bank, plant flow numbers (hub current is partial)", "(pvPower + micro + grid + gen - load) - hubChargeW, all from the plant flow", impliedFlow.unexplainedW, impliedFlow.unexplainedW, { amps: impliedFlow.unexplainedA, packV }));

  // R6 AC output vs load.
  const r6 = sub(sums.sumOutputPac, sLoad);
  lines.push(line("R6", "Inverter AC output vs load", "sumOutputPac - sumLoadTotalPower", sums.sumOutputPac, r6, { a: sums.sumOutputPac, b: sLoad }));
  const r6b = sub(sums.sumOutputPac, sums.sumLoadLegs);
  lines.push(line("R6b", "Inverter AC output vs load legs", "sumOutputPac - sumLoadLegs", sums.sumOutputPac, r6b, { a: sums.sumOutputPac, b: sums.sumLoadLegs }));
  const r6c = sub(fn.load, sLoad);
  lines.push(line("R6c", "Plant flow load vs sum of inverter load", "flow loadOrEpsPower - sumLoadTotalPower", fn.load, r6c, { a: fn.load, b: sLoad }));

  return { sums, lines, hubChargeW: hubW, hubChargeW60s: hubAvg60, hubNoahSign: hubNoah, microFloored: micro, microRaw, implied, impliedFlow };
}

// R7: one row per inverter. residual = pv + grid + gen + battery - load (inverter's own balance, Noah signs).
export function perInverterTable(invs) {
  return invs.map((i) => {
    const sources = [i.pv, i.gridPac, i.genPac, i.batteryPower];
    const residual = isNum(i.pv) && isNum(i.loadTotalPower) ? (i.pv ?? 0) + (i.gridPac ?? 0) + (i.genPac ?? 0) + (i.batteryPower ?? 0) - i.loadTotalPower : null;
    return { sn: i.sn, pv: i.pv, output: i.outputPac, load: i.loadTotalPower, battery: i.batteryPower, grid: i.gridPac, residual: round(residual), gap: residual != null && Math.abs(residual) > GAP_W, missing: sources.every((x) => x == null) };
  });
}

// ---- SOC based bank balance lines (R8, R9) ----------------------------------------------------------------------------------
// bank = the `bankbalance` action result (lib/noah/bankbalance.js). All three powers are + = CHARGING the bank here (the bank balance convention).
//   R8: bank power from the slope of remaining Ah vs the Sol-Ark inverters vs the hub pack current, and which of the two agrees with the SOC.
//   R9: per bank currents (bank B CAN, bank A RS485), packsFound and how often bank A read 0.0 A while bank B had 5 A or more.
export function bankLines(bank) {
  const b = bank && bank.linked !== false ? bank : null;
  const hc = b && b.hubCurrent ? b.hubCurrent : null;
  if (!b) return [];
  const bankW = isNum(b.bankNetW) ? b.bankNetW : null, invW = isNum(b.inverterNetW) ? b.inverterNetW : null, hubW = hc && isNum(hc.meanW) ? hc.meanW : null;
  const tol = Math.max(GAP_W, 2 * (isNum(b.bankSeW) ? b.bankSeW : 0));
  const dInv = bankW != null && invW != null ? Math.abs(bankW - invW) : null, dHub = bankW != null && hubW != null ? Math.abs(bankW - hubW) : null;
  let agrees = null;
  if (dInv != null || dHub != null) {
    const best = Math.min(dInv ?? Infinity, dHub ?? Infinity);
    agrees = best > tol ? "neither" : (dInv ?? Infinity) <= (dHub ?? Infinity) ? "Sol-Ark inverters" : "Comm Hub current";
  }
  const lowConf = typeof b.confidence === "string" && b.confidence !== "ok";
  const r8 = line("R8", `Bank power from SOC over ${b.windowMin} min vs Sol-Ark vs hub current`,
    "bank = slope of remaining Ah * mean pack V (+ charging);  inverters = -mean Sol-Ark Battery;  hub = mean of pack V * pack A.  value = bank, residual = bank - inverters (unaccounted)",
    bankW, sub(bankW, invW), { a: invW, b: hubW, note: [agrees ? `agrees with: ${agrees}` : null, lowConf ? b.confidence : null].filter(Boolean).join("; ") || null, agrees });
  const f1 = (v) => (isNum(v) ? `${v.toFixed(1)} A` : "missing");
  const r9 = { id: "R9", title: "Per bank hub currents", formula: "mean over the window: bank B (CAN, 700 Ah) amps, bank A (RS485, 2300 Ah) amps, packsFound on RS485, share of readings where bank A = 0.0 A while bank B has |A| >= 5",
    value: null, residual: null, gap: false, textOnly: true, note: hc ? `bank B CAN ${f1(hc.meanBankBA)}, bank A RS485 ${f1(hc.meanBankAA)}, packsFound ${hc.packsFound ?? "missing"}, partial ${hc.partialPct == null ? "missing" : `${hc.partialPct} % of readings`}` : "missing", banks: hc };
  return [r8, r9];
}

// ---- assemble ----
// source = {raw, error, startedAt, fetchedAt}. inverters = [{sn, item, blocks:{input,output,grid,load,battery,gen}, day:{error, status, base, latest:{id:{value,time,label,unit}}, fetchedAt, startedAt}}]
export function buildRecon({ plantId = null, now = Date.now(), flow = null, list = null, inverters = [], hub = null } = {}) {
  const flowRaw = flow && flow.raw ? flow.raw : null;
  const flowNorm = flowRaw ? normalizeFlow(flowRaw) : null;
  const ext = inverters.map((i) => extractInverter(i));
  const comp = computeRecon({ flow: flowRaw, flowNormalized: flowNorm, invs: ext, hub });

  const ageOf = (t) => (isNum(t) ? Math.round((now - t) / 1000) : null);
  const sources = [];
  const addSrc = (name, s, rawForTime) => {
    const t = ownTime(rawForTime);
    const p = t ? parseStamp(t.value) : null;
    sources.push({ name, ok: Boolean(s && s.raw != null && !s.error), error: s && s.error ? String(s.error) : null, startedAt: s ? s.startedAt ?? null : null, fetchedAt: s ? s.fetchedAt ?? null : null, fetchAgeSec: ageOf(s && s.fetchedAt),
      ownTimeKey: t ? t.key : null, ownTime: t ? t.value : null, ownTimeAgeSec: p && !p.local ? ageOf(p.ms) : null, ownTimeNote: p && p.local ? "plant local clock, no zone" : null });
  };
  addSrc("Plant flow", flow, flowRaw);
  addSrc("Inverter list", list, list && Array.isArray(list.raw && list.raw.infos) ? list.raw.infos[0] : list && list.raw);
  inverters.forEach((i, n) => {
    const tag = `INV-${n + 1} ${String(i.sn || "").slice(-4)}`;
    for (const k of ["input", "output", "grid", "load", "battery", "gen"]) addSrc(`${tag} ${k}`, i.blocks && i.blocks[k], i.blocks && i.blocks[k] && i.blocks[k].raw);
    sources.push({ name: `${tag} day samples`, ok: Boolean(i.day && !i.day.error), error: i.day && i.day.error ? String(i.day.error) : null, startedAt: i.day ? i.day.startedAt ?? null : null, fetchedAt: i.day ? i.day.fetchedAt ?? null : null, fetchAgeSec: ageOf(i.day && i.day.fetchedAt), ownTimeKey: "latest sample time", ownTime: i.day && i.day.latest ? Object.values(i.day.latest).map((x) => x && x.time).filter(Boolean).sort().pop() || null : null, ownTimeAgeSec: null, ownTimeNote: "plant local clock, no zone" });
  });
  if (hub && hub.linked) sources.push({ name: "Comm Hub latest row", ok: Boolean(hub.latest), error: hub.latest ? null : "no reading in the last 5 minutes", startedAt: hub.startedAt ?? null, fetchedAt: hub.fetchedAt ?? null, fetchAgeSec: ageOf(hub.fetchedAt), ownTimeKey: "recorded_at", ownTime: hub.latest ? hub.latest.recordedAt : null, ownTimeAgeSec: hub.latest ? hub.latest.ageSec : null, ownTimeNote: null });

  const invOut = inverters.map((i, n) => ({
    sn: i.sn, label: `INV-${n + 1}`, item: i.item || null,
    blocks: Object.fromEntries(["input", "output", "grid", "load", "battery", "gen"].map((k) => [k, i.blocks && i.blocks[k] ? { raw: i.blocks[k].raw ?? null, error: i.blocks[k].error || null, fetchedAt: i.blocks[k].fetchedAt ?? null } : { raw: null, error: "not fetched", fetchedAt: null }])),
    day: i.day || null, extracted: ext[n], time: timeCompare(i.item, i.blocks && i.blocks.input && i.blocks.input.raw),
  }));
  return {
    plantId, at: new Date(now).toISOString(), now,
    signs: "Noah convention: battery + = discharging, grid + = import. Comm Hub hubChargeW + = charging (Noah twin = -hubChargeW).",
    sources, flow: { raw: flowRaw, error: flow && flow.error ? String(flow.error) : null, normalized: flowNorm },
    inverterList: list && list.raw ? list.raw : null, inverters: invOut, hub,
    computed: { ...comp.sums, flowPv: flowNorm ? flowNorm.pv : null, flowLoad: flowNorm ? flowNorm.load : null, flowGrid: flowNorm ? flowNorm.grid : null, flowBattery: flowNorm ? flowNorm.battery : null, flowGen: flowNorm ? flowNorm.gen : null,
      microFloored: comp.microFloored, microRaw: comp.microRaw, hubChargeW: comp.hubChargeW, hubChargeW60s: comp.hubChargeW60s, hubNoahSign: comp.hubNoahSign, implied: comp.implied, impliedFlow: comp.impliedFlow },
    reconciliation: comp.lines, perInverter: perInverterTable(ext),
  };
}

// Latest non-null sample per requested id from a normalizeInverterDay() result.
export function latestSamples(series, ids = DAY_IDS) {
  const out = {};
  for (const id of ids) {
    const s = (series || []).find((x) => x.id === id);
    let hit = null;
    if (s) for (let k = s.points.length - 1; k >= 0; k--) if (isNum(s.points[k].v)) { hit = s.points[k]; break; }
    out[id] = hit ? { value: hit.v, time: hit.t, label: s.label || null, unit: s.unit || null } : null;
  }
  return out;
}
