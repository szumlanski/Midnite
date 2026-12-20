import { isNum } from "@/lib/noah/format";
import { SERIES } from "./tokens";
import { iconPaths } from "./Icon";
import { Num, Power } from "./ui";

const ACTIVE_W = 20;
const EXT_MIN_W = 200;
const col = { solar: SERIES.SOLAR, grid: SERIES.GRID_IMPORT, export: SERIES.GRID_EXPORT, battery: SERIES.BATTERY, load: SERIES.LOAD, gen: SERIES.GEN, ext: SERIES.EXT };

// Dot speed is proportional to watts: duration = clamp(4000/|W|, 0.3, 3) seconds per dash period.
export const flowDuration = (w) => Math.min(3, Math.max(0.3, 4000 / Math.max(1, Math.abs(w))));

// A hairline route. When active, 2.5px dots in the series color travel along it (reverse = against the path).
function Edge({ d, watts, reverse, color }) {
  const on = isNum(watts) && Math.abs(watts) > ACTIVE_W;
  return (
    <g>
      <path d={d} className="nz-flow-line" />
      {on ? (
        <path
          d={d} stroke={color} strokeDasharray="3 13"
          className={`nz-flow-dots${reverse ? " is-rev" : ""}`}
          style={{ animationDuration: `${flowDuration(watts)}s` }}
        />
      ) : null}
    </g>
  );
}

// A bare 28px line icon with an uppercase label and a 20px value. Text sits on the side away from the hub.
function Node({ cx, cy, icon, title, value, sub, above }) {
  const icon28 = (
    <g className="nz-flow-icon" transform={`translate(${cx - 14} ${cy - 14}) scale(${28 / 24})`}>{iconPaths(icon)}</g>
  );
  const ty = above ? cy - 62 : cy + 40;
  return (
    <g>
      {icon28}
      <text x={cx} y={ty} textAnchor="middle" className="nz-flow-title">{title}</text>
      <text x={cx} y={ty + 26} textAnchor="middle" className="nz-flow-value">{value}</text>
      {sub ? <text x={cx} y={above ? ty + 42 : ty + 46} textAnchor="middle" className="nz-flow-sub">{sub}</text> : null}
    </g>
  );
}

// flow = { pv, load, grid (+import/-export), battery (+discharge/-charge), gen, soc, extW? (external chargers, Comm Hub estimate), batSource? "hub" }
export function FlowDiagram({ flow, count = 1 }) {
  const f = flow || {};
  const has = flow != null;
  const gridW = f.grid, batW = f.battery, gen = f.gen;
  const gridExport = isNum(gridW) && gridW < -ACTIVE_W;
  const charging = isNum(batW) && batW < -ACTIVE_W;
  const gridLabel = gridExport ? "Exporting" : isNum(gridW) && gridW > ACTIVE_W ? "Importing" : "Grid";
  const batLabel = charging ? "Charging" : isNum(batW) && batW > ACTIVE_W ? "Discharging" : "Battery";
  const showGen = isNum(gen) && gen > ACTIVE_W;
  const showExt = isNum(f.extW) && f.extW >= EXT_MIN_W; // external battery chargers: appears like the generator node
  const desc = has
    ? `Power flow.${showExt ? ` External chargers about ${Math.round(f.extW)} watts into the battery.` : ""} Solar ${isNum(f.pv) ? Math.round(f.pv) : "n/a"} watts${isNum(f.micro) && f.micro > ACTIVE_W ? ` including ${Math.round(f.micro)} watts from the micro inverter` : ""}, grid ${isNum(gridW) ? Math.round(gridW) : "n/a"} watts, battery ${isNum(batW) ? Math.round(batW) : "n/a"} watts, home ${isNum(f.load) ? Math.round(f.load) : "n/a"} watts.`
    : "Power flow. No live data.";
  const soc = isNum(f.soc) && f.soc > 0 ? <Num value={Math.round(f.soc)} unit="%" svg /> : null;

  return (
    <svg viewBox="0 0 440 410" className="nz-flow" role="img" aria-label={desc}>
      <Edge d="M70 108 V170 H192" watts={f.pv} color={col.solar} />
      <Edge d="M370 108 V170 H248" watts={gridW} reverse={gridExport} color={gridExport ? col.export : col.grid} />
      <Edge d="M70 288 V198 H192" watts={batW} reverse={charging} color={col.battery} />
      <Edge d="M370 288 V198 H248" watts={f.load} reverse color={col.load} />
      {showGen ? <Edge d="M220 108 V156" watts={gen} color={col.gen} /> : null}
      {showExt ? <Edge d="M200 306 H88" watts={f.extW} color={col.ext} /> : null}

      <rect x="192" y="156" width="56" height="56" rx="14" className="nz-flow-hub" />
      <g className="nz-flow-icon" transform={`translate(${220 - 14} ${184 - 14}) scale(${28 / 24})`}>{iconPaths("inverter")}</g>
      {count > 0 ? <text x="220" y="236" textAnchor="middle" className="nz-flow-sub">{`${count} inverter${count > 1 ? "s" : ""}`}</text> : null}

      <Node cx={70} cy={84} icon="sun" title="Solar" value={<Power w={f.pv} svg />} sub={isNum(f.micro) && f.micro > ACTIVE_W ? "incl. micro inverter" : null} above />
      <Node cx={370} cy={84} icon="grid" title={gridLabel} value={<Power w={isNum(gridW) ? Math.abs(gridW) : null} svg />} above />
      <Node cx={70} cy={306} icon="battery" title={batLabel} value={<Power w={isNum(batW) ? Math.abs(batW) : null} svg />} sub={soc ? <>{soc} charged</> : null} />
      <Node cx={370} cy={306} icon="home" title="Home" value={<Power w={f.load} svg />} sub={f.homeNote ? "readings differ" : null} />
      {showGen ? <Node cx={220} cy={84} icon="bolt" title="Generator" value={<Power w={gen} svg />} above /> : null}
      {showExt ? <Node cx={220} cy={306} icon="plug" title="External chargers (est.)" value={<Power w={f.extW} svg />} sub={f.extLow ? "low confidence" : null} /> : null}
    </svg>
  );
}
