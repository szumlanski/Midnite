import { Fragment, useMemo, useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { csvCell, downloadText } from "@/lib/noah/format";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { Icon } from "./Icon";
import { last8 } from "./InverterSelector";

const show = (v) => (v == null || v === "" ? "n/a" : typeof v === "boolean" ? (v ? "On" : "Off") : typeof v === "object" ? JSON.stringify(v) : String(v));

// Settings (rows, grouped by section) across inverters (columns). Differences are marked with the word
// "Differs" and a tinted row, so color is never the only signal. `sns` limits the columns to the selection.
export function CompareTab({ plantId, labels, sns }) {
  const { data, error, loading, refresh } = useApi("compare", { plantId }, { enabled: Boolean(plantId) });
  const [diffOnly, setDiffOnly] = useState(false);
  const [q, setQ] = useState("");

  const cols = useMemo(() => ((data && data.inverters) || []).filter((i) => !sns || sns.includes(i.sn)), [data, sns]);
  const unreadable = useMemo(() => new Set((data && data.unreadable) || []), [data]);
  const readable = cols.filter((c) => !unreadable.has(c.sn));
  const rows = useMemo(() => ((data && data.rows) || []).map((r) => {
    const vals = r.values || {};
    const set = new Set(readable.map((c) => JSON.stringify(vals[c.sn] ?? null)));
    return { ...r, values: vals, differs: readable.length > 1 && set.size > 1 };
  }), [data, readable]);
  const diffCount = rows.filter((r) => r.differs).length;

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const m = new Map();
    for (const r of rows) {
      if (diffOnly && !r.differs) continue;
      if (needle && !`${r.label} ${r.key} ${r.group} ${cols.map((c) => show(r.values[c.sn])).join(" ")}`.toLowerCase().includes(needle)) continue;
      const g = r.group || "General";
      if (!m.has(g)) m.set(g, []);
      m.get(g).push(r);
    }
    return [...m.entries()];
  }, [rows, diffOnly, q, cols]);
  const shown = groups.reduce((s, [, g]) => s + g.length, 0);
  const name = (c) => labels[c.sn] || "INV";

  function exportCsv() {
    const head = ["Section", "Setting", "Differs", ...cols.map((c) => `${name(c)} ${c.sn}`)];
    const lines = [head, ...groups.flatMap(([g, items]) => items.map((r) => [g, r.label, r.differs ? "yes" : "no", ...cols.map((c) => show(r.values[c.sn]))]))];
    downloadText(`noah-compare-${plantId}.csv`, lines.map((l) => l.map(csvCell).join(",")).join("\n"), "text/csv");
  }

  if (loading) return <section className="nz-card"><div className="nz-stack">{[0, 1, 2, 3, 4].map((i) => <Skel key={i} h={28} />)}</div></section>;
  if (error) return <ErrorNote error={error} onRetry={refresh} />;
  if (!rows.length || !cols.length) return <section className="nz-card"><EmptyState icon="gear" title="No data from Sol-Ark for this">Sol-Ark returned no settings to compare for this plant.</EmptyState></section>;

  return (
    <div className="nz-stack">
      <div className="nz-toolbar">
        <div className="nz-search">
          <Icon name="search" size={18} />
          <input className="nz-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings" aria-label="Search settings" />
        </div>
        <button type="button" className="nz-chip" aria-pressed={diffOnly} onClick={() => setDiffOnly((d) => !d)}>Differences only</button>
        <button type="button" className="nz-btn nz-btn--secondary" onClick={exportCsv}><Icon name="download" size={16} />Export CSV</button>
      </div>
      <p className="nz-small nz-muted" aria-live="polite">
        {readable.length < 2 ? "Pick two or more inverters to see differences." : `${diffCount} of ${rows.length} settings differ.`} Showing {shown}.
      </p>
      {unreadable.size ? (
        <p className="nz-note nz-note--warn"><Icon name="alert" size={18} /><span>Could not read settings from {[...unreadable].map((sn) => `${labels[sn] || "inverter"} (${last8(sn)})`).join(", ")}. Those columns show n/a.</span></p>
      ) : null}
      {!groups.length ? <section className="nz-card"><EmptyState icon="search" title="Nothing to show">{diffOnly && !q ? "Every selected inverter has the same settings." : "No setting matches your search."}</EmptyState></section> : (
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
                    {items.map((r) => (
                      <tr key={r.key} className={r.differs ? "is-diff" : undefined}>
                        <th scope="row" className="nz-compare__first">
                          <span>{r.label}</span>
                          {r.differs ? <span className="nz-compare__flag">Differs</span> : null}
                        </th>
                        {cols.map((c) => <td key={c.sn} className={r.values[c.sn] == null ? "is-na" : undefined}>{show(r.values[c.sn])}</td>)}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
