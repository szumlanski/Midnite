import { Icon } from "./Icon";
import { NA, isNum, powerParts, kwhParts, unitParts } from "@/lib/noah/format";

// A number with its unit set small and muted. svg=true renders a <tspan> for use inside <text>.
export function Num({ value, unit, svg = false }) {
  if (value == null || value === "") return <>{NA}</>;
  const u = unit ? (svg ? <tspan className="nz-unit" dx="3">{unit}</tspan> : <span className="nz-unit">{unit}</span>) : null;
  return <>{value}{u}</>;
}
const fromParts = (p, svg) => (p ? <Num value={p[0]} unit={p[1]} svg={svg} /> : <>{NA}</>);
export const Power = ({ w, abs = false, digits = 2, svg = false }) => fromParts(powerParts(abs && isNum(w) ? Math.abs(w) : w, digits), svg);
export const Kwh = ({ v, d = 1 }) => fromParts(kwhParts(v, d));
export const Pct = ({ v, d = 0 }) => fromParts(unitParts(v, "%", d));
export const Volts = ({ v }) => fromParts(unitParts(v, "V"));
export const Amps = ({ v }) => fromParts(unitParts(v, "A"));
export const Hertz = ({ v }) => fromParts(isNum(v) && v > 0 ? unitParts(v, "Hz", 2) : null);
export const Celsius = ({ v }) => fromParts(isNum(v) && v !== 0 ? unitParts(v, "\u00B0C", 0) : null);

// Ring gauge (see .nz-ring in noah.css). value 0..100 or null; the arc turns coral under 20.
export function Ring({ value, label, small = false, ariaLabel }) {
  const has = isNum(value);
  const v = has ? Math.max(0, Math.min(100, value)) : 0;
  const cls = `nz-ring${small ? " nz-ring--sm" : ""}${has && v < 20 ? " is-low" : ""}${has ? "" : " is-empty"}`;
  return (
    <div className={cls} style={{ "--nz-ring-value": v }} role="img" aria-label={ariaLabel || (has ? `${label || "Charge"} ${Math.round(v)} percent` : "No reading")}>
      <svg className="nz-ring__svg" viewBox="0 0 120 120" aria-hidden="true">
        <circle className="nz-ring__track" cx="60" cy="60" r="52" />
        <circle className="nz-ring__arc" cx="60" cy="60" r="52" pathLength="100" />
      </svg>
      <div className="nz-ring__center">
        <span className="nz-ring__value">{has ? <Num value={Math.round(v)} unit="%" /> : NA}</span>
        {!small && label ? <span className="nz-ring__label">{label}</span> : null}
      </div>
    </div>
  );
}

export function Skel({ w = "100%", h = 16, style }) {
  return <span className="nz-skel" aria-hidden="true" style={{ width: w, height: h, ...style }} />;
}

export function EmptyState({ icon = "signal", title, children, action }) {
  return (
    <div className="nz-empty" role="status">
      <span className="nz-empty__icon"><Icon name={icon} size={32} /></span>
      <h3>{title}</h3>
      {children ? <p className="nz-muted">{children}</p> : null}
      {action || null}
    </div>
  );
}

export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="nz-note nz-note--danger" role="alert">
      <Icon name="alert" size={18} />
      <span style={{ flex: 1 }}>{error.message || "Something went wrong"}</span>
      {onRetry ? <button type="button" className="nz-btn nz-btn--secondary" onClick={onRetry}>Retry</button> : null}
    </div>
  );
}

// Tabs. Renders role=tablist; arrow keys move selection.
export function Tabs({ tabs, value, onChange, label, className = "" }) {
  const onKey = (e) => {
    const i = tabs.findIndex((t) => t.id === value);
    let n = i;
    if (e.key === "ArrowRight") n = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") n = (i - 1 + tabs.length) % tabs.length;
    else return;
    e.preventDefault();
    onChange(tabs[n].id);
    const el = e.currentTarget.querySelectorAll('[role="tab"]')[n];
    if (el) el.focus();
  };
  return (
    <div className={`nz-tabs ${className}`} role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map((t) => (
        <button
          key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={value === t.id}
          tabIndex={value === t.id ? 0 : -1} className="nz-tab" onClick={() => onChange(t.id)}
        >
          {t.label}{t.badge ? <span className="nz-tab__badge" aria-label={`${t.badge} active`}>{t.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, id, hint, children }) {
  return (
    <div className="nz-field">
      <label className="nz-label" htmlFor={id}>{label}</label>
      {children}
      {hint ? <p className="nz-caption nz-muted" id={`${id}-hint`} style={{ marginTop: 6 }}>{hint}</p> : null}
    </div>
  );
}

export function StatusBadge({ status }) {
  const map = {
    online: ["Online", "nz-badge--ok"], warning: ["Warning", "nz-badge--warn"],
    fault: ["Fault", "nz-badge--danger"], offline: ["Offline", "nz-badge--off"], unknown: ["Unknown", "nz-badge--off"],
  };
  const [text, cls] = map[status] || map.unknown;
  return <span className={`nz-badge ${cls}`}>{text}</span>;
}

// Sol-Ark plant/inverter status: 0 offline, 1 normal, 2 warning, 3 fault. Anything else is unknown.
export function statusKey(s) {
  const n = Number(s);
  if (s == null || s === "" || !Number.isFinite(n)) return "unknown";
  return n === 1 ? "online" : n === 2 ? "warning" : n === 3 ? "fault" : n === 0 ? "offline" : "unknown";
}
