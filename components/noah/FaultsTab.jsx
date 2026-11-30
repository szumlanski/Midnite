import { useMemo, useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { downloadText } from "@/lib/noah/format";
import { ageText, browserOffsetMin, formatSiteTime, siteDay, siteNote } from "@/lib/noah/sitetime";
import { FAULT_LIST, SEVERITY_BADGE, SEVERITY_WORD, faultCode, faultInfo, faultsCsv, searchFaults } from "@/lib/noah/faultDb";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { EmptyState, ErrorNote, Skel, Tabs } from "./ui";
import { last8 } from "./InverterSelector";

const prettify = (s) => String(s || "").replace(/_/g, " ").replace(/\s+/g, " ").trim();

// What a fault row or sheet shows for one event or library entry. Library data wins; unknown codes fall back to Sol-Ark's own text.
export function describeFault(f) {
  const code = faultCode(f && f.code) || (f && f.code ? String(f.code) : null);
  const info = faultInfo(f && f.code);
  if (info) return { code, info, name: info.name, plain: info.plain_english, sev: info.severity, known: true };
  const kind = f ? Number(f.kind != null ? f.kind : f.eventType) : NaN;
  const sev = kind === 3 ? "fault" : kind === 2 ? "warning" : kind === 1 ? "info" : null;
  const text = prettify(f && (f.message || f.name));
  return { code, info: null, name: text || "Unnamed event", plain: "Not in the 15K manual.", sev, known: false };
}

const sevBadge = (sev) => (sev ? <span className={`nz-badge ${SEVERITY_BADGE[sev]}`}>{SEVERITY_WORD[sev]}</span> : <span className="nz-badge nz-badge--off">Alarm</span>);

// "Nov 29, 3:40 PM EST" from the event's UTC instant on the site's clock; falls back to the raw text.
const whenText = (f, site) => (f.at ? formatSiteTime(f.at, site) : f.time || f.startedAt || "");

function FaultRow({ f, labels, active, onOpen, site, now }) {
  const d = describeFault(f);
  const inv = f.sn ? (labels[f.sn] ? `${labels[f.sn]} ${last8(f.sn)}` : last8(f.sn)) : "Plant";
  return (
    <button type="button" className="nz-row nz-row--link" onClick={() => onOpen(f)} aria-label={`${d.code || ""} ${d.name}, details`}>
      <span className="nz-row__label">
        <span className="nz-fault__title"><strong>{d.code ? `${d.code} ` : ""}{d.name}</strong> {sevBadge(d.sev)}</span>
        <span className="nz-row__sub nz-fault__plain">{d.plain}</span>
        <span className="nz-row__sub">{inv} {"·"} {whenText(f, site)}{f.at ? <>{" \u00b7 "}<span style={{ whiteSpace: "nowrap" }}>{ageText(f.at, now)}</span></> : null}</span>
      </span>
      {active ? <span className="nz-row__value nz-row__value--strong" style={{ whiteSpace: "nowrap" }}>Active</span> : null}
    </button>
  );
}

function LibraryRow({ info, onOpen }) {
  return (
    <button type="button" className="nz-row nz-row--link" onClick={() => onOpen({ code: info.code })} aria-label={`${info.code} ${info.name}, details`}>
      <span className="nz-row__label">
        <span className="nz-fault__title"><strong>{info.code} {info.name}</strong> {sevBadge(info.severity)}</span>
        <span className="nz-row__sub nz-fault__plain">{info.plain_english}</span>
      </span>
    </button>
  );
}

const splitCause = (s) => { const m = String(s).match(/^(Manual|Field):\s*(.*)$/s); return m ? { tag: m[1], text: m[2] } : { tag: null, text: String(s) }; };
const SELF = { yes: "Yes", no: "No", sometimes: "Sometimes" };

// f = an event (or {code}) from a list; code decides the content. Unknown codes only get Sol-Ark's description.
export function FaultSheet({ f, labels = {}, onClose, site = null, now = Date.now() }) {
  const d = describeFault(f);
  const i = d.info;
  const inv = f.sn ? (labels[f.sn] ? `${labels[f.sn]} ${last8(f.sn)}` : last8(f.sn)) : null;
  return (
    <Sheet title={`${d.code ? `${d.code} ` : ""}${d.name}`} subtitle={i ? (i.manual_name || "").replace(/_/g, " ") : "Not in the 15K manual"} onClose={onClose} label={`Fault ${d.code || ""}`}>
      <div className="nz-stack nz-faultsheet">
        {f.startedAt || f.at ? <p className="nz-small nz-muted">{inv ? `${inv}, ` : ""}reported {whenText(f, site)}{f.at ? ` (${ageText(f.at, now)})` : ""}</p> : null}
        {!i ? (
          <>
            <div><h3 className="nz-eyebrow">From Sol-Ark</h3><p>{prettify(f.message || f.name) || "No description."}</p></div>
            <p className="nz-note nz-note--info"><Icon name="alert" size={18} /><span>Not in the 15K manual. Noah has no plain-English entry for {d.code || "this code"}, so check the number against Sol-Ark support or call your installer.</span></p>
          </>
        ) : (
          <>
            <p className="nz-lead">{i.plain_english}</p>
            <div className="nz-group" role="list">
              <div className="nz-row" role="listitem"><span className="nz-row__label">Severity</span><span className="nz-row__value">{sevBadge(i.severity)}</span></div>
              <div className="nz-row" role="listitem"><span className="nz-row__label">Clears by itself</span><span className="nz-row__value">{SELF[i.self_resets] || i.self_resets || "Unknown"}</span></div>
              <div className="nz-row" role="listitem"><span className="nz-row__label">Call your installer</span><span className="nz-row__value">{i.call_installer ? "Yes" : "Not usually"}</span></div>
            </div>
            {i.first_checks && i.first_checks.length ? (
              <div><h3 className="nz-eyebrow">Check first</h3><ol className="nz-steps">{i.first_checks.map((c, n) => <li key={n}>{c}</li>)}</ol></div>
            ) : null}
            {i.manual_says ? (
              <div><h3 className="nz-eyebrow">What the manual says</h3><p>{i.manual_says}</p>{i.manual_source ? <p className="nz-small nz-muted">{i.manual_source}</p> : null}</div>
            ) : null}
            {i.likely_causes && i.likely_causes.length ? (
              <div>
                <h3 className="nz-eyebrow">Likely causes</h3>
                <ul className="nz-causes">
                  {i.likely_causes.map((c, n) => { const s = splitCause(c); return <li key={n}>{s.tag ? <span className="nz-badge nz-badge--tag nz-cause__tag">{s.tag}</span> : null}<span>{s.text}</span></li>; })}
                </ul>
                <p className="nz-small nz-muted">Field entries come from installers and forums and are not guaranteed.</p>
              </div>
            ) : null}
            {i.sources && i.sources.length ? (
              <div>
                <h3 className="nz-eyebrow">Sources</h3>
                <ul className="nz-causes">{i.sources.map((s, n) => <li key={n}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></li>)}</ul>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Sheet>
  );
}

// "F41 x 6" per code over the listed history, most frequent first. `days` = distinct SITE-local calendar days the code appeared on.
export function countByCode(list, site = null) {
  const m = new Map();
  for (const f of list) {
    const code = faultCode(f.code) || (f.code ? String(f.code) : "?");
    const e = m.get(code) || { code, n: 0, f, daySet: new Set() };
    e.n++;
    if (f.at) e.daySet.add(siteDay(f.at, site));
    m.set(code, e);
  }
  for (const e of m.values()) e.days = e.daySet.size;
  return [...m.values()].sort((a, b) => b.n - a.n || String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
}

const GROUPS = [["fault", "Faults"], ["warning", "Warnings"], ["info", "Notices"]];

function Library({ onOpen }) {
  const [q, setQ] = useState("");
  const list = useMemo(() => searchFaults(q), [q]);
  return (
    <div className="nz-stack">
      <div className="nz-toolbar">
        <div className="nz-search">
          <Icon name="search" size={18} />
          <input className="nz-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search code or words" aria-label="Search fault library" />
        </div>
        <button type="button" className="nz-btn nz-btn--secondary" onClick={() => downloadText("sol-ark-faults.csv", faultsCsv(), "text/csv")}><Icon name="download" size={16} />Download CSV</button>
      </div>
      <p className="nz-small nz-muted" aria-live="polite">{list.length} of {FAULT_LIST.length} codes. From the Sol-Ark 15K manual plus installer and forum reports.</p>
      {!list.length ? <section className="nz-card"><EmptyState icon="search" title="Nothing to show">No fault code or word matches that search.</EmptyState></section> : GROUPS.map(([sev, title]) => {
        const items = list.filter((x) => x.severity === sev);
        return items.length ? (
          <div key={sev}>
            <h3 className="nz-eyebrow nz-group__head">{title} ({items.length})</h3>
            <div className="nz-group">{items.map((x) => <LibraryRow key={x.code} info={x} onOpen={onOpen} />)}</div>
          </div>
        ) : null;
      })}
    </div>
  );
}

const PAGE = 100;
const RULE = "Sol-Ark gives each event a start time only. An event shows as Active when the plant reports warnings or faults right now and it is the newest event of that inverter from the last 60 minutes (true time, converted from the site clock). Every other event is History.";

// base = the SiteView's faults result (also feeds the tab badge). A date range makes this tab ask again.
export function FaultsTab({ plantId, base, labels, sns }) {
  const [view, setView] = useState("active");
  const [range, setRange] = useState({ from: "", to: "" });
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(null);
  const ranged = Boolean(range.from || range.to);
  const own = useApi("faults", { plantId, from: range.from || undefined, to: range.to || undefined, tzOffsetMin: browserOffsetMin() }, { enabled: ranged }); // from/to are site-local days
  const src = ranged ? own : base;
  const data = src.data;

  const keep = (f) => !sns || !f.sn || sns.includes(f.sn);
  const active = useMemo(() => ((data && data.active) || []).filter(keep), [data, sns]); // eslint-disable-line react-hooks/exhaustive-deps
  const history = useMemo(() => ((data && data.history) || []).filter(keep), [data, sns]); // eslint-disable-line react-hooks/exhaustive-deps
  const site = (data && data.site) || null;
  const now = (data && data.now) || Date.now();
  const byCode = useMemo(() => countByCode(history, site), [history, site]);
  const list = view === "active" ? active : history;
  const asked = data && data.source && data.source.active && data.source.history ? Boolean(data.source.active.path || data.source.history.path) : true;
  const reported = data && data.counts && Number.isFinite(data.counts.active) ? data.counts.active : 0;
  const library = view === "library";

  return (
    <div className="nz-stack">
      <div className="nz-toolbar">
        <Tabs
          label="Fault list" value={view} onChange={(v) => { setView(v); setLimit(PAGE); }}
          tabs={[{ id: "active", label: `Active (${active.length})` }, { id: "history", label: `History (${history.length})` }, { id: "library", label: "Library" }]}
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
      {library ? <Library onOpen={setOpen} /> : (
        <>
          <ErrorNote error={src.error} onRetry={src.refresh} />
          {src.loading ? <section className="nz-card nz-card--flush"><div className="nz-stack" style={{ padding: 16 }}>{[0, 1, 2].map((i) => <Skel key={i} h={52} />)}</div></section>
            : src.error ? null
            : !list.length ? (
              <section className="nz-card">
                {!asked && !active.length && !history.length
                  ? <EmptyState icon="alert" title="No data from Sol-Ark for this">Sol-Ark did not answer for alarms on this plant, so Noah cannot say whether there are any.</EmptyState>
                  : view === "active" && reported > 0
                    ? <EmptyState icon="alert" title={`Sol-Ark reports ${reported} active alarm${reported === 1 ? "" : "s"}`}>No event from the last 60 minutes matches, so there is nothing to show yet. Recent events are under History.</EmptyState>
                    : <EmptyState icon="check" title="No faults reported">{view === "active" ? "Sol-Ark reports no active alarms for the selected inverters." : ranged ? "No alarms in that date range." : "Sol-Ark has no alarm history for the selected inverters."}</EmptyState>}
              </section>
            ) : (
              <>
                {view === "history" && byCode.length ? (
                  <div>
                    <h3 className="nz-eyebrow nz-group__head">Count by code in range</h3>
                    <div className="nz-group">
                      {byCode.slice(0, 8).map((c) => {
                        const d = describeFault(c.f);
                        return (
                          <button key={c.code} type="button" className="nz-row nz-row--link" onClick={() => setOpen(c.f)} aria-label={`${c.code} ${d.name}, ${c.n} in range${c.days ? `, on ${c.days} site days` : ""}`}>
                            <span className="nz-row__label"><strong>{c.code}</strong> {d.name}</span>
                            <span className="nz-row__value nz-row__value--strong" style={{ whiteSpace: "nowrap" }}>x {c.n}{c.days ? ` \u00b7 ${c.days} d` : ""}</span>
                          </button>
                        );
                      })}
                    </div>
                    {byCode.length > 8 ? <p className="nz-group__foot">and {byCode.length - 8} more codes</p> : null}
                  </div>
                ) : null}
                <div className="nz-group" role="group" aria-label={view === "active" ? "Active faults" : "Fault history"}>
                  {list.slice(0, limit).map((f, i) => <FaultRow key={`${f.id || ""}${i}`} f={f} labels={labels} active={view === "active"} onOpen={setOpen} site={site} now={now} />)}
                </div>
                {list.length > limit ? <div><button type="button" className="nz-btn nz-btn--secondary" onClick={() => setLimit((l) => l + PAGE)}>Show {Math.min(PAGE, list.length - limit)} more</button></div> : null}
              </>
            )}
          {!src.loading && !src.error ? <p className="nz-small nz-muted">{RULE}{site ? ` ${siteNote(site)}` : ""}</p> : null}
        </>
      )}
      {open ? <FaultSheet f={open} labels={labels} site={site} now={now} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
