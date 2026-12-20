import { useEffect, useMemo } from "react";
import { useApi, useInverterSelection, useLocalState } from "@/lib/noah/hooks";
import { LiveTab } from "./LiveTab";
import { EnergyPanel } from "./EnergyPanel";
import { InverterList } from "./InverterList";
import { FaultsTab } from "./FaultsTab";
import { CompareTab } from "./CompareTab";
import { ExplorerTab } from "./ExplorerTab";
import { InverterSelector, invLabelMap } from "./InverterSelector";
import { ErrorNote, StatusBadge, Tabs } from "./ui";
import { browserOffsetMin } from "@/lib/noah/sitetime";

export const SITE_TABS = [
  { id: "live", label: "Live" }, { id: "day", label: "Day" }, { id: "month", label: "Month" }, { id: "year", label: "Year" },
  { id: "inverters", label: "Inverters" }, { id: "faults", label: "Faults" }, { id: "compare", label: "Compare" }, { id: "explorer", label: "Explorer" },
];
export const ENERGY_TABS = ["day", "month", "year"];
const WITH_SELECTOR = ["live", "day", "month", "year", "faults", "compare"];
const TITLES = { live: "Live", day: "Day", month: "Month", year: "Year", inverters: "Inverters", faults: "Faults", compare: "Compare settings", explorer: "Explorer" };

// One plant. Tab selection lives in NoahApp (header + bottom bar); this renders the panel.
export function SiteView({ plant, tab, onTab, onFaultCount, isAdmin = false, viewer = false }) {
  const pid = plant.id;
  const listApi = useApi("plant", { plantId: pid }, { pollMs: 60000 });
  const faultsApi = useApi("faults", { plantId: pid, tzOffsetMin: browserOffsetMin() }, { pollMs: 120000 });
  const invs = useMemo(() => (listApi.data && Array.isArray(listApi.data.inverters) ? listApi.data.inverters : []), [listApi.data]);
  const allSns = useMemo(() => invs.map((i) => i.sn), [invs]);
  const labels = useMemo(() => invLabelMap(invs), [invs]);
  const sel = useInverterSelection(pid, allSns);
  const [explorerSn, setExplorerSn] = useLocalState(`noah_explorer_sn:${pid}`, null);
  const exSn = allSns.includes(explorerSn) ? explorerSn : allSns[0] || null;

  const subset = sel.subset;
  const selApi = useApi("plant", { plantId: pid, sns: subset }, { pollMs: 20000, enabled: tab === "live" && Boolean(subset) });
  const livePlant = subset ? selApi : listApi;

  const activeFaults = faultsApi.data && faultsApi.data.counts ? faultsApi.data.counts.active : 0;
  const status = plant.status || "unknown";
  useEffect(() => { onFaultCount?.(activeFaults); }, [activeFaults, onFaultCount]);
  const [periodView, setPeriodView] = useLocalState("noah_period_view", "site"); // Month/Year: "site" | "strings"
  const stringsView = periodView === "strings" && (tab === "month" || tab === "year");
  const withSelector = WITH_SELECTOR.includes(tab) && !stringsView;

  return (
    <div role="tabpanel" aria-label={`${TITLES[tab]} view`}>
      <header className="nz-largetitle nz-hide-desktop">
        <h1>{plant.name}</h1>
        <p className="nz-largetitle__sub">
          {viewer ? <span className="nz-badge nz-badge--tag">Shared, view only</span> : null}
          <StatusBadge status={status} />
          {invs.length ? <span>{invs.length} inverter{invs.length > 1 ? "s" : ""}</span> : null}
          {activeFaults > 0 ? <span className="nz-badge nz-badge--danger">{activeFaults} active fault{activeFaults > 1 ? "s" : ""}</span> : null}
        </p>
      </header>
      {ENERGY_TABS.includes(tab) ? (
        <Tabs className="nz-tabs--block nz-hide-desktop nz-energytabs" label="Energy period" value={tab} onChange={onTab} tabs={ENERGY_TABS.map((id) => ({ id, label: TITLES[id] }))} />
      ) : null}
      <div className="nz-stack">
        {withSelector ? (
          <InverterSelector inverters={invs} loading={listApi.loading} selected={sel.selected} isAll={sel.isAll} onToggle={sel.toggle} onAll={sel.all} />
        ) : null}
        {tab === "explorer" ? <InverterSelector single inverters={invs} loading={listApi.loading} value={exSn} onPick={setExplorerSn} /> : null}

        {tab === "live" ? <LiveTab plantId={pid} isAdmin={isAdmin && !viewer} subset={Boolean(subset)} plantData={livePlant.data} plantLoading={livePlant.loading} plantError={livePlant.error} onRetry={livePlant.refresh} /> : null}
        {tab === "inverters" ? (
          <>
            <ErrorNote error={listApi.error} onRetry={listApi.refresh} />
            {!listApi.error ? <InverterList inverters={listApi.data && listApi.data.inverters} loading={listApi.loading} /> : null}
          </>
        ) : null}
        {ENERGY_TABS.includes(tab) ? <EnergyPanel key={`${tab}:${subset ? subset.join(",") : "all"}`} periodView={periodView} onPeriodView={setPeriodView} hubLinked={Boolean(listApi.data && listApi.data.hub && listApi.data.hub.linked)} plantId={pid} kind={tab} sns={subset} allSns={allSns} labels={labels} /> : null}
        {tab === "faults" ? <FaultsTab plantId={pid} base={faultsApi} labels={labels} sns={subset} /> : null}
        {tab === "compare" ? <CompareTab plantId={pid} labels={labels} sns={subset} /> : null}
        {tab === "explorer" ? <ExplorerTab key={exSn || "none"} labels={labels} sn={exSn} plantId={pid} isAdmin={isAdmin} model={(invs.find((i) => i.sn === exSn) || {}).model || ""} /> : null}
      </div>
    </div>
  );
}
