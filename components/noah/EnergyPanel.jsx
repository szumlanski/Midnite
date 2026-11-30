import { useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { dateFor, isCurrentOrFuture, labelFor, shiftDate } from "@/lib/noah/format";
import { Icon } from "./Icon";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { EnergyChart } from "./EnergyChart";
import { SummaryTiles, totalsFromDay } from "./SummaryTiles";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TITLES = { day: "Day", month: "Month", year: "Year" };

export function Pager({ kind, date, onChange }) {
  const atEnd = isCurrentOrFuture(kind, date);
  return (
    <div className="nz-pager" role="group" aria-label={`${TITLES[kind]} selector`}>
      <button type="button" className="nz-iconbtn nz-iconbtn--bordered" onClick={() => onChange(shiftDate(kind, date, -1))} aria-label={`Previous ${kind}`}><Icon name="back" /></button>
      <span className="nz-pager__label nz-num" aria-live="polite">{labelFor(kind, date)}</span>
      <button type="button" className="nz-iconbtn nz-iconbtn--bordered" onClick={() => onChange(shiftDate(kind, date, 1))} disabled={atEnd} aria-label={`Next ${kind}`}><Icon name="next" /></button>
      <button type="button" className="nz-btn nz-btn--ghost" onClick={() => onChange(dateFor(kind))} disabled={atEnd && date === dateFor(kind)}>Today</button>
    </div>
  );
}

// sns = the selected inverters when it is a strict subset (null = whole plant). One inverter also returns PV strings.
export function EnergyPanel({ plantId, kind, sns = null }) {
  const [dates, setDates] = useState({});
  const date = dates[kind] || dateFor(kind);
  const perInv = Boolean(sns && sns.length);
  const api = useApi(perInv ? "inverterenergy" : "energy", perInv ? { sns, kind, date } : { plantId, kind, date }, { enabled: Boolean(plantId) });
  // Sol-Ark answers no per-inverter energy history yet (sweep 2026-11-30: HTTP 400 / No Permissions on every path), so when the
  // selected-inverter call comes back empty the whole-plant series is shown instead, with a note saying so.
  const perInvSeries = perInv && api.data && api.data.sum && Array.isArray(api.data.sum.series) ? api.data.sum.series : [];
  const perInvEmpty = perInv && !api.loading && !api.error && !perInvSeries.some((r) => ["pv", "micro", "load", "grid", "export"].some((k) => r[k] > 0));
  const plantApi = useApi("energy", { plantId, kind, date }, { enabled: Boolean(plantId) && perInvEmpty });
  const fallback = perInvEmpty;
  const { error, loading, refresh } = fallback ? { ...plantApi, loading: plantApi.loading || (!plantApi.data && !plantApi.error) } : api;
  // inverterenergy with sns[] answers {results, sum}; the sum is shaped like a plant energy result.
  const data = fallback ? plantApi.data : perInv
    ? (api.data && api.data.sum ? { ...api.data.sum, strings: sns.length === 1 && api.data.results && api.data.results[0] ? api.data.results[0].strings : null } : null)
    : api.data;

  let series = (data && Array.isArray(data.series)) ? data.series : [];
  if (kind === "year") series = series.map((r) => (/^\d{1,2}$/.test(String(r.t)) ? { ...r, t: MONTHS[Number(r.t) - 1] || r.t } : r));
  const hasData = series.some((r) => ["pv", "micro", "load", "grid", "export"].some((k) => r[k] > 0));
  const totals = kind === "day" ? totalsFromDay(series, data && data.unit) : data && data.totals;

  return (
    <div className="nz-stack">
      <Pager kind={kind} date={date} onChange={(d) => setDates((s) => ({ ...s, [kind]: d }))} />
      <ErrorNote error={error} onRetry={refresh} />
      {loading ? (
        <><div className="nz-tiles">{[0, 1, 2, 3, 4].map((i) => <Skel key={i} h={64} />)}</div><Skel h={320} /></>
      ) : !error && !hasData ? (
        <section className="nz-card"><EmptyState icon="chart" title={`No data from Sol-Ark for this ${kind}`}>Sol-Ark returned no energy readings for {labelFor(kind, date)}{perInv && !fallback ? " for the selected inverters" : ""}. Try another {kind}.</EmptyState></section>
      ) : !error ? (
        <>
          {fallback ? <p className="nz-note nz-note--info"><Icon name="alert" size={18} /><span>Sol-Ark does not provide energy history for a single inverter on this plant, so this {kind} shows the whole plant.</span></p> : null}
          <SummaryTiles totals={totals} estimated={kind === "day"} />
          <section className="nz-card" aria-label={`${TITLES[kind]} chart`}>
            <EnergyChart kind={kind} series={series} unit={data && data.unit} strings={kind === "day" && data ? data.strings : null} />
          </section>
        </>
      ) : null}
    </div>
  );
}
