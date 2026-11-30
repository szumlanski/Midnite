import { useApi } from "@/lib/noah/hooks";
import { LiveTab } from "./LiveTab";
import { EnergyPanel } from "./EnergyPanel";
import { InverterList } from "./InverterList";
import { ErrorNote } from "./ui";

export const SITE_TABS = [
  { id: "live", label: "Live" }, { id: "day", label: "Day" }, { id: "month", label: "Month" },
  { id: "year", label: "Year" }, { id: "inverters", label: "Inverters" },
];

// One plant. Tab selection lives in NoahApp (header + bottom bar); this renders the panel.
export function SiteView({ plant, tab }) {
  const pid = plant.id;
  const needsPlant = tab === "live" || tab === "inverters";
  const plantApi = useApi("plant", { plantId: pid }, { pollMs: 60000, enabled: needsPlant });
  return (
    <div role="tabpanel" aria-label={`${tab} view`}>
      {tab === "live" ? <LiveTab plantId={pid} plantData={plantApi.data} plantLoading={plantApi.loading} plantError={plantApi.error} onRetry={plantApi.refresh} /> : null}
      {tab === "inverters" ? (
        <>
          <ErrorNote error={plantApi.error} onRetry={plantApi.refresh} />
          {!plantApi.error ? <InverterList inverters={plantApi.data && plantApi.data.inverters} loading={plantApi.loading} /> : null}
        </>
      ) : null}
      {tab === "day" || tab === "month" || tab === "year" ? <EnergyPanel key={tab} plantId={pid} kind={tab} /> : null}
    </div>
  );
}
