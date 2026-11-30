import { useApi, useNow } from "@/lib/noah/hooks";
import { fmtAgo } from "@/lib/noah/format";
import { FlowDiagram } from "./FlowDiagram";
import { BatteryCard } from "./BatteryCard";
import { EmptyState, ErrorNote, Skel } from "./ui";

function LiveChip({ at, error }) {
  const now = useNow(1000);
  if (!at) return <span className="nz-badge nz-badge--off">{error ? "Offline" : "Connecting"}</span>;
  const sec = Math.max(0, (now - at) / 1000);
  const stale = sec > 45;
  return <span className={`nz-badge ${stale ? "nz-badge--warn" : "nz-badge--ok nz-badge--live"}`} role="status">{stale ? "Updated " : "Live, "}{fmtAgo(sec)}</span>;
}

// plantData = the "plant" action result (inverters + flow; with a selection it is already filtered and summed).
// The 10 s plant-wide `flow` poll only runs when every inverter is selected.
export function LiveTab({ plantId, plantData, plantLoading, plantError, onRetry, subset = false }) {
  const live = useApi("flow", { plantId }, { pollMs: 10000, enabled: Boolean(plantId) && !subset });
  const flow = (!subset && live.data && live.data.flow) || (plantData && plantData.flow) || null;
  const inverters = (plantData && plantData.inverters) || [];
  const at = (!subset && live.at) || (plantData ? plantData.fetchedAt : 0);
  const err = subset ? plantError : live.error;

  if (!flow && (live.loading || plantLoading)) {
    return (
      <div className="nz-livegrid" aria-busy="true">
        <section className="nz-card"><div className="nz-card__head"><Skel w={90} h={14} /></div><Skel h={380} /></section>
        <section className="nz-card"><div className="nz-card__head"><Skel w={70} h={14} /></div><Skel h={380} /></section>
      </div>
    );
  }
  if (!flow && (live.error || plantError)) {
    return <ErrorNote error={live.error || plantError} onRetry={() => { live.refresh(); onRetry?.(); }} />;
  }
  if (!flow) return <section className="nz-card"><EmptyState icon="signal" title="No data from Sol-Ark for this">Sol-Ark has not reported live power for this plant yet.</EmptyState></section>;

  return (
    <div className="nz-livegrid">
      <section className="nz-card" aria-label="Power flow">
        <div className="nz-card__head">
          <h3 className="nz-card__title">Power flow</h3>
          <LiveChip at={at} error={err} />
        </div>
        <FlowDiagram flow={flow} count={inverters.length} />
        {err ? <p className="nz-caption nz-muted">Live refresh failed, showing the last reading.</p> : null}
      </section>
      <BatteryCard inverters={inverters} flow={flow} />
    </div>
  );
}
