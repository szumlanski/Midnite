import { Fragment, useMemo, useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { csvCell, downloadText } from "@/lib/noah/format";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { Icon } from "./Icon";
import { last8 } from "./InverterSelector";
import { Sheet } from "./Sheet";
import { findOutliers, normValue } from "@/lib/noah/extra";

const show = (v) => (v == null || v === "" ? "n/a" : typeof v === "boolean" ? (v ? "On" : "Off") : typeof v === "object" ? JSON.stringify(v) : String(v));

// Settings (rows, grouped by section) across inverters (columns). Differences are marked with a bold value, the word
// "differs" and a tint, so color is never the only signal. Per-device identity keys (serials, bus addresses) sit in a
// collapsed group and are never counted. `sns` limits the columns to the selection.
export function CompareTab({ plantId, labels, sns }) {
  const { data, error, loading, refresh } = useApi("compare", { plantId }, { enabled: Boolean(plantId) });
  const [diffOnly, setDiffOnly] = useState(null); // null = default (on when something differs)
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState(false);
  const [sheet, setSheet] = useState(null);

  const cols = useMemo(() => ((data && data.inverters) || []).filter((i) => !sns || sns.includes(i.sn)), [data, sns]);
  const unreadable = useMemo(() => new Set((data && data.unreadable) || []), [data]);
  const readable = useMemo(() => cols.filter((c) => !unreadable.has(c.sn)), [cols, unreadable]);
  const rows = useMemo(() => {
    const sn = readable.map((c) => c.sn);
    return ((data && data.rows) || []).map((r) => {
      const vals = r.values || {};
      const outliers = sn.length > 1 ? findOutliers(vals, sn) : [];
      return { ...r, values: vals, differs: outliers.length > 0, outliers };
    });
  }, [data, readable]);
  const diffRows = rows.filter((r) => r.differs && !r.identity);
  const diffCount = diffRows.length;
  const idCount = rows.filter((r) => r.identity).length;
  const effDiffOnly = diffOnly == null ? diffCount > 0 : diffOnly;
  const name = (c) => labels[c.sn] || "INV";
  const colName = (sn) => { const c = cols.find((x) => x.sn === sn); return c ? `${name(c)} ${last8(sn)}` : last8(sn); };

  const { groups, identityRows } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const m = new Map();
    const ident = [];
    for (const r of rows) {
      if (needle && !`${r.label} ${r.key} ${r.group} ${cols.map((c) => show(r.values[c.sn])).join(" ")}`.toLowerCase().includes(needle)) continue;
      if (r.identity) { ident.push(r); continue; }
      if (effDiffOnly && !r.differs) continue;
      const g = r.group || "General";
      if (!m.has(g)) m.set(g, []);
      m.get(g).push(r);
    }
    for (const items of m.values()) items.sort((x, y) => Number(y.differs) - Number(x.differs));
    const entries = [...m.entries()].sort((x, y) => Number(y[1].some((r) => r.differs)) - Number(x[1].some((r) => r.differs)));
    return { groups: entries, identityRows: ident };
  }, [rows, effDiffOnly, q, cols]);
  const shown = groups.reduce((n, [, g]) => n + g.length, 0);

  function exportCsv() {
    const head = ["Section", "Setting", "Differs", "Identity", ...cols.map((c) => `${name(c)} ${c.sn}`)];
    const all = [...groups.flatMap(([g, items]) => items.map((r) => [g, r])), ...identityRows.map((r) => ["Identity", r])];
    const lines = [head, ...all.map(([g, r]) => [g, r.label, r.differs ? "yes" : "no", r.identity ? "yes" : "no", ...cols.map((c) => show(r.values[c.sn]))])];
    downloadText(`noah-compare-${plantId}.csv`, lines.map((l) => l.map(csvCell).join(",")).join("\n"), "text/csv");
  }

  if (loading) return <section className="nz-card"><div className="nz-stack">{[0, 1, 2, 3, 4].map((i) => <Skel key={i} h={28} />)}</div></section>;
  if (error) return <ErrorNote error={error} onRetry={refresh} />;
  if (!rows.length || !cols.length) return <section className="nz-card"><EmptyState icon="gear" title="No data from Sol-Ark for this">Sol-Ark returned no settings to compare for this plant.</EmptyState></section>;

  const many = readable.length;
  const cell = (r, c) => {
    const out = r.differs && !r.identity && r.outliers.includes(c.sn);
    const na = r.values[c.sn] == null || r.values[c.sn] === "";
    return (
      <td key={c.sn} className={[out ? "is-outlier" : "", na ? "is-na" : ""].filter(Boolean).join(" ") || undefined}>
        {out ? <span className="nz-compare__mark">differs</span> : null}
        <span className={out ? "nz-compare__val is-bold" : "nz-compare__val"}>{show(r.values[c.sn])}</span>
      </td>
    );
  };
  const renderRow = (r) => (
    <tr key={r.key} className={r.differs && !r.identity ? "is-diff" : undefined}>
      <th scope="row" className="nz-compare__first">
        {r.differs && !r.identity ? (
          <button type="button" className="nz-compare__rowbtn" onClick={() => setSheet(r)} aria-label={`${r.label}, differs. Show each inverter's value`}>
            <span className="nz-compare__lbl is-bold">{r.label}</span><span className="nz-compare__flag">Differs</span>
          </button>
        ) : <span className="nz-compare__lbl">{r.label}</span>}
      </th>
      {cols.map((c) => cell(r, c))}
    </tr>
  );

  return (
    <div className="nz-stack">
      {many < 2 ? (
        <p className="nz-note"><Icon name="alert" size={18} /><span>Pick two or more inverters to see differences.</span></p>
      ) : diffCount ? (
        <p className="nz-note nz-note--warn nz-compare__banner" role="status"><Icon name="alert" size={18} /><span><strong>{diffCount} {diffCount === 1 ? "setting differs" : "settings differ"}</strong> across {many} inverters</span></p>
      ) : (
        <p className="nz-note nz-compare__banner is-same" role="status"><Icon name="check" size={18} /><span><strong>All {many} inverters have identical settings</strong></span></p>
      )}
      <div className="nz-toolbar">
        <div className="nz-search">
          <Icon name="search" size={18} />
          <input className="nz-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings" aria-label="Search settings" />
        </div>
        <button type="button" className="nz-chip" aria-pressed={effDiffOnly} onClick={() => setDiffOnly(!effDiffOnly)}>Differences only</button>
        <button type="button" className="nz-btn nz-btn--secondary" onClick={exportCsv}><Icon name="download" size={16} />Export CSV</button>
      </div>
      <p className="nz-small nz-muted" aria-live="polite">{rows.length - idCount} settings compared, showing {shown}. {idCount ? `${idCount} identity settings are listed separately.` : ""}</p>
      {unreadable.size ? (
        <p className="nz-note nz-note--warn"><Icon name="alert" size={18} /><span>Could not read settings from {[...unreadable].map((sn) => `${labels[sn] || "inverter"} (${last8(sn)})`).join(", ")}. Those columns show n/a.</span></p>
      ) : null}
      {!groups.length && !identityRows.length ? <section className="nz-card"><EmptyState icon="search" title="Nothing to show">{q ? "No setting matches your search." : "Every selected inverter has the same settings."}</EmptyState></section> : (
        <section className="nz-card nz-card--flush" aria-label="Settings comparison">
          <div className="nz-table-wrap nz-compare-wrap">
            <table className="nz-table nz-compare">
              <thead>
                <tr>
                  <th scope="col" className="nz-compare__first">Setting</th>
                  {cols.map((c) => (
                    <th key={c.sn} scope="col" className="nz-compare__col">
                      <span className="nz-compare__inv">{name(c)}</span>
                      <span className="nz-compare__sn nz-mono">{c.alias || last8(c.sn)}{unreadable.has(c.sn) ? " (unreadable)" : ""}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map(([g, items]) => (
                  <Fragment key={g}>
                    <tr className="nz-compare__group"><th scope="rowgroup" className="nz-compare__first">{g}</th><td colSpan={cols.length} /></tr>
                    {items.map(renderRow)}
                  </Fragment>
                ))}
                {identityRows.length ? (
                  <Fragment>
                    <tr className="nz-compare__group">
                      <th scope="rowgroup" className="nz-compare__first" colSpan={cols.length + 1}>
                        <button type="button" className="nz-compare__toggle" aria-expanded={openId} onClick={() => setOpenId((o) => !o)}>
                          <Icon name="next" size={14} />Identity (expected to differ), {identityRows.length}
                        </button>
                      </th>
                    </tr>
                    {openId || q.trim() ? identityRows.map(renderRow) : null}
                  </Fragment>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {sheet ? (
        <Sheet title={sheet.label} subtitle={`${sheet.group || "General"}, differs across inverters`} onClose={() => setSheet(null)} label={`${sheet.label} values`}>
          <div className="nz-group" role="list">
            {cols.map((c) => {
              const out = sheet.outliers.includes(c.sn);
              return (
                <div className="nz-row" role="listitem" key={c.sn}>
                  <span className="nz-row__label">{colName(c.sn)}</span>
                  <span className="nz-row__value">{out ? <span className="nz-compare__mark">differs</span> : null} <span className={out ? "is-bold" : undefined}>{unreadable.has(c.sn) ? "unreadable" : show(sheet.values[c.sn])}</span></span>
                </div>
              );
            })}
          </div>
          <p className="nz-small nz-muted">Setting key: <span className="nz-mono">{sheet.key}</span>. Marked values are not the majority value.</p>
        </Sheet>
      ) : null}
    </div>
  );
}
