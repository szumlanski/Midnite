import { Icon } from "./Icon";

export function Skel({ w = "100%", h = 16, style }) {
  return <span className="nz-skel" aria-hidden="true" style={{ width: w, height: h, ...style }} />;
}

export function EmptyState({ icon = "signal", title, children, action }) {
  return (
    <div className="nz-empty" role="status">
      <span className="nz-empty__icon"><Icon name={icon} size={26} /></span>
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
          {t.label}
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
    fault: ["Fault", "nz-badge--danger"], offline: ["Offline", ""], unknown: ["Unknown", ""],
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
