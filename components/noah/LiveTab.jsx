import { useApi, useNow } from "@/lib/noah/hooks";
import { fmtAgo, fmtPower, isNum, NA } from "@/lib/noah/format";
import { FlowDiagram } from "./FlowDiagram";
import { BatteryCard } from "./BatteryCard";
import { EmptyState, ErrorNote, Skel } from "./ui";

function LiveChip({ at, error }) {
  const now = useNow(1000);
  if (!at) return <span className="nz-badge">{error ? "Offline" : "Connecting"}</span>;
  const sec = Math.max(0, (now - at) / 1000);
  const stale = sec > 45;
  return <span className={`nz-badge ${stale ? "nz-badge--warn" : "nz-badge--ok nz-badge--live"}`} role="status">{stale ? "Updated " : "Live, "}{fmtAgo(sec)}</span>;
}

function Hero({ flow }) {
  const f = flow || {};
  const items = [
    { k: "Solar", v: fmtPower(f.pv), c: "var(--nz-solar)" },
    { k: "Home", v: fmtPower(f.load), c: "var(--nz-load)" },
    { k: "Grid", v: isNum(f.grid) ? `${fmtPower(Math.abs(f.grid))} ${f.grid < -20 ? "out" : f.grid > 20 ? "in" : ""}`.trim() : NA, c: "var(--nz-grid-import)" },
  ];
  return (
    <ul className="nz-tiles nz-tiles--3" aria-label="Right now">
      {items.map((x) => (
        <li key={x.k} className="nz-tile"><span className="nz-caption nz-muted"><i className="nz-dot" style={{ background: x.c }} />{x.k}</span><strong className="nz-num">{x.v}</strong></li>
      ))}
    </ul>
  );
}

// plantData = the "plant" action result (inverters + flow). The 10 s `flow` poll overrides its flow.
export function LiveTab({ plantId, plantData, plantLoading, plantError, onRetry }) {
  const live = useApi("flow", { plantId }, { pollMs: 10000, enabled: Boolean(plantId) });
  const flow = (live.data && live.data.flow) || (plantData && plantData.flow) || null;
  const inverters = (plantData && plantData.inverters) || [];
  const at = live.at || (plantData ? plantData.fetchedAt : 0);

  if (!flow && (live.loading || plantLoading)) {
    return <div className="nz-stack"><div className="nz-tiles nz-tiles--3">{[0, 1, 2].map((i) => <Skel key={i} h={64} />)}</div><Skel h={380} /></div>;
  }
  if (!flow && (live.error || plantError)) {
    return <ErrorNote error={live.error || plantError} onRetry={() => { live.refresh(); onRetry?.(); }} />;
  }
  if (!flow) return <section className="nz-card"><EmptyState icon="signal" title="No live data">Sol-Ark has not reported live power for this plant yet.</EmptyState></section>;

  return (
    <div className="nz-stack">
      <Hero flow={flow} />
      <div className="nz-livegrid">
        <section className="nz-card" aria-label="Power flow">
          <div className="nz-between" style={{ marginBottom: 4 }}>
            <h3 className="nz-card__title" style={{ margin: 0 }}>Power flow</h3>
            <LiveChip at={at} error={live.error} />
          </div>
          <FlowDiagram flow={flow} count={inverters.length} />
          {live.error ? <p className="nz-caption nz-muted">Live refresh failed, showing the last reading.</p> : null}
        </section>
        <BatteryCard inverters={inverters} flow={flow} />
      </div>
    </div>
  );
}
