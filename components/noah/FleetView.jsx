import { useMemo, useState } from "react";
import { useApi, useNow } from "@/lib/noah/hooks";
import { fmtAgo, isNum, NA } from "@/lib/noah/format";
import { Icon } from "./Icon";
import { EmptyState, ErrorNote, Kwh, Pct, Power, Ring, Skel, StatusBadge, statusKey } from "./ui";

const COLS = [
  { id: "name", label: "Plant", get: (p) => (p.name || "").toLowerCase() },
  { id: "status", label: "Status", get: (p) => ({ fault: 0, warning: 1, offline: 2, unknown: 3, online: 4 }[p._status]) },
  { id: "pv", label: "Solar now", num: true, get: (p) => p.live && p.live.pv },
  { id: "load", label: "Load", num: true, get: (p) => p.live && p.live.load },
  { id: "soc", label: "Battery", num: true, get: (p) => (isNum(p.hubSoc) ? p.hubSoc : p.live && p.live.soc) },
  { id: "grid", label: "Grid", num: true, get: (p) => p.live && p.live.grid },
  { id: "today", label: "Today", num: true, get: (p) => p.etoday },
  { id: "alarms", label: "Alarms", num: true, get: (p) => p.alarms },
];

// Alarm count from plants[].alarms: null = Sol-Ark did not say, 0 = none, n = active alarms.
function Alarms({ n }) {
  if (!isNum(n)) return NA;
  return n > 0 ? <span className="nz-badge nz-badge--danger">{n}</span> : <span className="nz-muted">0</span>;
}

function statusOf(p) {
  const k = statusKey(p.status);
  if (k !== "unknown") return k;
  return p.live ? "online" : "unknown";
}

export function FleetView({ onOpen }) {
  const { data, error, loading, at, refresh } = useApi("plants", {}, { pollMs: 30000 });
  const now = useNow(1000);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState({ id: "status", dir: 1 });

  const plants = useMemo(() => ((data && data.plants) || []).map((p) => ({ ...p, _status: statusOf(p) })), [data]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const col = COLS.find((c) => c.id === sort.id) || COLS[0];
    const list = plants.filter((p) => !needle || `${p.name} ${p.address || ""}`.toLowerCase().includes(needle));
    return list.sort((a, b) => {
      const x = col.get(a), y = col.get(b);
      const nx = x == null || (typeof x === "number" && !Number.isFinite(x)), ny = y == null || (typeof y === "number" && !Number.isFinite(y));
      if (nx !== ny) return nx ? 1 : -1; // missing always last
      const c = x < y ? -1 : x > y ? 1 : 0;
      return c * sort.dir || String(a.name).localeCompare(String(b.name));
    });
  }, [plants, q, sort]);

  const online = plants.filter((p) => p._status === "online").length;
  const issues = plants.filter((p) => p._status === "fault" || p._status === "warning" || (isNum(p.alarms) && p.alarms > 0)).length;
  const pvNow = plants.reduce((s, p) => s + (p.live && isNum(p.live.pv) ? p.live.pv : 0), 0);
  const today = plants.reduce((s, p) => s + (isNum(p.etoday) ? p.etoday : 0), 0);

  const setSortCol = (id) => setSort((s) => (s.id === id ? { id, dir: -s.dir } : { id, dir: id === "name" || id === "status" ? 1 : -1 }));

  return (
    <div className="nz-stack">
      <header className="nz-largetitle">
        <h1>Plants</h1>
        <div className="nz-largetitle__actions">
          <button type="button" className="nz-btn" onClick={refresh} aria-label="Refresh plants"><Icon name="refresh" size={16} />Refresh</button>
        </div>
        <p className="nz-largetitle__sub" aria-live="off">{at ? `Updated ${fmtAgo((now - at) / 1000)}` : loading ? "Loading" : ""}</p>
      </header>

      <ul className="nz-tiles nz-tiles--4" aria-label="Fleet summary">
        <li className="nz-tile"><span className="nz-caption nz-muted">Plants</span><strong className="nz-num">{loading ? <Skel w={60} h={24} /> : String(plants.length)}</strong></li>
        <li className="nz-tile"><span className="nz-caption nz-muted">Online</span><strong className="nz-num">{loading ? <Skel w={60} h={24} /> : `${online} of ${plants.length}`}</strong></li>
        <li className="nz-tile"><span className="nz-caption nz-muted">Solar now</span><strong className="nz-num">{loading ? <Skel w={60} h={24} /> : <Power w={plants.length ? pvNow : null} />}</strong></li>
        <li className="nz-tile"><span className="nz-caption nz-muted">Produced today</span><strong className="nz-num">{loading ? <Skel w={60} h={24} /> : <Kwh v={plants.length ? today : null} />}</strong></li>
      </ul>
      {issues ? <p className="nz-note nz-note--warn" role="status"><Icon name="alert" size={18} /><span>{issues} plant{issues > 1 ? "s need" : " needs"} attention.</span></p> : null}

      <div className="nz-search">
        <Icon name="search" size={18} />
        <input className="nz-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search plants" aria-label="Search plants" />
      </div>

      <ErrorNote error={error} onRetry={refresh} />
      {loading ? <section className="nz-card nz-card--flush"><div style={{ padding: 20 }} className="nz-stack">{[0, 1, 2].map((i) => <Skel key={i} h={36} />)}</div></section>
        : !rows.length ? (
          <section className="nz-card">
            <EmptyState icon="sun" title={plants.length ? "No plants match" : "No plants found"}>
              {plants.length ? "Try a different search." : "Sol-Ark did not return any plants for this account."}
            </EmptyState>
          </section>
        ) : (
          <>
            <section className="nz-card nz-card--flush nz-hide-phone" aria-label="Plants">
              <div className="nz-table-wrap">
                <table className="nz-table nz-table--fleet">
                  <caption className="nz-sr">Plants, sortable by column</caption>
                  <thead>
                    <tr>
                      {COLS.map((c) => (
                        <th key={c.id} scope="col" className={c.num ? "is-num" : ""} aria-sort={sort.id === c.id ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                          <button type="button" className="nz-thbtn" onClick={() => setSortCol(c.id)}>{c.label}<Icon name="sort" size={12} style={{ opacity: sort.id === c.id ? 1 : 0.4 }} /></button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => {
                      const l = p.live;
                      return (
                        <tr key={p.id}>
                          <td><button type="button" className="nz-linkbtn nz-plantlink" onClick={() => onOpen(p)}>{p.name}</button>{p.address ? <div className="nz-caption nz-muted nz-ellipsis" style={{ maxWidth: 220 }}>{p.address}</div> : null}</td>
                          <td><StatusBadge status={p._status} /></td>
                          <td className="is-num">{l ? <Power w={l.pv} /> : NA}</td>
                          <td className="is-num">{l ? <Power w={l.load} /> : NA}</td>
                          <td className="is-num">{isNum(p.hubSoc) ? <><Pct v={p.hubSoc} /><span className="nz-hubtag" title="State of charge from the Comm Hub">hub</span></> : l && isNum(l.soc) && l.soc > 0 ? <Pct v={l.soc} /> : NA}</td>
                          <td className="is-num">{l && isNum(l.grid) ? <>{<Power w={Math.abs(l.grid)} />}{l.grid < -20 ? " out" : l.grid > 20 ? " in" : ""}</> : NA}</td>
                          <td className="is-num">{isNum(p.etoday) && p.etoday > 0 ? <Kwh v={p.etoday} /> : NA}</td>
                          <td className="is-num"><Alarms n={p.alarms} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
            <div className="nz-group nz-hide-desktop" role="group" aria-label="Plants">
              {rows.map((p) => {
                const l = p.live;
                return (
                  <button key={p.id} type="button" className="nz-row nz-row--plant nz-row--link" onClick={() => onOpen(p)}>
                    <span className="nz-row__label nz-ellipsis">
                      {p.name}
                      <span className="nz-row__sub">
                        <StatusBadge status={p._status} />
                        {isNum(p.alarms) && p.alarms > 0 ? <span className="nz-badge nz-badge--danger">{p.alarms} alarm{p.alarms > 1 ? "s" : ""}</span> : null}
                      </span>
                    </span>
                    <span className="nz-row__value nz-row__value--strong">{l ? <Power w={l.pv} /> : NA}</span>
                    {isNum(p.hubSoc) ? <><span className="nz-hubtag" title="State of charge from the Comm Hub">hub</span><Ring small value={p.hubSoc} /></> : l && isNum(l.soc) && l.soc > 0 ? <Ring small value={l.soc} /> : null}
                  </button>
                );
              })}
            </div>
          </>
        )}
    </div>
  );
}
