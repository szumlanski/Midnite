// Plain-English Sol-Ark fault library (31 codes from the 15K manual plus field reports). Source: docs/faults/sol-ark-faults.json.
import data from "../../docs/faults/sol-ark-faults.json" with { type: "json" };

const num = (c) => parseInt(String(c).slice(1), 10);
export const FAULT_LIST = [...data].sort((a, b) => num(a.code) - num(b.code));
const BY_CODE = new Map(FAULT_LIST.map((f) => [f.code, f]));

// 41, "41", "F41", "f41", "Fault 41", "Fault F41" -> "F41"; anything without a number -> null.
export function faultCode(code) {
  if (code == null) return null;
  const m = String(code).match(/(\d{1,3})\s*$/) || String(code).match(/(\d{1,3})/);
  return m ? `F${Number(m[1])}` : null;
}

export function faultInfo(code) {
  const c = faultCode(code);
  return (c && BY_CODE.get(c)) || null;
}

export const SEVERITY_WORD = { info: "Notice", warning: "Warning", fault: "Fault" };
export const SEVERITY_BADGE = { info: "nz-badge--off", warning: "nz-badge--warn", fault: "nz-badge--danger" };

const CSV_COLS = [
  ["Code", (f) => f.code], ["Name", (f) => f.manual_name || f.name], ["Plain English", (f) => f.plain_english], ["Severity", (f) => f.severity],
  ["Self resets", (f) => f.self_resets], ["First checks", (f) => (f.first_checks || []).join(" | ")], ["Manual says", (f) => f.manual_says],
  ["Likely real-world causes", (f) => (f.likely_causes || []).join(" | ")], ["Call installer", (f) => (f.call_installer ? "yes" : "no")],
  ["Sources", (f) => (f.sources || []).map((s) => `${s.title} (${s.url})`).join(" | ")], ["Manual source", (f) => f.manual_source],
];
const cell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// The whole database as CSV text, generated from the JSON (client side download).
export function faultsCsv(list = FAULT_LIST) {
  return [CSV_COLS.map(([h]) => h), ...list.map((f) => CSV_COLS.map(([, g]) => g(f)))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

// Case-insensitive match on code, names and plain-English text. "41" finds F41.
export function searchFaults(q, list = FAULT_LIST) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return list;
  const code = /^f?\d+$/.test(s) ? faultCode(s) : null;
  return list.filter((f) => (code ? f.code === code : [f.code, f.name, f.manual_name, f.plain_english].some((t) => String(t || "").toLowerCase().includes(s))));
}
