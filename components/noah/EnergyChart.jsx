import { useState } from "react";
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine } from "recharts";
import { SERIES, inverterColor } from "./tokens";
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
        const v = p.dataKey === "soc" || p.dataKey === "hubSoc" ? `${Math.round(p.value)}%`
          : unit === "W" ? (Math.abs(p.value) >= 1000 ? `${(Math.abs(p.value) / 1000).toFixed(2)} kW` : `${Math.round(Math.abs(p.value))} W`)
          : `${(Math.round(Math.abs(p.value) * 10) / 10)} kWh`;
        return <div key={p.dataKey} className="nz-tip__r"><span className="nz-tip__dot" style={{ background: p.color || p.stroke || p.fill }} />{p.name}<b className="nz-num">{v}</b></div>;
      })}
    </div>
  );
}

const DAY_SERIES = [
  { id: "pvDc", name: "Solar", color: SERIES.SOLAR },
  { id: "micro", name: "Micro inverter", color: SERIES.MICRO },
  { id: "loadNeg", name: "Consumption", color: SERIES.LOAD },
  { id: "gridNet", name: "Grid", color: SERIES.GRID_IMPORT },
  { id: "battery", name: "Battery", color: SERIES.BATTERY },
  { id: "ext", name: "External chargers (est.)", color: SERIES.EXT },
  { id: "hubSoc", name: "SOC (Comm Hub)", color: SERIES.SOC },
  { id: "soc", name: "SOC", color: SERIES.SOC },
];
// With a Comm Hub, its SOC is the solid line and the inverter's own SOC is dotted.
const socName = (hasHub) => (hasHub ? "SOC (inverter)" : "SOC");
const INV_SOC_DASH = "1 4";

// Strings skip coral (low battery) and blue (load): teal, brass, olive, slate.
const STRING_IDX = [0, 2, 4, 5];
const tkey = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t)); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : String(t); };

// strings = [{label, series:[{t,value}]}] for exactly one selected inverter (day only): the production area is
// replaced by one stacked area per PV string. Falls back to the single Solar area when no string has data.
export function EnergyChart({ kind, series, unit, strings, perInv }) {
  const [hidden, setHidden] = useState([]);
  const rows = series || [];
  const toggle = (id) => setHidden((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));
  const shown = (id) => !hidden.includes(id);
  const common = { margin: { top: 8, right: 8, bottom: 0, left: 0 } };

  if (kind === "day" && perInv && perInv.length > 1 && perInv.some((p) => (p.series || []).length)) {
    return <InvDay perInv={perInv} rows={rows} hidden={hidden} onToggle={toggle} common={common} />;
  }

  if (kind === "day") {
    const strs = (strings || []).filter((s) => (s.series || []).some((x) => isNum(x.value))).map((s, i) => ({ id: `s${i}`, name: s.label || `PV${i + 1}`, color: inverterColor(STRING_IDX[i % STRING_IDX.length]), by: new Map((s.series || []).map((x) => [tkey(x.t), x.value])) }));
    const data = rows.map((r) => ({
      ...Object.fromEntries(strs.map((s) => [s.id, s.by.has(tkey(r.t)) ? s.by.get(tkey(r.t)) : null])),
      t: r.t, pvDc: r.pvDc ?? r.pv ?? null, micro: r.micro ?? null, loadNeg: isNum(r.load) ? -r.load : null,
      gridNet: isNum(r.grid) || isNum(r.export) ? (r.grid || 0) - (r.export || 0) : null,
      battery: r.battery ?? null, soc: r.soc ?? null, hubSoc: isNum(r.hubSoc) ? r.hubSoc : null, ext: isNum(r.extW) && r.extW > 0 ? r.extW : null,
    }));
    const hasHubSoc = data.some((d) => isNum(d.hubSoc) && d.hubSoc > 0);
    const hasSoc = data.some((d) => isNum(d.soc) && d.soc > 0) || hasHubSoc;
    const present = [
      ...(strs.length ? strs.map((s) => ({ id: s.id, name: s.name, color: s.color })) : []),
      ...DAY_SERIES.filter((s) => (!strs.length || s.id !== "pvDc") && data.some((d) => isNum(d[s.id]) && (s.id !== "micro" || d.micro > 0) && ((s.id !== "soc" && s.id !== "hubSoc") || d[s.id] > 0))).map((s) => (s.id === "soc" ? { ...s, name: socName(hasHubSoc) } : s)),
    ];
    return (
      <div>
        <Legend items={present} hidden={hidden} onToggle={toggle} />
        <div className="nz-chart" role="img" aria-label={`Day chart: ${strs.length ? "solar by PV string" : "solar"} above zero, consumption below zero, with grid, battery and state of charge lines.`}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} {...common}>
              <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="t" tick={TICK} {...AXIS} minTickGap={36} interval="preserveStartEnd" />
              <YAxis yAxisId="p" tick={TICK} {...AXIS} tickFormatter={axisPower} width={40} />
              {hasSoc && shown("soc") ? <YAxis yAxisId="s" orientation="right" domain={[0, 100]} tick={TICK} {...AXIS} tickFormatter={(v) => `${v}%`} width={42} /> : null}
              <ReferenceLine yAxisId="p" y={0} stroke="var(--nz-faint)" />
              <Tooltip content={<Tip unit={unit} />} />
              {strs.map((s) => shown(s.id) && <Area key={s.id} yAxisId="p" type="monotone" stackId="pv" dataKey={s.id} name={s.name} stroke={s.color} fill={s.color} fillOpacity={0.5} strokeWidth={1.2} dot={false} isAnimationActive={false} />)}
              {!strs.length && shown("pvDc") && <Area yAxisId="p" type="monotone" stackId="pv" dataKey="pvDc" name="Solar" stroke={SERIES.SOLAR} fill={SERIES.SOLAR} fillOpacity={0.35} strokeWidth={1.5} dot={false} isAnimationActive={false} />}
              {shown("micro") && <Area yAxisId="p" type="monotone" stackId="pv" dataKey="micro" name="Micro inverter" stroke={SERIES.MICRO} fill={SERIES.MICRO} fillOpacity={0.45} strokeWidth={1.2} dot={false} isAnimationActive={false} />}
              {shown("ext") && data.some((d) => isNum(d.ext)) && <Area yAxisId="p" type="monotone" stackId="pv" dataKey="ext" name="External chargers (est.)" stroke={SERIES.EXT} fill={SERIES.EXT} fillOpacity={0.5} strokeWidth={1.2} dot={false} isAnimationActive={false} />}
              {shown("loadNeg") && <Area yAxisId="p" type="monotone" dataKey="loadNeg" name="Consumption" stroke={SERIES.LOAD} fill={SERIES.LOAD} fillOpacity={0.3} strokeWidth={1.5} dot={false} isAnimationActive={false} />}
              {shown("gridNet") && <Line yAxisId="p" type="monotone" dataKey="gridNet" name="Grid" stroke={SERIES.GRID_IMPORT} strokeWidth={1.6} dot={false} isAnimationActive={false} />}
              {shown("battery") && <Line yAxisId="p" type="monotone" dataKey="battery" name="Battery" stroke={SERIES.BATTERY} strokeWidth={1.6} dot={false} isAnimationActive={false} />}
              {hasHubSoc && shown("hubSoc") && <Line yAxisId="s" type="monotone" dataKey="hubSoc" name="SOC (Comm Hub)" stroke={SERIES.SOC} strokeWidth={2} dot={false} isAnimationActive={false} />}
              {hasSoc && shown("soc") && <Line yAxisId="s" type="monotone" dataKey="soc" name={socName(hasHubSoc)} stroke={SERIES.SOC} strokeWidth={hasHubSoc ? 1.8 : 1.6} strokeDasharray={hasHubSoc ? INV_SOC_DASH : "4 3"} strokeLinecap={hasHubSoc ? "round" : undefined} dot={false} isAnimationActive={false} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  // Month / Year: ONE shared stackId + stackOffset="sign" keeps up and down bars flush over zero.
  const data = rows.map((r) => ({ t: r.t, pvDc: r.pvDc ?? r.pv ?? 0, micro: r.micro || 0, loadNeg: -(r.load || 0) }));
  const items = [{ id: "pvDc", name: "Solar", color: SERIES.SOLAR }, ...(data.some((d) => d.micro > 0) ? [{ id: "micro", name: "Micro inverter", color: SERIES.MICRO }] : []), { id: "loadNeg", name: "Consumption", color: SERIES.LOAD }];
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
            {shown("pvDc") && <Bar dataKey="pvDc" name="Solar" stackId="a" fill={SERIES.SOLAR} maxBarSize={kind === "year" ? 44 : 22} activeBar={false} isAnimationActive={false} />}
            {items.some((i) => i.id === "micro") && shown("micro") && <Bar dataKey="micro" name="Micro inverter" stackId="a" fill={SERIES.MICRO} maxBarSize={kind === "year" ? 44 : 22} activeBar={false} isAnimationActive={false} />}
            {shown("loadNeg") && <Bar dataKey="loadNeg" name="Consumption" stackId="a" fill={SERIES.LOAD} maxBarSize={kind === "year" ? 44 : 22} activeBar={false} isAnimationActive={false} />}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

const fmtW = (w) => (!isNum(w) ? "n/a" : Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`);

// Several inverters on the Day tab: production stacks above zero, consumption below, one shade per inverter
// (tokens INVERTER_SHADES, indexed by the inverter's position in the plant). Grid and battery are plant-selection lines.
function InvDay({ perInv, rows, hidden, onToggle, common }) {
  const inv = perInv.map((p, i) => ({ ...p, k: `i${i}`, by: new Map((p.series || []).map((r) => [tkey(r.t), r])) }));
  const data = rows.map((r) => {
    const key = tkey(r.t);
    const o = { t: r.t, micro: isNum(r.micro) && r.micro > 0 ? r.micro : null, gridNet: isNum(r.grid) || isNum(r.export) ? (r.grid || 0) - (r.export || 0) : null, battery: r.battery ?? null, soc: r.soc ?? null, hubSoc: isNum(r.hubSoc) ? r.hubSoc : null, ext: isNum(r.extW) && r.extW > 0 ? r.extW : null };
    for (const p of inv) { const q = p.by.get(key); const dc = q ? (isNum(q.pvDc) ? q.pvDc : q.pv) : null; o[`pv_${p.k}`] = isNum(dc) ? dc : null; o[`ld_${p.k}`] = q && isNum(q.load) ? -q.load : null; }
    return o;
  });
  const shown = (id) => !hidden.includes(id);
  const hasHubSoc = data.some((d) => isNum(d.hubSoc) && d.hubSoc > 0);
  const hasSoc = data.some((d) => isNum(d.soc) && d.soc > 0) || hasHubSoc;
  const hasMicro = data.some((d) => isNum(d.micro));
  const hasExt = data.some((d) => isNum(d.ext));
  const items = [
    ...inv.map((p) => ({ id: `inv:${p.sn}`, name: p.name, color: p.color })),
    ...(hasMicro ? [{ id: "micro", name: "Micro inverter", color: SERIES.MICRO }] : []),
    ...(data.some((d) => isNum(d.gridNet)) ? [{ id: "gridNet", name: "Grid", color: SERIES.GRID_IMPORT }] : []),
    ...(data.some((d) => isNum(d.battery)) ? [{ id: "battery", name: "Battery", color: SERIES.BATTERY }] : []),
    ...(hasExt ? [{ id: "ext", name: "External chargers (est.)", color: SERIES.EXT }] : []),
    ...(hasHubSoc ? [{ id: "hubSoc", name: "SOC (Comm Hub)", color: SERIES.SOC }] : []),
    ...(data.some((d) => isNum(d.soc) && d.soc > 0) ? [{ id: "soc", name: socName(hasHubSoc), color: SERIES.SOC }] : []),
  ];
  const live = inv.filter((p) => shown(`inv:${p.sn}`));
  return (
    <div>
      <Legend items={items} hidden={hidden} onToggle={onToggle} />
      <div className="nz-chart" role="img" aria-label={`Day chart: solar by inverter above zero, consumption by inverter below zero, with grid, battery and state of charge lines. Inverters: ${inv.map((p) => p.name).join(", ")}.`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} {...common}>
            <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" tick={TICK} {...AXIS} minTickGap={36} interval="preserveStartEnd" />
            <YAxis yAxisId="p" tick={TICK} {...AXIS} tickFormatter={axisPower} width={40} />
            {hasSoc && shown("soc") ? <YAxis yAxisId="s" orientation="right" domain={[0, 100]} tick={TICK} {...AXIS} tickFormatter={(v) => `${v}%`} width={42} /> : null}
            <ReferenceLine yAxisId="p" y={0} stroke="var(--nz-faint)" />
            <Tooltip content={<InvTip inv={live} hasMicro={hasMicro && shown("micro")} hasHub={hasHubSoc} />} />
            {live.map((p) => <Area key={`pv${p.k}`} yAxisId="p" type="monotone" stackId="pv" dataKey={`pv_${p.k}`} name={`${p.name} solar`} stroke={p.color} fill={p.color} fillOpacity={0.5} strokeWidth={1.2} dot={false} connectNulls isAnimationActive={false} />)}
            {hasMicro && shown("micro") && <Area yAxisId="p" type="monotone" stackId="pv" dataKey="micro" name="Micro inverter" stroke={SERIES.MICRO} fill={SERIES.MICRO} fillOpacity={0.45} strokeWidth={1.2} dot={false} connectNulls isAnimationActive={false} />}
            {hasExt && shown("ext") && <Area yAxisId="p" type="monotone" stackId="pv" dataKey="ext" name="External chargers (est.)" stroke={SERIES.EXT} fill={SERIES.EXT} fillOpacity={0.5} strokeWidth={1.2} dot={false} connectNulls isAnimationActive={false} />}
            {live.map((p) => <Area key={`ld${p.k}`} yAxisId="p" type="monotone" stackId="ld" dataKey={`ld_${p.k}`} name={`${p.name} consumption`} stroke={p.color} fill={p.color} fillOpacity={0.22} strokeWidth={1.2} dot={false} connectNulls isAnimationActive={false} />)}
            {shown("gridNet") && <Line yAxisId="p" type="monotone" dataKey="gridNet" name="Grid" stroke={SERIES.GRID_IMPORT} strokeWidth={1.6} dot={false} isAnimationActive={false} />}
            {shown("battery") && <Line yAxisId="p" type="monotone" dataKey="battery" name="Battery" stroke={SERIES.BATTERY} strokeWidth={1.6} dot={false} isAnimationActive={false} />}
            {hasHubSoc && shown("hubSoc") && <Line yAxisId="s" type="monotone" dataKey="hubSoc" name="SOC (Comm Hub)" stroke={SERIES.SOC} strokeWidth={2} dot={false} isAnimationActive={false} />}
            {hasSoc && shown("soc") && <Line yAxisId="s" type="monotone" dataKey="soc" name={socName(hasHubSoc)} stroke={SERIES.SOC} strokeWidth={hasHubSoc ? 1.8 : 1.6} strokeDasharray={hasHubSoc ? INV_SOC_DASH : "4 3"} strokeLinecap={hasHubSoc ? "round" : undefined} dot={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function InvTip({ active, payload, label, inv, hasMicro, hasHub }) {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload || {};
  const pvTotal = inv.reduce((s, p) => s + (d[`pv_${p.k}`] || 0), 0) + (hasMicro ? d.micro || 0 : 0) + (d.ext || 0);
  const ldTotal = inv.reduce((s, p) => s + (d[`ld_${p.k}`] ? -d[`ld_${p.k}`] : 0), 0);
  return (
    <div className="nz-tip" role="presentation">
      <div className="nz-tip__t">{label}</div>
      {inv.map((p) => (
        <div key={p.k} className="nz-tip__r"><span className="nz-tip__dot" style={{ background: p.color }} />{p.name}<b className="nz-num">{fmtW(d[`pv_${p.k}`])} / {fmtW(d[`ld_${p.k}`] != null ? -d[`ld_${p.k}`] : null)}</b></div>
      ))}
      {hasMicro && isNum(d.micro) ? <div className="nz-tip__r"><span className="nz-tip__dot" style={{ background: SERIES.MICRO }} />Micro inverter<b className="nz-num">{fmtW(d.micro)}</b></div> : null}
      <div className="nz-tip__r" style={{ marginTop: 4 }}>Solar / consumption<b className="nz-num">{fmtW(pvTotal)} / {fmtW(ldTotal)}</b></div>
      {isNum(d.gridNet) ? <div className="nz-tip__r"><span className="nz-tip__dot" style={{ background: SERIES.GRID_IMPORT }} />Grid<b className="nz-num">{fmtW(d.gridNet)}</b></div> : null}
      {isNum(d.battery) ? <div className="nz-tip__r"><span className="nz-tip__dot" style={{ background: SERIES.BATTERY }} />Battery<b className="nz-num">{fmtW(d.battery)}</b></div> : null}
      {isNum(d.ext) ? <div className="nz-tip__r"><span className="nz-tip__dot" style={{ background: SERIES.EXT }} />External chargers (est.)<b className="nz-num">{fmtW(d.ext)}</b></div> : null}
      {isNum(d.hubSoc) && d.hubSoc > 0 ? <div className="nz-tip__r"><span className="nz-tip__dot" style={{ background: SERIES.SOC }} />SOC (Comm Hub)<b className="nz-num">{Math.round(d.hubSoc)}%</b></div> : null}
      {isNum(d.soc) && d.soc > 0 ? <div className="nz-tip__r"><span className="nz-tip__dot" style={{ background: SERIES.SOC }} />{socName(hasHub)}<b className="nz-num">{Math.round(d.soc)}%</b></div> : null}
      <div className="nz-caption nz-muted" style={{ marginTop: 4 }}>Per inverter: solar / consumption</div>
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
