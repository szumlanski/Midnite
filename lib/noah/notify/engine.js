// Rule engine: PURE. No API, no DB, no clock reads (now is passed in).
// evaluateRule(rule, snapshot, now) -> { fire, value, message:{title, line, faults?}|null, reason? }
import { getTrigger, fmtValue, opPhrase, hourLabel } from "./triggers.js";
import { faultInfo, SEVERITY_WORD } from "../faultDb.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
export const NEW_FAULT_MAX_AGE_MS = 24 * 3600 * 1000;

// Metrics for the rule's scope: the whole plant, or one inverter by serial.
function scopeMetrics(rule, snapshot) {
  if (!rule.sn) return snapshot.metrics || {};
  return (snapshot.inverters || {})[rule.sn] || null;
}
function where(rule, snapshot) {
  if (!rule.sn) return snapshot.plantName;
  const inv = (snapshot.inverters || {})[rule.sn];
  return `${snapshot.plantName}, ${(inv && inv.alias) || rule.sn}`;
}

// Faults in the snapshot that were not in the previous stored snapshot. No baseline (first run) = nothing is "new".
export function newFaults(rule, snapshot, now) {
  const seen = snapshot.context && snapshot.context.seenFaultKeys;
  if (!Array.isArray(seen)) return [];
  const known = new Set(seen);
  return (snapshot.faults || []).filter((f) => (!rule.sn || f.sn === rule.sn) && !known.has(f.key) && (!f.at || now - f.at <= NEW_FAULT_MAX_AGE_MS));
}

// Meaning, severity and first checks for one event (lib/noah/faultDb.js; unknown codes keep Sol-Ark's own text).
export function describeFault(f) {
  const info = faultInfo(f.code);
  return {
    key: f.key, code: f.code, sn: f.sn, alias: f.alias || null, time: f.time, known: Boolean(info),
    name: (info && (info.manual_name || info.name)) || f.name || f.message || "Unknown event",
    plain: info ? info.plain_english : "Not in the 15K manual.",
    severity: info ? info.severity : "warning", severityWord: SEVERITY_WORD[info ? info.severity : "warning"] || "Event",
    checks: info ? (info.first_checks || []).slice(0, 3) : [], callInstaller: Boolean(info && info.call_installer),
  };
}

export function evaluateRule(rule, snapshot, now = Date.now()) {
  const t = getTrigger(rule.trigger_type);
  if (!t) return { fire: false, value: null, message: null, reason: "unknown trigger" };
  if (!snapshot) return { fire: false, value: null, message: null, reason: "no snapshot" };
  const place = where(rule, snapshot);

  if (t.op === "event") {
    const fresh = newFaults(rule, snapshot, now);
    if (!fresh.length) return { fire: false, value: 0, message: null };
    const faults = fresh.map(describeFault);
    const worst = faults.find((f) => f.severity === "fault") || faults[0];
    const title = faults.length === 1 ? `${worst.severityWord} ${worst.code || ""}: ${worst.name}`.replace(/\s+/g, " ") : `${faults.length} new faults or warnings`;
    return { fire: true, value: faults.length, message: { title, line: `New on ${place}.`, faults, place } };
  }

  const m = scopeMetrics(rule, snapshot);
  if (!m) return { fire: false, value: null, message: null, reason: "inverter not in snapshot" };
  const value = m[t.metric];
  if (!isNum(value)) return { fire: false, value: null, message: null, reason: "no value" };
  const threshold = t.fixedThreshold != null ? t.fixedThreshold : Number(rule.threshold);

  if (t.timeGate) {
    const gate = rule.time_gate_hour != null ? Number(rule.time_gate_hour) : t.defaultGateHour;
    if (!isNum(snapshot.localHour)) return { fire: false, value, message: null, reason: "plant time unknown" };
    if (snapshot.localHour < gate) return { fire: false, value, message: null, reason: "before time gate" };
  }
  const fire = t.op === "gt" ? value > threshold : value < threshold;
  if (!fire) return { fire: false, value, message: null };
  return { fire: true, value, message: buildMessage(t, rule, snapshot, value, threshold, place) };
}

function buildMessage(t, rule, snapshot, value, threshold, place) {
  const m = snapshot.metrics || {};
  if (t.type === "alarms_active") return { title: `${value} active alarm${value === 1 ? "" : "s"}`, line: `${place} reports ${value} inverter${value === 1 ? "" : "s"} in warning or fault. Open Faults for the details.`, place };
  if (t.type === "device_offline") return { title: `No fresh data for ${fmtValue(value, "min")}`, line: `${place} last reported ${fmtValue(value, "min")} ago (alert after ${fmtValue(threshold, "min")}).`, place };
  if (t.type === "hub_stale") return { title: `Comm Hub silent for ${fmtValue(value, "min")}`, line: `The Comm Hub at ${place} has not reported for ${fmtValue(value, "min")} (alert after ${fmtValue(threshold, "min")}). Battery charge falls back to the inverter estimate.`, place };
  if (t.type === "generator_running_long") return { title: `Generator running ${fmtValue(value, "min")}`, line: `${place} has had generator input for ${fmtValue(value, "min")} (alert after ${fmtValue(threshold, "min")}).`, place };
  const src = (t.metric === "batterySoc" && !rule.sn && m.socSource) ? ` (${m.socSource === "hub" ? "from the Comm Hub" : "inverter estimate, no Comm Hub"})` : "";
  const gate = t.timeGate ? ` Checked after ${hourLabel(rule.time_gate_hour != null ? rule.time_gate_hour : t.defaultGateHour)} plant time.` : "";
  return {
    title: `${t.label} ${fmtValue(threshold, t.unit)}`,
    line: `${place}: now ${fmtValue(value, t.unit)}${src}. Fires when the reading ${opPhrase(t.op)} ${fmtValue(threshold, t.unit)}.${gate}`, place,
  };
}

// Cooldown: true when the rule may send again. Never sent before = ok.
export function cooldownOk(rule, now = Date.now()) {
  if (!rule.last_triggered_at) return true;
  const last = typeof rule.last_triggered_at === "number" ? rule.last_triggered_at : Date.parse(rule.last_triggered_at);
  if (!Number.isFinite(last)) return true;
  const cd = Number(rule.cooldown_min);
  return now - last >= (Number.isFinite(cd) ? cd : 360) * 60000;
}

// Daily cap decision given how many notifications this user already got today.
// -> "send" | "cap_notice" (this is the first over the cap: send the one heads up) | "suppress"
export function capDecision(sentToday, cap) {
  if (sentToday < cap) return "send";
  return sentToday === cap ? "cap_notice" : "suppress";
}

// One-line text for the alert log and push body.
export function messageText(msg) {
  if (!msg) return "";
  if (msg.faults) return msg.faults.map((f) => `${f.severityWord} ${f.code || ""} ${f.name}: ${f.plain}`.replace(/\s+/g, " ")).join(" | ");
  return `${msg.title}. ${msg.line}`;
}
