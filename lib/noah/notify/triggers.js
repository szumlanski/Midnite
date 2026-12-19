// Noah notification trigger taxonomy: the SINGLE SOURCE OF TRUTH.
// Isomorphic (no node or browser only imports). It drives the add-rule form, server validation (validateRule) and the
// rows stored in noah_alert_rules (trigger_type is free text in the DB, so this list is the only gatekeeper).
//
// op: "gt" fire when metric > threshold, "lt" fire when metric < threshold, "event" fire per new event (no threshold).
// scope: "plant" (whole plant only), "both" (whole plant or one inverter by serial).
// metric: key in snapshot.metrics (plant) or snapshot.inverters[sn] (inverter), see snapshot.js.
// needs: which data the heartbeat must fetch for this trigger (so it only fetches what rules need).
//   flow = plant flow, inv = plant inverter list (updateAt, status, etoday), battery = per inverter battery block,
//   temp = per inverter realtime (temperature), count = inverterCount, events = fault events, site = plant clock,
//   plant = plants list (etoday), hub = Comm Hub reading (when linked).
export const TRIGGERS = [
  { type: "battery_soc_below", label: "Battery charge below", group: "Battery", metric: "batterySoc", op: "lt", unit: "%", defaultThreshold: 20, min: 0, max: 100, step: 1, scope: "both", needs: ["battery", "hub", "flow"],
    help: "Uses the Comm Hub charge when one is linked, otherwise the inverter's estimate." },
  { type: "battery_soc_above", label: "Battery charge above", group: "Battery", metric: "batterySoc", op: "gt", unit: "%", defaultThreshold: 98, min: 0, max: 100, step: 1, scope: "both", needs: ["battery", "hub", "flow"],
    help: "Uses the Comm Hub charge when one is linked, otherwise the inverter's estimate." },
  { type: "battery_voltage_below", label: "Battery voltage below", group: "Battery", metric: "batteryVoltage", op: "lt", unit: "V", defaultThreshold: 48, min: 0, max: 120, step: 0.1, scope: "both", needs: ["battery"] },
  { type: "inverter_temp_above", label: "Inverter temperature above", group: "Temperature", metric: "inverterTempF", op: "gt", unit: "\u00B0F", defaultThreshold: 140, min: 0, max: 300, step: 1, scope: "both", needs: ["temp"],
    help: "Sol-Ark reports temperatures in Fahrenheit." },
  { type: "load_above", label: "House load above", group: "Power", metric: "loadW", op: "gt", unit: "W", defaultThreshold: 10000, min: 0, max: 100000, step: 100, scope: "both", needs: ["flow", "battery"] },
  { type: "grid_import_above", label: "Grid import above", group: "Power", metric: "gridImportW", op: "gt", unit: "W", defaultThreshold: 5000, min: 0, max: 100000, step: 100, scope: "both", needs: ["flow", "battery"] },
  { type: "grid_export_above", label: "Grid export above", group: "Power", metric: "gridExportW", op: "gt", unit: "W", defaultThreshold: 5000, min: 0, max: 100000, step: 100, scope: "both", needs: ["flow", "battery"] },
  { type: "pv_today_below", label: "Solar produced today below", group: "Production", metric: "pvTodayKwh", op: "lt", unit: "kWh", defaultThreshold: 10, min: 0, max: 1000, step: 0.5, scope: "plant", needs: ["plant", "site"],
    timeGate: true, defaultGateHour: 18, help: "Checked only after the hour you choose, in the plant's local time. Includes the micro inverter." },
  { type: "device_offline", label: "No fresh data for", group: "Status", metric: "dataAgeMin", op: "gt", unit: "min", defaultThreshold: 30, min: 5, max: 1440, step: 5, scope: "both", needs: ["inv"], defaultCooldown: 720 },
  { type: "new_fault", label: "New fault or warning", group: "Faults", metric: null, op: "event", unit: "", noThreshold: true, scope: "both", needs: ["events", "site"], defaultCooldown: 0,
    help: "Sends the plain English meaning, severity and first checks for each new Sol-Ark event." },
  { type: "alarms_active", label: "Active alarms above zero", group: "Faults", metric: "alarmCount", op: "gt", unit: "", noThreshold: true, fixedThreshold: 0, scope: "plant", needs: ["count"], defaultCooldown: 360 },
  { type: "generator_running_long", label: "Generator running longer than", group: "Generator", metric: "genRunMin", op: "gt", unit: "min", defaultThreshold: 120, min: 10, max: 1440, step: 10, scope: "plant", needs: ["flow", "gen"] },
  { type: "hub_stale", label: "Comm Hub not reporting for", group: "Comm Hub", metric: "hubStaleMin", op: "gt", unit: "min", defaultThreshold: 15, min: 5, max: 1440, step: 5, scope: "plant", needs: ["hub"], defaultCooldown: 720,
    help: "Only fires for plants that have a Comm Hub linked." },
];

export const TRIGGER_TYPES = TRIGGERS.map((t) => t.type);
export const TRIGGER_BY_TYPE = Object.fromEntries(TRIGGERS.map((t) => [t.type, t]));
export const getTrigger = (type) => TRIGGER_BY_TYPE[type] || null;
export const DEFAULT_COOLDOWN_MIN = 360;
export const MAX_COOLDOWN_MIN = 10080;
export const defaultCooldownFor = (type) => { const t = getTrigger(type); return t && t.defaultCooldown != null ? t.defaultCooldown : DEFAULT_COOLDOWN_MIN; };

export function triggerGroups() {
  const order = [], map = {};
  for (const t of TRIGGERS) { if (!map[t.group]) { map[t.group] = []; order.push(t.group); } map[t.group].push(t); }
  return order.map((g) => ({ group: g, triggers: map[g] }));
}

// Union of the data the given rules need.
export function needsFor(rules) {
  const s = new Set();
  for (const r of rules || []) { const t = getTrigger(r.trigger_type); if (t) t.needs.forEach((n) => s.add(n)); }
  return s;
}

const PHRASE = { gt: "rises above", lt: "drops below" };
export function fmtValue(v, unit) {
  if (v == null || Number.isNaN(v)) return "n/a";
  if (unit === "W") return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)} kW` : `${Math.round(v)} W`;
  if (unit === "kWh") return `${(+v).toFixed(1)} kWh`;
  if (unit === "%") return `${(+v).toFixed(0)}%`;
  if (unit === "V") return `${(+v).toFixed(1)} V`;
  if (unit === "\u00B0F") return `${(+v).toFixed(0)} \u00B0F`;
  if (unit === "min") return v >= 120 ? `${(v / 60).toFixed(1)} h` : `${Math.round(v)} min`;
  return `${v}${unit ? " " + unit : ""}`;
}

// One line summary of a rule for the list ("Battery charge below 20%").
export function summarizeRule(rule) {
  const t = getTrigger(rule.trigger_type);
  if (!t) return String(rule.trigger_type);
  if (t.noThreshold) return t.label;
  const gate = t.timeGate && rule.time_gate_hour != null ? `, after ${hourLabel(rule.time_gate_hour)}` : "";
  return `${t.label} ${fmtValue(Number(rule.threshold), t.unit)}${gate}`;
}
export const hourLabel = (h) => { const n = Number(h); if (!Number.isFinite(n)) return ""; const x = ((n % 24) + 24) % 24; return `${x % 12 === 0 ? 12 : x % 12} ${x < 12 ? "AM" : "PM"}`; };
export const opPhrase = (op) => PHRASE[op] || "crosses";

// Validate and normalize a rule from the UI. Returns {ok:true, rule} (DB columns, no ids) or {ok:false, error}.
export function validateRule(input) {
  const i = input || {};
  const t = getTrigger(i.trigger_type);
  if (!t) return { ok: false, error: "Unknown alert type" };
  const plant_id = String(i.plant_id || "").trim();
  if (!plant_id || plant_id.length > 64) return { ok: false, error: "Choose a plant" };
  const sn = i.sn ? String(i.sn).trim() : null;
  if (sn && t.scope === "plant") return { ok: false, error: `"${t.label}" applies to the whole plant` };
  if (sn && sn.length > 64) return { ok: false, error: "Bad inverter serial" };
  let threshold = 0;
  if (t.noThreshold) threshold = t.fixedThreshold != null ? t.fixedThreshold : 0;
  else {
    threshold = Number(i.threshold);
    if (i.threshold === "" || i.threshold == null || !Number.isFinite(threshold)) return { ok: false, error: "Enter a number for the threshold" };
    if (threshold < t.min || threshold > t.max) return { ok: false, error: `${t.label} must be between ${t.min} and ${t.max}${t.unit ? " " + t.unit : ""}` };
  }
  const cooldown = i.cooldown_min == null || i.cooldown_min === "" ? defaultCooldownFor(t.type) : Number(i.cooldown_min);
  if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > MAX_COOLDOWN_MIN) return { ok: false, error: `Cooldown must be 0 to ${MAX_COOLDOWN_MIN} minutes` };
  let gate = null;
  if (t.timeGate) {
    gate = i.time_gate_hour == null || i.time_gate_hour === "" ? t.defaultGateHour : Number(i.time_gate_hour);
    if (!Number.isInteger(gate) || gate < 0 || gate > 23) return { ok: false, error: "Check after hour must be 0 to 23" };
  }
  const channel_email = i.channel_email !== false, channel_push = i.channel_push === true;
  if (!channel_email && !channel_push) return { ok: false, error: "Pick at least one way to be notified" };
  const label = i.label ? String(i.label).trim().slice(0, 80) : null;
  return { ok: true, rule: { plant_id, sn: sn || null, trigger_type: t.type, threshold, cooldown_min: cooldown, time_gate_hour: gate, channel_email, channel_push, enabled: i.enabled !== false, label } };
}
