import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { noahApi } from "@/lib/noah/api";
import { useApi, useLocalState } from "@/lib/noah/hooks";
import { csvCell, dateFor, downloadText, isNum, shiftDate } from "@/lib/noah/format";
import { INVERTER_SHADES, SERIES } from "./tokens";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { Icon } from "./Icon";

const TICK = { fill: "currentColor", fontSize: 12 };
const AXIS = { stroke: "var(--nz-border)" };
const MAX_DAYS = 7;
const MAX_SEL = 40;
const PRIMARY_GROUPS = ["Power", "Battery", "Voltage", "Current", "Energy today", "Temperature", "BMS"]; // shown open; the rest sit under "More groups"
// Derived field: whole inverter PV power = the three per-MPPT power ids (P-pv-L1 + L2 + L3, 600 to 602).
const PV_IDS = [600, 601, 602];
const PV_KEY = "d.pv";
const DEFAULT_KEYS = ["p.16", PV_KEY, "p.21", "p.23"]; // Battery SOC, PV total power, Load power, Grid power
const DASHES = [undefined, "6 3", "2 3"];
const SNAP_GROUP = "Live snapshot";
// Plant-style fields kept from the first Explorer, so nothing regresses (from the per-inverter Day endpoint, or the plant day series).
const SNAP = [
  { key: "snap.pv", label: "Solar", unit: "W", field: "pv", color: SERIES.SOLAR },
  { key: "snap.load", label: "Consumption", unit: "W", field: "load", color: SERIES.LOAD },
  { key: "snap.grid", label: "Grid (+import, -export)", unit: "W", field: "grid", color: SERIES.GRID_IMPORT },
  { key: "snap.battery", label: "Battery (+discharge)", unit: "W", field: "battery", color: SERIES.BATTERY },
  { key: "snap.soc", label: "State of charge", unit: "%", field: "soc", color: SERIES.SOC },
];

const hm = (t) => { const m = /(\d{1,2}):(\d{2})/.exec(String(t)); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : String(t); };
const dayOf = (t) => { const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(t)); return m ? m[1] : null; };

function enumerate(from, to) {
  const out = [from];
  while (out[out.length - 1] < to && out.length < MAX_DAYS) out.push(shiftDate("day", out[out.length - 1], 1));
  return out;
}
const fmtAxis = (unit) => (v) => {
  if (!isNum(v)) return "";
  if (unit === "W") return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) % 1000 ? 1 : 0)}k` : String(Math.round(v));
  if (unit === "%") return `${Math.round(v)}%`;
  return String(Math.round(v * 10) / 10);
};
export const fmtVal = (v, unit) => {
  if (!isNum(v)) return "n/a";
  if (unit === "W") return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)} kW` : `${Math.round(v)} W`;
  return `${Math.round(v * 100) / 100}${unit ? ` ${unit}` : ""}`;
};

// Series lists -> one dataset keyed by "YYYY-MM-DD HH:mm". defs: [{key}]; paramSeries: server series [{key,points}]; snapDays: [{date, data}].
export function buildExplorerData({ from, to, paramSeries = [], snapDays = [], snapStrings = true }) {
  const multi = from !== to;
  const rows = new Map();
  const put = (k, key, v) => {
    if (!isNum(v)) return;
    const row = rows.get(k) || { k, x: multi ? `${k.slice(5, 10).replace("-", "/")} ${k.slice(11)}` : k.slice(11) };
    row[key] = v;
    rows.set(k, row);
  };
  for (const s of paramSeries) for (const p of s.points || []) put(`${dayOf(p.t) || from} ${hm(p.t)}`, s.key, p.v);
  const strings = new Map();
  for (const d of snapDays) {
    const r = d.data;
    if (!r) continue;
    for (const row of r.series || []) {
      const k = `${d.date} ${hm(row.t)}`;
      put(k, "snap.pv", row.pv ?? row.pvDc);
      put(k, "snap.load", row.load);
      put(k, "snap.grid", isNum(row.grid) || isNum(row.export) ? (row.grid || 0) - (row.export || 0) : null);
      put(k, "snap.battery", row.battery);
      put(k, "snap.soc", row.soc);
    }
    if (snapStrings) (r.strings || []).forEach((s, i) => {
      const key = `snap.str.${s.label || `PV${i + 1}`}`;
      strings.set(key, { key, label: s.label || `PV${i + 1}`, unit: s.unit || "W", group: SNAP_GROUP });
      for (const p of s.series || []) put(`${d.date} ${hm(p.t)}`, key, p.value);
    });
  }
  for (const row of rows.values()) {
    const parts = PV_IDS.map((id) => row[`p.${id}`]).filter(isNum);
    if (parts.length) row[PV_KEY] = parts.reduce((a, b) => a + b, 0);
  }
  return { data: [...rows.values()].sort((a, b) => a.k.localeCompare(b.k)), strings: [...strings.values()] };
}

export function rangeStats(data, keys) {
  return keys.map((key) => {
    const v = data.map((r) => r[key]).filter(isNum);
    return v.length ? { key, n: v.length, min: Math.min(...v), max: Math.max(...v), avg: v.reduce((a, b) => a + b, 0) / v.length, last: v[v.length - 1] } : { key, n: 0, min: null, max: null, avg: null, last: null };
  });
}

function ChartTip({ active, payload, label, series }) {
  if (!active || !payload || !payload.length) return null;
  return (
    <div className="nz-tip" role="presentation">
      <div className="nz-tip__t">{label}</div>
      {payload.filter((p) => isNum(p.value)).map((p) => {
        const s = series.find((x) => x.key === p.dataKey);
        return <div key={p.dataKey} className="nz-tip__r"><span className="nz-tip__dot" style={{ background: p.color || p.stroke }} />{p.name}<b className="nz-num">{fmtVal(p.value, s && s.unit)}</b></div>;
      })}
    </div>
  );
}

// One chart holds at most two units: the first on the left axis, the second on the right.
function UnitChart({ units, series, data }) {
  const [left, right] = units;
  return (
    <section className="nz-card" aria-label={`Explorer chart in ${units.map((u) => u || "no unit").join(" and ")}`}>
      <div className="nz-legend" role="list">
        {series.map((s) => <span key={s.key} role="listitem" className="nz-legend__item" style={{ cursor: "default" }}><span className="nz-legend__sw" style={{ background: s.color }} />{s.label} <span className="nz-muted">{s.unit}</span></span>)}
      </div>
      <div className="nz-chart" role="img" aria-label={`Chart of ${series.map((s) => s.label).join(", ")}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="x" tick={TICK} {...AXIS} minTickGap={40} interval="preserveStartEnd" />
            <YAxis yAxisId="l" tick={TICK} {...AXIS} tickFormatter={fmtAxis(left)} width={44} />
            {right !== undefined ? <YAxis yAxisId="r" orientation="right" tick={TICK} {...AXIS} tickFormatter={fmtAxis(right)} width={44} /> : null}
            <Tooltip content={<ChartTip series={series} />} />
            {series.map((s) => (
              <Line key={s.key} yAxisId={right !== undefined && s.unit === right ? "r" : "l"} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeDasharray={s.dash} strokeWidth={1.6} dot={false} connectNulls isAnimationActive={false} />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function csvOf(data, defs) {
  const head = ["time", ...defs.map((d) => (d.unit ? `${d.label} (${d.unit})` : d.label))].map(csvCell).join(",");
  const body = data.map((r) => [r.k, ...defs.map((d) => (isNum(r[d.key]) ? r[d.key] : ""))].map(csvCell).join(","));
  return [head, ...body].join("\n");
}

function FieldGroup({ g, items, sel, setSel, toggle }) {
  return (
    <div className="nz-fieldgroup" style={{ marginTop: 14 }}>
      <div className="nz-toolbar" style={{ justifyContent: "space-between", marginBottom: 6 }}>
        <p className="nz-caption nz-muted nz-eyebrow" style={{ margin: 0 }}>{g} <span className="nz-num">({items.length})</span></p>
        <div className="nz-row">
          <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setSel([...sel, ...items.map((d) => d.key)])} aria-label={`Select all ${g}`}>Select all</button>
          <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setSel(sel.filter((k) => !items.some((d) => d.key === k)))} aria-label={`Clear ${g}`}>Clear</button>
        </div>
      </div>
      <div className="nz-chips">
        {items.map((c) => {
          const tip = c.id != null ? `${c.raw || c.label}, parameter ${c.id}${c.also && c.also.length ? `, also id ${c.also.join(", ")}` : ""}${c.hasData === false ? ", no data for this inverter" : ""}` : c.derived ? `${c.raw}` : undefined;
          return (
            <button key={c.key} type="button" className="nz-chip nz-chip--stack" aria-pressed={sel.includes(c.key)} onClick={() => toggle(c.key)} title={tip}>
              <span>{c.label}{c.unit ? <span className="nz-chip__unit">{c.unit}</span> : null}</span>
              {c.raw && c.raw !== c.label ? <span className="nz-chip__sub">{c.raw}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ExplorerTab({ labels, sn, plantId, isAdmin = false, model = "" }) {
  const today = dateFor("day");
  const [range, setRange] = useState({ from: today, to: today });
  const [picked, setPicked] = useLocalState(`noah_explorer_sel:${plantId}`, null); // null = defaults
  const [search, setSearch] = useState("");
  const [tick, setTick] = useState(0);
  const days = useMemo(() => enumerate(range.from, range.to), [range]);
  const daysKey = days.join(",");

  const cat = useApi("paramcatalog", { model });
  const params = useMemo(() => (cat.data && Array.isArray(cat.data.params) ? cat.data.params : []), [cat.data]);
  const catalogReady = !cat.loading;
  const catalogEmpty = catalogReady && params.length === 0;

  // Fields: catalog parameters (key p.<id>, the server already merged duplicate label+unit ids), the derived PV total, plus the Live snapshot group.
  const [snapState, setSnapState] = useState({ loading: false, days: [], plantLevel: false, error: null });
  const [showEmpty, setShowEmpty] = useState(false);
  const defsBase = useMemo(() => {
    const list = params.map((p) => ({ key: `p.${p.id}`, id: p.id, label: p.name || p.label, raw: p.label, unit: p.unit || "", group: p.group || p.category, sample: p.sample, also: p.also || [], hasData: p.hasData !== false && p.sample != null }));
    const pv = PV_IDS.map((id) => list.find((d) => d.id === id)).filter(Boolean);
    if (pv.length) list.push({ key: PV_KEY, label: "PV total power", raw: "P-pv-L1 + L2 + L3", unit: "W", group: "Power", also: [], hasData: pv.some((d) => d.hasData), derived: true });
    return [...list, ...SNAP.map((s) => ({ key: s.key, label: s.label, unit: s.unit, group: SNAP_GROUP, color: s.color, also: [], hasData: true }))];
  }, [params]);
  const defaults = useMemo(() => {
    const have = new Set(defsBase.map((d) => d.key));
    const pick = DEFAULT_KEYS.filter((k) => have.has(k));
    if (pick.length) return pick;
    const first = defsBase.filter((d) => d.key.startsWith("p.") && d.hasData).slice(0, 4).map((d) => d.key);
    return first.length ? first : ["snap.pv", "snap.load"];
  }, [defsBase]);
  const known = useMemo(() => new Set([...defsBase.map((d) => d.key), ...snapState.days.flatMap((d) => ((d.data && d.data.strings) || []).map((s, i) => `snap.str.${s.label || `PV${i + 1}`}`))]), [defsBase, snapState.days]);
  const sel = useMemo(() => {
    const base = Array.isArray(picked) ? picked.filter((k) => known.has(k) || k.startsWith("snap.str.")) : defaults;
    return catalogReady ? base : [];
  }, [picked, known, defaults, catalogReady]);
  const wantSnap = sel.some((k) => k.startsWith("snap."));
  // Only the selected ids are requested (the server sends them 20 at a time); the PV total needs its three string ids.
  const ids = useMemo(() => [...new Set([...sel.filter((k) => k.startsWith("p.")).map((k) => Number(k.slice(2))).filter(Number.isFinite), ...(sel.includes(PV_KEY) ? PV_IDS : [])])], [sel]);
  const idsKey = ids.join(",");

  const [pState, setPState] = useState({ loading: false, series: [], error: null, mode: null });
  useEffect(() => {
    if (!sn || !ids.length) { setPState({ loading: false, series: [], error: null, mode: null }); return undefined; }
    let dead = false;
    setPState((s) => ({ ...s, loading: true }));
    const id = setTimeout(() => {
      noahApi("inverterparams", { sn, date: range.from, edate: range.to, ids, model })
        .then((r) => { if (!dead) setPState({ loading: false, series: r.series || [], error: null, mode: r.mode, errs: r.errors || [] }); })
        .catch((e) => { if (!dead) setPState({ loading: false, series: [], error: e, mode: null }); });
    }, 350);
    return () => { dead = true; clearTimeout(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn, idsKey, range.from, range.to, tick]);

  // Live snapshot: per-day inverterenergy, whole-plant day series when Sol-Ark has nothing per inverter.
  const snapKey = wantSnap ? `${sn}|${daysKey}|${tick}` : "";
  useEffect(() => {
    if (!snapKey || !sn) return undefined;
    let dead = false;
    setSnapState((s) => ({ ...s, loading: true }));
    const settle = (action, body) => Promise.allSettled(days.map((date) => noahApi(action, { ...body, date }))).then((res) => res.map((r, i) => ({ date: days[i], data: r.status === "fulfilled" ? r.value : null, error: r.status === "rejected" ? r.reason : null })));
    const hasSeries = (out) => out.some((d) => d.data && (d.data.series || []).some((r) => Object.entries(r).some(([k, v]) => k !== "t" && isNum(v))));
    const finish = (out, plantLevel) => { if (dead) return; const failed = out.filter((d) => d.error); setSnapState({ loading: false, days: out, plantLevel, error: failed.length === out.length && failed.length ? failed[0].error : null }); };
    settle("inverterenergy", { sn, kind: "day", plantId }).then(async (out) => {
      if (dead) return;
      if (!hasSeries(out) && plantId) { const plant = await settle("energy", { plantId, kind: "day" }); if (dead) return; if (hasSeries(plant)) return finish(plant, true); }
      finish(out, false);
    });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapKey]);

  const { data, strings } = useMemo(() => buildExplorerData({ from: range.from, to: range.to, paramSeries: wantSnap || ids.length ? pState.series : [], snapDays: wantSnap ? snapState.days : [] }), [range, pState.series, snapState.days, wantSnap, ids.length]);
  const defs = useMemo(() => [...defsBase, ...strings], [defsBase, strings]);
  // Series the server returned that the catalog did not name (label-keyed) are kept as extra fields in the group they were asked in.
  const extraDefs = useMemo(() => pState.series.filter((s) => s.key.startsWith("x.")).map((s) => ({ key: s.key, label: s.label, unit: s.unit || "", group: "Other" })), [pState.series]);
  const allDefs = useMemo(() => [...defs, ...extraDefs], [defs, extraDefs]);
  const selected = [...sel.map((k) => allDefs.find((d) => d.key === k)).filter(Boolean), ...extraDefs.filter((d) => !sel.includes(d.key))].map((d, i) => ({ ...d, color: d.color || INVERTER_SHADES[i % INVERTER_SHADES.length], dash: d.color ? undefined : DASHES[Math.floor(i / INVERTER_SHADES.length) % DASHES.length] }));
  const withData = selected.filter((s) => data.some((r) => isNum(r[s.key])));
  const units = [...new Set(withData.map((s) => s.unit))];
  const charts = [];
  for (let i = 0; i < units.length; i += 2) { const u = units.slice(i, i + 2); charts.push({ units: u, series: withData.filter((s) => u.includes(s.unit)) }); }
  const stats = useMemo(() => rangeStats(data, withData.map((s) => s.key)), [data, withData]);

  const setSel = (keys) => setPicked([...new Set(keys)].slice(0, MAX_SEL));
  const toggle = (k) => setSel(sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k]);
  const q = search.trim().toLowerCase();
  const matches = (d) => !q || d.label.toLowerCase().includes(q) || String(d.raw || "").toLowerCase().includes(q) || String(d.id ?? "") === q || (d.also || []).some((x) => String(x) === q) || d.group.toLowerCase().includes(q) || String(d.unit).toLowerCase() === q;
  const visible = (d) => matches(d) && (showEmpty || d.hasData !== false || sel.includes(d.key));
  const groupNames = [...new Set(allDefs.map((d) => d.group))];
  const shownGroups = groupNames.map((g) => ({ g, items: allDefs.filter((d) => d.group === g && visible(d)) })).filter((x) => x.items.length);
  const hiddenEmpty = allDefs.filter((d) => matches(d) && d.hasData === false && !sel.includes(d.key)).length;
  const primary = shownGroups.filter((x) => PRIMARY_GROUPS.includes(x.g));
  const more = shownGroups.filter((x) => !primary.includes(x));

  const clamp = (r) => {
    let { from, to } = r;
    if (to > today) to = today;
    if (from > to) from = to;
    const span = enumerate(from, to);
    if (span[span.length - 1] < to) to = span[span.length - 1];
    return { from, to };
  };
  const setFrom = (v) => v && setRange((r) => clamp({ from: v, to: r.to < v ? v : r.to }));
  const setTo = (v) => v && setRange((r) => clamp({ from: r.from > v ? v : r.from, to: v }));
  const page = (dir) => setRange((r) => { const n = days.length; const to = shiftDate("day", r.to, dir * n); return to > today ? r : { from: shiftDate("day", r.from, dir * n), to }; });
  const atEnd = range.to >= today;
  const busy = pState.loading || snapState.loading;
  const exportCsv = () => downloadText(`noah-explorer-${sn}-${range.from}${range.to !== range.from ? `-${range.to}` : ""}.csv`, csvOf(data, withData), "text/csv");

  return (
    <div className="nz-stack">
      <div className="nz-toolbar">
        <div className="nz-pager nz-pager--range" role="group" aria-label="Date range">
          <button type="button" className="nz-iconbtn nz-iconbtn--bordered" onClick={() => page(-1)} aria-label="Earlier range"><Icon name="back" /></button>
          <label className="nz-sr" htmlFor="x-from">From</label>
          <input id="x-from" type="date" className="nz-input nz-daterange__in" value={range.from} max={range.to} onChange={(e) => setFrom(e.target.value)} />
          <span className="nz-muted nz-pager__to" aria-hidden="true">to</span>
          <label className="nz-sr" htmlFor="x-to">To</label>
          <input id="x-to" type="date" className="nz-input nz-daterange__in" value={range.to} min={range.from} max={today} onChange={(e) => setTo(e.target.value)} />
          <button type="button" className="nz-iconbtn nz-iconbtn--bordered" onClick={() => page(1)} disabled={atEnd} aria-label="Later range"><Icon name="next" /></button>
        </div>
        <span className="nz-small nz-muted">{days.length} day{days.length > 1 ? "s" : ""}, up to {MAX_DAYS}. {labels[sn] || ""}</span>
      </div>

      {catalogEmpty ? (
        <p className="nz-note nz-note--info" role="status"><Icon name="alert" size={18} /><span>{isAdmin ? "Parameter list is empty. Run Scan inverter parameters in Admin (Settings, Admin tools). Until then only the Live snapshot fields are available." : "Parameter list not loaded yet. Only the Live snapshot fields are available for now."}</span></p>
      ) : null}
      {cat.error && !params.length ? <ErrorNote error={cat.error} onRetry={cat.refresh} /> : null}

      <section className="nz-card" aria-label="Fields to chart">
        <div className="nz-card__head">
          <h3 className="nz-card__title">Fields</h3>
          <span className="nz-small nz-muted">{sel.length} of {MAX_SEL} selected</span>
        </div>
        <label className="nz-sr" htmlFor="x-search">Search fields</label>
        <input id="x-search" type="search" className="nz-input" placeholder="Search by name, id or unit" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" spellCheck={false} />
        {cat.loading ? <div style={{ marginTop: 12 }}><Skel h={72} /></div> : null}
        {!cat.loading && !shownGroups.length ? <p className="nz-small nz-muted" style={{ marginTop: 12 }}>No field matches "{search}".</p> : null}
        {primary.map((x) => <FieldGroup key={x.g} {...x} sel={sel} setSel={setSel} toggle={toggle} />)}
        {more.length ? (
          <details className="nz-more" open={Boolean(q)} style={{ marginTop: 14 }}>
            <summary className="nz-small nz-muted" style={{ cursor: "pointer", minHeight: "var(--nz-tap)", display: "flex", alignItems: "center" }}>More groups ({more.map((x) => x.g).join(", ")})</summary>
            {more.map((x) => <FieldGroup key={x.g} {...x} sel={sel} setSel={setSel} toggle={toggle} />)}
          </details>
        ) : null}
        <div className="nz-row" style={{ marginTop: 14 }}>
          <button type="button" className="nz-chip" aria-pressed={showEmpty} onClick={() => setShowEmpty((v) => !v)}>Show parameters with no data{hiddenEmpty && !showEmpty ? ` (${hiddenEmpty})` : ""}</button>
        </div>
        <div className="nz-row" style={{ marginTop: 14 }}>
          <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setPicked([])} disabled={!sel.length}>Clear all</button>
          <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setPicked(null)}>Reset to defaults</button>
        </div>
      </section>

      {snapState.plantLevel && wantSnap ? <p className="nz-note nz-note--info"><Icon name="alert" size={18} /><span>Live snapshot fields are the whole-plant day series here: Sol-Ark returned no per-inverter readings for {labels[sn] || "this inverter"}.</span></p> : null}
      {pState.error ? <ErrorNote error={pState.error} onRetry={() => setTick((t) => t + 1)} /> : null}
      {snapState.error && wantSnap ? <ErrorNote error={snapState.error} onRetry={() => setTick((t) => t + 1)} /> : null}

      {busy && !data.length ? <section className="nz-card"><Skel h={260} /></section>
        : !sel.length ? <section className="nz-card"><EmptyState icon="chart" title="Pick a field">Choose one or more fields above to chart them.</EmptyState></section>
        : !charts.length && !busy && !pState.error ? <section className="nz-card"><EmptyState icon="chart" title="No data from Sol-Ark for this">Sol-Ark returned no readings for the selected fields on the chosen days. Try another range, inverter or field.</EmptyState></section>
        : (
          <>
            {units.length > 2 ? <p className="nz-caption nz-muted">A chart holds two units, so {charts.length} charts are shown.</p> : null}
            {charts.map((c) => <UnitChart key={c.units.join("|")} units={c.units} series={c.series} data={data} />)}
            {withData.length ? (
              <section className="nz-card" aria-label="Value ranges">
                <div className="nz-card__head">
                  <h3 className="nz-card__title">Value ranges</h3>
                  <button type="button" className="nz-btn nz-btn--secondary" onClick={exportCsv}><Icon name="download" size={16} />Download CSV</button>
                </div>
                <div className="nz-table-wrap">
                  <table className="nz-table">
                    <thead><tr><th scope="col">Field</th><th scope="col" className="is-num">Min</th><th scope="col" className="is-num">Average</th><th scope="col" className="is-num">Max</th><th scope="col" className="is-num">Last</th></tr></thead>
                    <tbody>
                      {withData.map((s, i) => (
                        <tr key={s.key}>
                          <td><span className="nz-legend__sw" style={{ background: s.color, display: "inline-block", marginRight: 8 }} />{s.label}</td>
                          <td className="is-num">{fmtVal(stats[i].min, s.unit)}</td><td className="is-num">{fmtVal(stats[i].avg, s.unit)}</td><td className="is-num">{fmtVal(stats[i].max, s.unit)}</td><td className="is-num">{fmtVal(stats[i].last, s.unit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </>
        )}
    </div>
  );
}
