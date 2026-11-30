// Display helpers. Every function tolerates null / undefined / NaN and returns NA.
export const NA = "n/a";
export const isNum = (v) => typeof v === "number" && Number.isFinite(v);

export function fmtPower(w, { digits = 2 } = {}) {
  if (!isNum(w)) return NA;
  const a = Math.abs(w);
  if (a >= 1000) return `${(w / 1000).toFixed(digits)} kW`;
  return `${Math.round(w)} W`;
}
export const fmtKwh = (v, d = 1) => (isNum(v) ? `${v.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: v >= 100 ? 0 : d })} kWh` : NA);
export const fmtPct = (v, d = 0) => (isNum(v) ? `${v.toFixed(d)}%` : NA);
export const fmtV = (v) => (isNum(v) ? `${v.toFixed(1)} V` : NA);
export const fmtA = (v) => (isNum(v) ? `${v.toFixed(1)} A` : NA);
export const fmtHz = (v) => (isNum(v) && v > 0 ? `${v.toFixed(2)} Hz` : NA);
export const fmtTemp = (v) => (isNum(v) && v !== 0 ? `${v.toFixed(0)} °C` : NA);

// [value, unit] pairs so the UI can render the unit small and muted (<Num/>). null when unreadable.
export function powerParts(w, digits = 2) {
  if (!isNum(w)) return null;
  return Math.abs(w) >= 1000 ? [(w / 1000).toFixed(digits), "kW"] : [String(Math.round(w)), "W"];
}
export const kwhParts = (v, d = 1) => (isNum(v) ? [v.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: v >= 100 ? 0 : d }), "kWh"] : null);
export const unitParts = (v, unit, d = 1) => (isNum(v) ? [v.toFixed(d), unit] : null);

export const sum = (arr, f) => arr.reduce((s, x) => s + (isNum(f(x)) ? f(x) : 0), 0);
export const avg = (arr, f) => {
  const v = arr.map(f).filter(isNum);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export function fmtAgo(sec) {
  if (!isNum(sec)) return NA;
  if (sec < 5) return "just now";
  if (sec < 90) return `${Math.round(sec)}s ago`;
  if (sec < 5400) return `${Math.round(sec / 60)}m ago`;
  return `${Math.round(sec / 3600)}h ago`;
}

// Date strings (local calendar): day YYYY-MM-DD, month YYYY-MM, year YYYY.
const pad = (n) => String(n).padStart(2, "0");
export function dateFor(kind, d = new Date()) {
  if (kind === "year") return String(d.getFullYear());
  if (kind === "month") return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function shiftDate(kind, str, delta) {
  const [y, m = 1, dd = 1] = String(str).split("-").map(Number);
  const d = new Date(y, m - 1, dd);
  if (kind === "year") d.setFullYear(d.getFullYear() + delta);
  else if (kind === "month") { d.setDate(1); d.setMonth(d.getMonth() + delta); }
  else d.setDate(d.getDate() + delta);
  return dateFor(kind, d);
}
export function labelFor(kind, str) {
  const [y, m = 1, dd = 1] = String(str).split("-").map(Number);
  const d = new Date(y, m - 1, dd);
  if (kind === "year") return String(y);
  if (kind === "month") return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
export const isCurrentOrFuture = (kind, str) => str >= dateFor(kind);

export function downloadJson(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadText(name, text, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// Sol-Ark timestamps arrive as epoch seconds/ms or "YYYY-MM-DD HH:mm:ss". Returns epoch ms, 0 when unknown.
export function toMs(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number" || /^\d+$/.test(String(v))) { const n = Number(v); return n < 1e12 ? n * 1000 : n; }
  const t = Date.parse(String(v).replace(" ", "T"));
  return Number.isFinite(t) ? t : 0;
}
export function fmtDateTime(v) {
  const ms = toMs(v);
  if (!ms) return v == null || v === "" ? NA : String(v);
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
export function fmtDuration(ms) {
  if (!isNum(ms) || ms < 0) return NA;
  const m = Math.round(ms / 60000);
  if (m < 1) return "under 1 min";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 48) return r ? `${h} h ${r} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
}
