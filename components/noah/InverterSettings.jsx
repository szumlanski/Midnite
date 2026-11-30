import { useMemo, useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { Sheet } from "./Sheet";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { Icon } from "./Icon";

// Settings shape is unverified, so flatten whatever comes back into {group, key, value}.
export function flattenSettings(obj) {
  const out = [];
  const walk = (v, path) => {
    if (v == null) { out.push({ path, value: "n/a" }); return; }
    if (Array.isArray(v)) {
      if (v.every((x) => x == null || typeof x !== "object")) { out.push({ path, value: v.join(", ") }); return; }
      v.forEach((x, i) => walk(x, [...path, String(i + 1)]));
      return;
    }
    if (typeof v === "object") { const ks = Object.keys(v); if (!ks.length) { out.push({ path, value: "(empty)" }); return; } ks.forEach((k) => walk(v[k], [...path, k])); return; }
    out.push({ path, value: String(v) });
  };
  walk(obj, []);
  return out.filter((r) => r.path.length).map((r) => ({
    group: r.path.length > 1 ? r.path[0] : "General",
    key: r.path.length > 1 ? r.path.slice(1).join(" / ") : r.path[0],
    value: r.value,
  }));
}

export function InverterSettings({ inverter, name, onClose }) {
  const { data, error, loading, refresh } = useApi("settings", { sn: inverter.sn });
  const [q, setQ] = useState("");
  const rows = useMemo(() => flattenSettings(data && data.settings), [data]);
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const m = new Map();
    for (const r of rows) {
      if (needle && !`${r.group} ${r.key} ${r.value}`.toLowerCase().includes(needle)) continue;
      if (!m.has(r.group)) m.set(r.group, []);
      m.get(r.group).push(r);
    }
    return [...m.entries()];
  }, [rows, q]);
  const shown = groups.reduce((s, [, g]) => s + g.length, 0);

  return (
    <Sheet title={`${name} settings`} subtitle={`Read only. ${inverter.sn}`} onClose={onClose} wide>
      {loading ? <div className="nz-stack">{[0, 1, 2, 3].map((i) => <Skel key={i} h={28} />)}</div>
        : error ? <ErrorNote error={error} onRetry={refresh} />
        : !rows.length ? <EmptyState icon="gear" title="No data from Sol-Ark for this">Sol-Ark did not return any settings for this inverter.</EmptyState>
        : (
          <div className="nz-stack">
            <div className="nz-search">
              <Icon name="search" size={18} />
              <input className="nz-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings" aria-label="Search settings" data-autofocus />
            </div>
            <p className="nz-caption nz-muted" aria-live="polite">{shown} of {rows.length} settings</p>
            {groups.length === 0 ? <p className="nz-muted">Nothing matches "{q}".</p> : groups.map(([g, items]) => (
              <section key={g} aria-label={g}>
                <h3 className="nz-section">{g}</h3>
                <ul className="nz-group">
                  {items.map((r, i) => <li key={i} className="nz-row"><span className="nz-row__label">{r.key}</span><span className="nz-row__value nz-row__value--strong">{r.value}</span></li>)}
                </ul>
              </section>
            ))}
          </div>
        )}
    </Sheet>
  );
}
