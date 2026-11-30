import { useMemo, useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { fmtDateTime, fmtDuration, toMs } from "@/lib/noah/format";
import { EmptyState, ErrorNote, Skel, Tabs } from "./ui";
import { last8 } from "./InverterSelector";

// Severity from whatever "level" Sol-Ark sends (number or word). Always shown as a word next to the dot.
export function severity(level) {
  const s = String(level == null ? "" : level).toLowerCase();
  const n = Number(level);
  if (/crit|fault|error|major|high|severe|alarm/.test(s) || (Number.isFinite(n) && n >= 3)) return { word: "Fault", cls: "nz-badge--danger" };
  if (/warn|minor|medium/.test(s) || (Number.isFinite(n) && n === 2)) return { word: "Warning", cls: "nz-badge--warn" };
  if (/info|low|notice|tip/.test(s) || (Number.isFinite(n) && n === 1)) return { word: "Notice", cls: "nz-badge--off" };
  return { word: "Alarm", cls: "nz-badge--warn" };
}

function FaultRow({ f, labels, now }) {
  const sev = severity(f.level);
  const start = toMs(f.startedAt), end = toMs(f.endedAt);
  const active = !end && f.status !== "resolved";
  const dur = start ? fmtDuration((end || now) - start) : null;
  const inv = f.sn ? (labels[f.sn] ? `${labels[f.sn]} ${last8(f.sn)}` : last8(f.sn)) : "Plant";
  return (
    <li className="nz-row nz-row--fault">
      <span className="nz-row__label">
        <span className={`nz-badge ${sev.cls} nz-fault__name`}>{f.name || f.message || "Unnamed alarm"}</span>
        <span className="nz-row__sub">
          {sev.word}{f.code ? ` · Code ${f.code}` : ""} {"·"} {inv}
          <br />Started {fmtDateTime(f.startedAt)}{!active && f.endedAt ? `, ended ${fmtDateTime(f.endedAt)}` : ""}
        </span>
      </span>
      <span className="nz-row__value nz-row__value--strong">{active ? (dur ? `Active ${dur}` : "Active") : dur || "Resolved"}</span>
    </li>
  );
}

const PAGE = 100;

// base = the SiteView's faults result (also feeds the tab badge). A date range makes this tab ask again.
export function FaultsTab({ plantId, base, labels, sns }) {
  const [view, setView] = useState("active");
  const [range, setRange] = useState({ from: "", to: "" });
  const [limit, setLimit] = useState(PAGE);
  const ranged = Boolean(range.from || range.to);
  const own = useApi("faults", { plantId, from: range.from || undefined, to: range.to || undefined }, { enabled: ranged });
  const src = ranged ? own : base;
  const data = src.data;
  const now = Date.now();

  const keep = (f) => !sns || !f.sn || sns.includes(f.sn);
  const active = useMemo(() => ((data && data.active) || []).filter(keep), [data, sns]); // eslint-disable-line react-hooks/exhaustive-deps
  const history = useMemo(() => ((data && data.history) || []).filter(keep), [data, sns]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = view === "active" ? active : history;
  const asked = data && data.source && data.source.active && data.source.history ? Boolean(data.source.active.path || data.source.history.path) : true;

  return (
    <div className="nz-stack">
      <div className="nz-toolbar">
        <Tabs
          label="Fault list" value={view} onChange={(v) => { setView(v); setLimit(PAGE); }}
          tabs={[{ id: "active", label: `Active (${active.length})` }, { id: "history", label: `History (${history.length})` }]}
        />
        {view === "history" ? (
          <div className="nz-daterange">
            <label className="nz-small nz-muted" htmlFor="f-from">From</label>
            <input id="f-from" type="date" className="nz-input" value={range.from} max={range.to || undefined} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
            <label className="nz-small nz-muted" htmlFor="f-to">To</label>
            <input id="f-to" type="date" className="nz-input" value={range.to} min={range.from || undefined} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
            {ranged ? <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setRange({ from: "", to: "" })}>Clear</button> : null}
          </div>
        ) : null}
      </div>
      <ErrorNote error={src.error} onRetry={src.refresh} />
      {src.loading ? <section className="nz-card nz-card--flush"><div className="nz-stack" style={{ padding: 16 }}>{[0, 1, 2].map((i) => <Skel key={i} h={52} />)}</div></section>
        : src.error ? null
        : !list.length ? (
          <section className="nz-card">
            {!asked && !active.length && !history.length
              ? <EmptyState icon="alert" title="No data from Sol-Ark for this">Sol-Ark did not answer for alarms on this plant, so Noah cannot say whether there are any.</EmptyState>
              : <EmptyState icon="check" title="No faults reported">{view === "active" ? "Sol-Ark reports no active alarms for the selected inverters." : ranged ? "No alarms in that date range." : "Sol-Ark has no alarm history for the selected inverters."}</EmptyState>}
          </section>
        ) : (
          <>
            <ul className="nz-group" aria-label={view === "active" ? "Active faults" : "Fault history"}>
              {list.slice(0, limit).map((f, i) => <FaultRow key={`${f.id || ""}${i}`} f={f} labels={labels} now={now} />)}
            </ul>
            {list.length > limit ? <div><button type="button" className="nz-btn nz-btn--secondary" onClick={() => setLimit((l) => l + PAGE)}>Show {Math.min(PAGE, list.length - limit)} more</button></div> : null}
          </>
        )}
    </div>
  );
}
