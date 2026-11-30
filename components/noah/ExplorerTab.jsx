import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { noahApi } from "@/lib/noah/api";
import { dateFor, isNum, shiftDate } from "@/lib/noah/format";
import { SERIES, inverterColor } from "./tokens";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { Icon } from "./Icon";

const TICK = { fill: "currentColor", fontSize: 12 };
const AXIS = { stroke: "var(--nz-border)" };
const NAMES = { pv: "Solar", load: "Consumption", grid: "Grid import", export: "Grid export", battery: "Battery", soc: "State of charge" };
const BASE_COLOR = { pv: SERIES.SOLAR, load: SERIES.LOAD, grid: SERIES.GRID_IMPORT, export: SERIES.GRID_EXPORT, battery: SERIES.BATTERY, soc: SERIES.SOC };
const MAX_DAYS = 7;
const tkey = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t)); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : String(t); };
// Unit from the field name when it clearly says one; otherwise the series' own unit (W for a day).
const unitOf = (key, base) => (key === "soc" || /(^|[._])soc$|percent|pct/i.test(key) ? "%" : /volt|(^|[._])v$/i.test(key) ? "V" : /amp|current|(^|[._])a$/i.test(key) ? "A" : /temp/i.test(key) ? "\u00B0C" : /freq|hz/i.test(key) ? "Hz" : base);
const humanize = (k) => String(k).replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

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
const fmtVal = (v, unit) => {
  if (!isNum(v)) return "n/a";
  if (unit === "W") return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)} kW` : `${Math.round(v)} W`;
  return `${Math.round(v * 100) / 100}${unit ? ` ${unit}` : ""}`;
};

// Turn the loaded days into one dataset plus a catalog of every numeric field that came back.
export function buildExplorer(days) {
  const multi = days.length > 1;
  const data = [];
  const catalog = new Map();
  const add = (key, label, unit, group) => { if (!catalog.has(key)) catalog.set(key, { key, label, unit, group }); };
  for (const d of days) {
    const r = d.data;
    if (!r) continue;
    const unit = r.unit || "W";
    const rows = new Map();
    const put = (key, label, u, group, series, pick) => {
      for (const s of series || []) {
        const v = pick(s);
        if (!isNum(v)) continue;
        const k = tkey(s.t ?? s.time ?? s.label);
        const row = rows.get(k) || { x: multi ? `${d.date.slice(5).replace("-", "/")} ${k}` : k, _k: k };
        row[key] = v;
        rows.set(k, row);
      }
      if ((series || []).some((s) => isNum(pick(s)))) add(key, label, u, group);
    };
    const keys = new Set();
    for (const s of r.series || []) for (const [k, v] of Object.entries(s)) if (k !== "t" && isNum(v)) keys.add(k);
    for (const k of keys) put(k, NAMES[k] || humanize(k), unitOf(k, unit), "Power and energy", r.series, (s) => s[k]);
    for (const [sec, b] of Object.entries(r.breakdown || {})) {
      const bk = new Set();
      for (const s of (b && b.series) || []) for (const [k, v] of Object.entries(s)) if (k !== "t" && isNum(v)) bk.add(k);
      for (const k of bk) if (!keys.has(k)) put(`${sec}.${k}`, `${humanize(sec)} ${(NAMES[k] || humanize(k)).toLowerCase()}`, unitOf(k, unit), "By section", b.series, (s) => s[k]);
    }
    (r.strings || []).forEach((s, i) => put(`str.${s.label || i}`, s.label || `PV${i + 1}`, s.unit || unit, "PV strings", (s.series || []).map((x) => ({ t: x.t, v: x.value })), (x) => x.v));
    data.push(...[...rows.values()].sort((a, b) => a._k.localeCompare(b._k)));
  }
  return { data, catalog: [...catalog.values()] };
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
    <section className="nz-card" aria-label={`Explorer chart in ${units.join(" and ")}`}>
      <div className="nz-legend" role="list">
        {series.map((s) => <span key={s.key} role="listitem" className="nz-legend__item" style={{ cursor: "default" }}><span className="nz-legend__sw" style={{ background: s.color }} />{s.label} <span className="nz-muted">{s.unit}</span></span>)}
      </div>
      <div className="nz-chart" role="img" aria-label={`Chart of ${series.map((s) => s.label).join(", ")}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="x" tick={TICK} {...AXIS} minTickGap={40} interval="preserveStartEnd" />
            <YAxis yAxisId="l" tick={TICK} {...AXIS} tickFormatter={fmtAxis(left)} width={44} />
            {right ? <YAxis yAxisId="r" orientation="right" tick={TICK} {...AXIS} tickFormatter={fmtAxis(right)} width={44} /> : null}
            <Tooltip content={<ChartTip series={series} />} />
            {series.map((s) => (
              <Line key={s.key} yAxisId={s.unit === right ? "r" : "l"} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={1.6} dot={false} connectNulls isAnimationActive={false} />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

export function ExplorerTab({ labels, sn, plantId }) {
  const today = dateFor("day");
  const [range, setRange] = useState({ from: today, to: today });
  const [picked, setPicked] = useState(null); // null = defaults
  const [state, setState] = useState({ loading: true, days: [], error: null });
  const [tick, setTick] = useState(0);
  const days = useMemo(() => enumerate(range.from, range.to), [range]);
  const daysKey = days.join(",");

  useEffect(() => {
    if (!sn) return undefined;
    let dead = false;
    setState((s) => ({ ...s, loading: true }));
    const finish = (out, plantLevel) => {
      const failed = out.filter((d) => d.error);
      setState({ loading: false, days: out, plantLevel, error: failed.length === out.length ? failed[0].error : null, partial: failed.length && failed.length < out.length ? failed.length : 0 });
    };
    const settle = (action, body) => Promise.allSettled(days.map((date) => noahApi(action, { ...body, date }))).then((res) => res.map((r, i) => ({ date: days[i], data: r.status === "fulfilled" ? r.value : null, error: r.status === "rejected" ? r.reason : null })));
    const hasSeries = (out) => out.some((d) => d.data && (d.data.series || []).some((r) => Object.entries(r).some(([k, v]) => k !== "t" && isNum(v))));
    settle("inverterenergy", { sn, kind: "day" }).then(async (out) => {
      if (dead) return;
      // Sol-Ark answers no per-inverter history yet (sweep 2026-11-30): show the plant day series instead of a blank screen.
      if (!hasSeries(out) && plantId) {
        const plant = await settle("energy", { plantId, kind: "day" });
        if (dead) return;
        if (hasSeries(plant)) return finish(plant, true);
      }
      finish(out, false);
    });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sn, daysKey, tick]);

  const { data, catalog } = useMemo(() => buildExplorer(state.days), [state.days]);
  const keys = catalog.map((c) => c.key);
  const defaults = ["pv", "load"].filter((k) => keys.includes(k));
  const active = (picked ? picked.filter((k) => keys.includes(k)) : defaults.length ? defaults : keys.slice(0, 2));
  const toggle = (k) => setPicked(active.includes(k) ? active.filter((x) => x !== k) : [...active, k]);

  const sel = active.map((k) => catalog.find((c) => c.key === k)).map((c, i) => ({ ...c, color: BASE_COLOR[c.key] || inverterColor(keys.indexOf(c.key)) }));
  const units = [...new Set(sel.map((s) => s.unit))];
  const charts = [];
  for (let i = 0; i < units.length; i += 2) {
    const u = units.slice(i, i + 2);
    charts.push({ units: u, series: sel.filter((s) => u.includes(s.unit)) });
  }
  const groups = [...new Set(catalog.map((c) => c.group))];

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

      {state.loading && !state.days.length ? <section className="nz-card"><Skel h={260} /></section>
        : state.error ? <ErrorNote error={state.error} onRetry={() => setTick((t) => t + 1)} />
        : !catalog.length ? <section className="nz-card"><EmptyState icon="chart" title="No data from Sol-Ark for this">Sol-Ark returned no readings for this inverter in the chosen days. Try another range or inverter.</EmptyState></section>
        : (
          <>
            {state.plantLevel ? <p className="nz-note nz-note--info"><Icon name="alert" size={18} /><span>Plant level: per-inverter history is not available from Sol-Ark, so these are the whole-plant day series, not {labels[sn] || "the selected inverter"}.</span></p> : null}
            {state.partial ? <p className="nz-note nz-note--warn"><Icon name="alert" size={18} /><span>{state.partial} day{state.partial > 1 ? "s" : ""} could not be loaded and {state.partial > 1 ? "are" : "is"} missing from the chart.</span></p> : null}
            <section className="nz-card" aria-label="Fields to chart">
              <div className="nz-card__head">
                <h3 className="nz-card__title">Fields</h3>
                <div className="nz-row">
                  <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setPicked(keys)}>Select all</button>
                  <button type="button" className="nz-btn nz-btn--ghost" onClick={() => setPicked([])}>Clear</button>
                </div>
              </div>
              {groups.map((g) => (
                <div key={g} className="nz-fieldgroup">
                  <p className="nz-caption nz-muted nz-eyebrow">{g}</p>
                  <div className="nz-chips">
                    {catalog.filter((c) => c.group === g).map((c) => (
                      <button key={c.key} type="button" className="nz-chip" aria-pressed={active.includes(c.key)} onClick={() => toggle(c.key)}>{c.label}<span className="nz-chip__unit">{c.unit}</span></button>
                    ))}
                  </div>
                </div>
              ))}
              {units.length > 2 ? <p className="nz-caption nz-muted">A chart holds two units, so {charts.length} charts are shown.</p> : null}
            </section>
            {!charts.length ? <section className="nz-card"><EmptyState icon="chart" title="Pick a field">Choose one or more fields above to chart them.</EmptyState></section>
              : charts.map((c) => <UnitChart key={c.units.join("|")} units={c.units} series={c.series} data={data} />)}
          </>
        )}
    </div>
  );
}
