import { useApi, useNow } from "@/lib/noah/hooks";
import { fmtAgo } from "@/lib/noah/format";
import { inverterConsistency, hubUsable, GATE_NOTE } from "@/lib/noah/hubmath";
import { FlowDiagram } from "./FlowDiagram";
import { BatteryCard } from "./BatteryCard";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { ReconPanel } from "./ReconPanel";

function LiveChip({ at, error }) {
  const now = useNow(1000);
  if (!at) return <span className="nz-badge nz-badge--off">{error ? "Offline" : "Connecting"}</span>;
  const sec = Math.max(0, (now - at) / 1000);
  const stale = sec > 45;
  return <span className={`nz-badge ${stale ? "nz-badge--warn" : "nz-badge--ok nz-badge--live"}`} role="status">{stale ? "Updated " : "Live, "}{fmtAgo(sec)}</span>;
}

// plantData = the "plant" action result (inverters + flow; with a selection it is already filtered and summed).
// The 10 s plant-wide `flow` poll only runs when every inverter is selected.
export function LiveTab({ plantId, plantData, plantLoading, plantError, onRetry, subset = false, isAdmin = false }) {
  const live = useApi("flow", { plantId }, { pollMs: 10000, enabled: Boolean(plantId) && !subset });
  const flow = (!subset && live.data && live.data.flow) || (plantData && plantData.flow) || null;
  const inverters = (plantData && plantData.inverters) || [];
  const at = (!subset && live.at) || (plantData ? plantData.fetchedAt : 0);
  const err = subset ? plantError : live.error;
  // Comm Hub (linked plants): its own 15 s poll. A fresh hub supplies the state of charge only. Every power and the charging state stay the
  // Sol-Ark inverter-side numbers: the hub pack current undercounts at low current (see docs/hub-integration.md).
  const linked = Boolean(plantData && plantData.hub && plantData.hub.linked);
  const hubApi = useApi("hubstate", { plantId }, { pollMs: 15000, enabled: Boolean(plantId) && linked });
  const hub = (hubApi.data && hubApi.data.linked ? hubApi.data : null) || (plantData && plantData.hub) || null;
  const useHub = hubUsable(hub);

  if (!flow && (live.loading || plantLoading)) {
    return (
      <div className="nz-livegrid" aria-busy="true">
        <section className="nz-card"><div className="nz-card__head"><Skel w={90} h={14} /></div><Skel h={380} /></section>
        <section className="nz-card"><div className="nz-card__head"><Skel w={70} h={14} /></div><Skel h={380} /></section>
      </div>
    );
  }
  const recon = isAdmin ? <ReconPanel plantId={plantId} /> : null;
  if (!flow && (live.error || plantError)) {
    return <><ErrorNote error={live.error || plantError} onRetry={() => { live.refresh(); onRetry?.(); }} />{recon}</>;
  }
  if (!flow) return <><section className="nz-card"><EmptyState icon="signal" title="No data from Sol-Ark for this">Sol-Ark has not reported live power for this plant yet.</EmptyState></section>{recon}</>;

  // Home shows "readings differ" only when the Sol-Ark side does not balance by its own tolerance (inverterConsistency).
  const gate = inverterConsistency({ pv: flow.pv, micro: flow.micro, grid: flow.grid, gen: flow.gen, load: flow.load, batteryW: flow.battery });
  const note = gate.checked && !gate.ok ? GATE_NOTE : null;
  const shown = { ...flow, ...(useHub && !subset ? { soc: hub.soc, socSource: "hub" } : {}), homeNote: Boolean(note) };

  return (
    <>
    <div className="nz-livegrid">
      <section className="nz-card" aria-label="Power flow">
        <div className="nz-card__head">
          <h3 className="nz-card__title">Power flow</h3>
          <LiveChip at={at} error={err} />
        </div>
        <FlowDiagram flow={shown} count={inverters.length} />
        {note ? <p className="nz-caption nz-muted nz-flowline" role="status">{note}</p> : null}
        {err ? <p className="nz-caption nz-muted">Live refresh failed, showing the last reading.</p> : null}
      </section>
      <BatteryCard plantId={plantId} inverters={inverters} flow={flow} hub={hub} note={note} subset={subset} />
    </div>
    {recon}
    </>
  );
}
