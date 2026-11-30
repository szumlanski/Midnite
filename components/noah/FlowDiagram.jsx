import { fmtPower, fmtPct, isNum, NA } from "@/lib/noah/format";
import { SERIES } from "./tokens";
import { iconPaths } from "./Icon";

const ACTIVE_W = 20;
const col = { solar: SERIES.SOLAR, grid: SERIES.GRID_IMPORT, export: SERIES.GRID_EXPORT, battery: SERIES.BATTERY, load: SERIES.LOAD, gen: "#C99A1A" };

// Dot speed is proportional to watts: duration = clamp(4000/|W|, 0.3, 3) seconds per dash period.
export const flowDuration = (w) => Math.min(3, Math.max(0.3, 4000 / Math.max(1, Math.abs(w))));

function Edge({ d, watts, reverse, color }) {
  const on = isNum(watts) && Math.abs(watts) > ACTIVE_W;
  return (
    <g>
      <path d={d} fill="none" stroke="var(--nz-border)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      {on ? (
        <path
          d={d} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"
          strokeDasharray="1 15" className={`nz-flow-dots${reverse ? " is-rev" : ""}`}
          style={{ animationDuration: `${flowDuration(watts)}s` }}
        />
      ) : null}
    </g>
  );
}

function Node({ cx, cy, icon, color, title, value, sub, above }) {
  const ty = above ? cy - 44 : cy + 46;
  return (
    <g>
      <circle cx={cx} cy={cy} r="30" fill="var(--nz-surface)" stroke={color} strokeWidth="2.5" />
      <g transform={`translate(${cx - 12} ${cy - 12})`} stroke={color} fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{iconPaths(icon)}</g>
      <text x={cx} y={above ? ty - 22 : ty + 19} textAnchor="middle" className="nz-flow-title">{title}</text>
      <text x={cx} y={above ? ty : ty} textAnchor="middle" className="nz-flow-value">{value}</text>
      {sub ? <text x={cx} y={above ? ty + 16 : ty + 38} textAnchor="middle" className="nz-flow-sub">{sub}</text> : null}
    </g>
  );
}

// flow = { pv, load, grid (+import/-export), battery (+discharge/-charge), gen, soc }
export function FlowDiagram({ flow, count = 1 }) {
  const f = flow || {};
  const has = flow != null;
  const gridW = f.grid, batW = f.battery, gen = f.gen;
  const gridExport = isNum(gridW) && gridW < -ACTIVE_W;
  const charging = isNum(batW) && batW < -ACTIVE_W;
  const gridLabel = gridExport ? "Exporting" : isNum(gridW) && gridW > ACTIVE_W ? "Importing" : "Grid";
  const batLabel = charging ? "Charging" : isNum(batW) && batW > ACTIVE_W ? "Discharging" : "Battery";
  const showGen = isNum(gen) && gen > ACTIVE_W;
  const desc = has
    ? `Power flow. Solar ${fmtPower(f.pv)}, grid ${fmtPower(gridW)}, battery ${fmtPower(batW)}, home ${fmtPower(f.load)}.`
    : "Power flow. No live data.";

  return (
    <svg viewBox="0 0 440 396" className="nz-flow" role="img" aria-label={desc}>
      <Edge d="M70 114 V158 H160" watts={f.pv} color={col.solar} />
      <Edge d="M370 114 V158 H280" watts={gridW} reverse={gridExport} color={gridExport ? col.export : col.grid} />
      <Edge d="M70 276 V212 H160" watts={batW} reverse={charging} color={col.battery} />
      <Edge d="M370 276 V212 H280" watts={f.load} reverse color={col.load} />
      {showGen ? <Edge d="M220 114 V130" watts={gen} color={col.gen} /> : null}

      <g>
        <rect x="160" y="130" width="120" height="110" rx="14" fill="var(--nz-surface)" stroke="var(--nz-primary)" strokeWidth="2.5" />
        <rect x="176" y="146" width="88" height="34" rx="6" fill="var(--nz-surface-2)" />
        <path d="M184 163h14l5-9 7 18 5-9h16" fill="none" stroke="var(--nz-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <g stroke="var(--nz-faint)" strokeWidth="2" strokeLinecap="round"><path d="M180 196h80M180 206h80M180 216h80" /></g>
        {count > 1 ? (
          <g>
            <rect x="252" y="118" width="36" height="20" rx="10" fill="var(--nz-primary)" />
            <text x="270" y="132" textAnchor="middle" fill="var(--nz-on-primary)" fontSize="12" fontWeight="700">{`x${count}`}</text>
          </g>
        ) : null}
      </g>

      <Node cx={70} cy={84} icon="sun" color={col.solar} title="Solar" value={fmtPower(f.pv)} above />
      <Node cx={370} cy={84} icon="grid" color={gridExport ? col.export : col.grid} title={gridLabel} value={isNum(gridW) ? fmtPower(Math.abs(gridW)) : NA} above />
      <Node cx={70} cy={306} icon="battery" color={col.battery} title={batLabel} value={isNum(batW) ? fmtPower(Math.abs(batW)) : NA} sub={isNum(f.soc) && f.soc > 0 ? `${fmtPct(f.soc)} charged` : null} />
      <Node cx={370} cy={306} icon="home" color={col.load} title="Home" value={fmtPower(f.load)} />
      {showGen ? <Node cx={220} cy={84} icon="bolt" color={col.gen} title="Generator" value={fmtPower(gen)} above /> : null}
    </svg>
  );
}
