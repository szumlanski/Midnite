import { useState } from "react";
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine } from "recharts";
import { SERIES } from "./tokens";
import { isNum } from "@/lib/noah/format";

const TICK = { fill: "currentColor", fontSize: 12 };
const AXIS = { stroke: "var(--nz-border)" };

const axisPower = (v) => (Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(Math.abs(v) % 1000 ? 1 : 0)}k` : String(Math.abs(v)));
const axisKwh = (v) => String(Math.abs(Math.round(v * 10) / 10));

function Tip({ active, payload, label, unit }) {
  if (!active || !payload || !payload.length) return null;
  const rows = payload.filter((p) => isNum(p.value));
  return (
    <div className="nz-tip" role="presentation">
      <div className="nz-tip__t">{label}</div>
      {rows.map((p) => {
        const v = p.dataKey === "soc" ? `${Math.round(p.value)}%`
          : unit === "W" ? (Math.abs(p.value) >= 1000 ? `${(Math.abs(p.value) / 1000).toFixed(2)} kW` : `${Math.round(Math.abs(p.value))} W`)
          : `${(Math.round(Math.abs(p.value) * 10) / 10)} kWh`;
        return <div key={p.dataKey} className="nz-tip__r"><span className="nz-tip__dot" style={{ background: p.color || p.stroke || p.fill }} />{p.name}<b className="nz-num">{v}</b></div>;
      })}
    </div>
  );
}

const DAY_SERIES = [
  { id: "pv", name: "Solar", color: SERIES.SOLAR },
  { id: "loadNeg", name: "Consumption", color: SERIES.LOAD },
  { id: "gridNet", name: "Grid", color: SERIES.GRID_IMPORT },
  { id: "battery", name: "Battery", color: SERIES.BATTERY },
  { id: "soc", name: "SOC", color: SERIES.SOC },
];

export function EnergyChart({ kind, series, unit }) {
  const [hidden, setHidden] = useState([]);
  const rows = series || [];
  const toggle = (id) => setHidden((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));
  const shown = (id) => !hidden.includes(id);
  const common = { margin: { top: 8, right: 8, bottom: 0, left: 0 } };

  if (kind === "day") {
    const data = rows.map((r) => ({
      t: r.t, pv: r.pv ?? null, loadNeg: isNum(r.load) ? -r.load : null,
      gridNet: isNum(r.grid) || isNum(r.export) ? (r.grid || 0) - (r.export || 0) : null,
      battery: r.battery ?? null, soc: r.soc ?? null,
    }));
    const hasSoc = data.some((d) => isNum(d.soc) && d.soc > 0);
    const present = DAY_SERIES.filter((s) => (s.id !== "soc" || hasSoc) && data.some((d) => isNum(d[s.id])));
    return (
      <div>
        <Legend items={present} hidden={hidden} onToggle={toggle} />
        <div className="nz-chart" role="img" aria-label="Day chart: solar above zero, consumption below zero, with grid, battery and state of charge lines.">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} {...common}>
              <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="t" tick={TICK} {...AXIS} minTickGap={36} interval="preserveStartEnd" />
              <YAxis yAxisId="p" tick={TICK} {...AXIS} tickFormatter={axisPower} width={40} />
              {hasSoc && shown("soc") ? <YAxis yAxisId="s" orientation="right" domain={[0, 100]} tick={TICK} {...AXIS} tickFormatter={(v) => `${v}%`} width={42} /> : null}
              <ReferenceLine yAxisId="p" y={0} stroke="var(--nz-faint)" />
              <Tooltip content={<Tip unit={unit} />} />
              {shown("pv") && <Area yAxisId="p" type="monotone" dataKey="pv" name="Solar" stroke={SERIES.SOLAR} fill={SERIES.SOLAR} fillOpacity={0.35} strokeWidth={1.5} dot={false} isAnimationActive={false} />}
              {shown("loadNeg") && <Area yAxisId="p" type="monotone" dataKey="loadNeg" name="Consumption" stroke={SERIES.LOAD} fill={SERIES.LOAD} fillOpacity={0.3} strokeWidth={1.5} dot={false} isAnimationActive={false} />}
              {shown("gridNet") && <Line yAxisId="p" type="monotone" dataKey="gridNet" name="Grid" stroke={SERIES.GRID_IMPORT} strokeWidth={1.6} dot={false} isAnimationActive={false} />}
              {shown("battery") && <Line yAxisId="p" type="monotone" dataKey="battery" name="Battery" stroke={SERIES.BATTERY} strokeWidth={1.6} dot={false} isAnimationActive={false} />}
              {hasSoc && shown("soc") && <Line yAxisId="s" type="monotone" dataKey="soc" name="SOC" stroke={SERIES.SOC} strokeWidth={1.6} strokeDasharray="4 3" dot={false} isAnimationActive={false} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  // Month / Year: ONE shared stackId + stackOffset="sign" keeps up and down bars flush over zero.
  const data = rows.map((r) => ({ t: r.t, pv: r.pv || 0, loadNeg: -(r.load || 0) }));
  const items = [{ id: "pv", name: "Solar", color: SERIES.SOLAR }, { id: "loadNeg", name: "Consumption", color: SERIES.LOAD }];
  return (
    <div>
      <Legend items={items} hidden={hidden} onToggle={toggle} />
      <div className="nz-chart" role="img" aria-label={`${kind === "year" ? "Year" : "Month"} chart: solar production above zero, consumption below zero.`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} stackOffset="sign" barCategoryGap="20%" {...common}>
            <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" tick={TICK} {...AXIS} interval={kind === "month" ? "preserveStartEnd" : 0} minTickGap={8} />
            <YAxis tick={TICK} {...AXIS} tickFormatter={axisKwh} width={40} />
            <ReferenceLine y={0} stroke="var(--nz-faint)" />
            <Tooltip cursor={false} content={<Tip unit={unit || "kWh"} />} />
            {shown("pv") && <Bar dataKey="pv" name="Solar" stackId="a" fill={SERIES.SOLAR} maxBarSize={kind === "year" ? 44 : 22} activeBar={false} isAnimationActive={false} />}
            {shown("loadNeg") && <Bar dataKey="loadNeg" name="Consumption" stackId="a" fill={SERIES.LOAD} maxBarSize={kind === "year" ? 44 : 22} activeBar={false} isAnimationActive={false} />}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function Legend({ items, hidden, onToggle }) {
  return (
    <div className="nz-legend" role="group" aria-label="Series">
      {items.map((s) => (
        <button key={s.id} type="button" className="nz-legend__item" aria-pressed={!hidden.includes(s.id)} onClick={() => onToggle(s.id)}>
          <span className="nz-legend__sw" style={{ background: s.color }} />{s.name}
        </button>
      ))}
    </div>
  );
}
