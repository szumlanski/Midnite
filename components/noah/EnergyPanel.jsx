import { useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { dateFor, isCurrentOrFuture, labelFor, shiftDate } from "@/lib/noah/format";
import { Icon } from "./Icon";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { EnergyChart } from "./EnergyChart";
import { inverterColor } from "./tokens";
import { SummaryTiles, totalsFromDay } from "./SummaryTiles";
import { bucket5 } from "@/lib/noah/invday";
import { Tabs } from "./ui";
import { StringsSection } from "./StringsSection";
import { useStringLabels, mpptOfString } from "./stringlabels";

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

const tkey = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t)); return m ? bucket5(`${m[1]}:${m[2]}`) : String(t); }; // 5 minute buckets: inverter clocks are offset from each other
const hasEnergy = (rows) => rows.some((r) => ["pv", "micro", "load", "grid", "export"].some((k) => r[k] > 0));

// sns = the selected inverters when it is a strict subset (null = whole plant). allSns/labels = every inverter of the plant.
// Day always asks per inverter (all of them when nothing is narrowed) so the chart can stack one shade per inverter; the plant
// series then only adds the micro inverter (AC-coupled solar). When Sol-Ark answers nothing per inverter, the whole plant is
// shown with a note. Month goes per inverter only for a subset; Year is always the plant.
export function EnergyPanel({ plantId, kind, sns = null, allSns = [], labels = {}, hubLinked = false, periodView = "site", onPeriodView }) {
  const { nameOf } = useStringLabels();
  const stringsView = periodView === "strings" && kind !== "day";
  const [dates, setDates] = useState({});
  const date = dates[kind] || dateFor(kind);
  const reqSns = sns && sns.length ? sns : kind === "day" && allSns.length ? allSns : null;
  const perInv = Boolean(reqSns);
  const api = useApi(perInv ? "inverterenergy" : "energy", perInv ? { sns: reqSns, kind, date, plantId } : { plantId, kind, date }, { enabled: Boolean(plantId) && !stringsView });
  const perInvSeries = perInv && api.data && api.data.sum && Array.isArray(api.data.sum.series) ? api.data.sum.series : [];
  const perInvEmpty = perInv && !api.loading && !api.error && !hasEnergy(perInvSeries);
  const plantApi = useApi("energy", { plantId, kind, date }, { enabled: Boolean(plantId) && !stringsView && (perInvEmpty || (perInv && kind === "day" && !sns)) });
  const fallback = perInvEmpty;
  const { error, loading, refresh } = fallback ? { ...plantApi, loading: plantApi.loading || (!plantApi.data && !plantApi.error) } : api;
  const results = perInv && api.data && Array.isArray(api.data.results) ? api.data.results : [];
  let data = fallback ? plantApi.data : perInv ? (api.data && api.data.sum ? { ...api.data.sum, strings: reqSns.length === 1 && results[0] && results[0].strings ? results[0].strings.map((x, i) => ({ ...x, label: nameOf(results[0].sn, mpptOfString(x, i)) })) : null } : null) : api.data;
  // Micro inverter (AC-coupled solar) for the whole plant: the plant day series is the reference (each inverter's own P-micro may repeat the same
  // unit on a parallel stack), so pv = per-inverter DC + plant micro. A subset keeps the per-inverter P-micro readings.
  if (!fallback && perInv && kind === "day" && !sns && data && plantApi.data && Array.isArray(plantApi.data.series)) {
    const micro = new Map();
    for (const r of plantApi.data.series) if (r.micro > 0) micro.set(tkey(r.t), r.micro);
    data = { ...data, series: data.series.map((r) => { const m = micro.get(tkey(r.t)) || 0; return { ...r, micro: m, pv: (r.pvDc ?? r.pv ?? 0) + m }; }) };
  }
  const perInvList = !fallback && kind === "day" && results.length > 1
    ? results.map((r) => ({ sn: r.sn, name: labels[r.sn] || String(r.sn).slice(-4), color: inverterColor(Math.max(0, allSns.indexOf(r.sn))), series: r.series || [] }))
    : null;

  let series = (data && Array.isArray(data.series)) ? data.series : [];
  // Comm Hub (linked plants, Day only): hub SOC and the external charger estimate, joined on the 5 minute key.
  const hubDay = useApi("hubday", { plantId, date }, { enabled: Boolean(plantId) && !stringsView && hubLinked && kind === "day", pollMs: date === dateFor("day") ? 120000 : 0 });
  const hubRows = kind === "day" && hubDay.data && hubDay.data.linked && Array.isArray(hubDay.data.rows) ? hubDay.data.rows : null;
  const hubBy = hubRows ? new Map(hubRows.map((r) => [r.t, r])) : null;
  if (hubBy) series = series.map((r) => { const h = hubBy.get(tkey(r.t)); return h ? { ...r, hubSoc: h.hubSoc, extW: h.externalW } : r; });
  const extKwh = hubRows && hubDay.data.totals && Number.isFinite(hubDay.data.totals.externalKwh) ? hubDay.data.totals.externalKwh : null;
  if (kind === "year") series = series.map((r) => (/^\d{1,2}$/.test(String(r.t)) ? { ...r, t: MONTHS[Number(r.t) - 1] || r.t } : r));
  const hasData = hasEnergy(series);
  const totals = kind === "day" ? totalsFromDay(series, data && data.unit) : data && data.totals;

  const switcher = kind !== "day" && onPeriodView ? <Tabs className="nz-tabs--block nz-periodview" label="Site or strings" value={periodView} onChange={onPeriodView} tabs={[{ id: "site", label: "Site" }, { id: "strings", label: "Strings" }]} /> : null;
  if (stringsView) {
    return (
      <div className="nz-stack">
        {switcher}
        <Pager kind={kind} date={date} onChange={(d) => setDates((s) => ({ ...s, [kind]: d }))} />
        <StringsSection plantId={plantId} kind={kind} date={date} />
      </div>
    );
  }
  return (
    <div className="nz-stack">
      {switcher}
      <Pager kind={kind} date={date} onChange={(d) => setDates((s) => ({ ...s, [kind]: d }))} />
      <ErrorNote error={error} onRetry={refresh} />
      {loading ? (
        <><div className="nz-tiles">{[0, 1, 2, 3, 4].map((i) => <Skel key={i} h={64} />)}</div><Skel h={320} /></>
      ) : !error && !hasData ? (
        <section className="nz-card"><EmptyState icon="chart" title={`No data from Sol-Ark for this ${kind}`}>Sol-Ark returned no energy readings for {labelFor(kind, date)}{perInv && !fallback ? " for the selected inverters" : ""}. Try another {kind}.</EmptyState></section>
      ) : !error ? (
        <>
          {fallback ? <p className="nz-note nz-note--info"><Icon name="alert" size={18} /><span>Sol-Ark returned no {kind} history for the selected inverters, so this shows the whole plant.</span></p> : null}
          <SummaryTiles totals={totals} estimated={kind === "day"} extKwh={extKwh} />
          <section className="nz-card" aria-label={`${TITLES[kind]} chart`}>
            <EnergyChart kind={kind} series={series} unit={data && data.unit} strings={kind === "day" && data ? data.strings : null} perInv={perInvList} />
          </section>
        </>
      ) : null}
    </div>
  );
}
