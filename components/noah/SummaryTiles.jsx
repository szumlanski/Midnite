import { isNum, NA } from "@/lib/noah/format";
import { SERIES } from "./tokens";
import { Kwh, Ring } from "./ui";

// Totals come from normalizeEnergy: month/year have `totals`; day has none, so the caller passes
// totals integrated from the day power series (estimated=true).
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
function sampleHours(series) {
  const a = series.length > 1 ? toMin(series[0].t) : null, b = series.length > 1 ? toMin(series[1].t) : null;
  return a != null && b != null && b > a ? (b - a) / 60 : 5 / 60;
}

export function totalsFromDay(series, unit) {
  if (!series || !series.length || unit !== "W") return null;
  const step = sampleHours(series);
  const t = { pv: 0, load: 0, grid: 0, export: 0 };
  for (const r of series) {
    t.pv += (r.pv || 0) * step / 1000;
    t.load += (r.load || 0) * step / 1000;
    t.grid += (r.grid || 0) * step / 1000;
    t.export += (r.export || 0) * step / 1000;
  }
  return t;
}

export function SummaryTiles({ totals, estimated = false }) {
  const t = totals || {};
  const any = ["pv", "load", "grid", "export"].some((k) => isNum(t[k]) && t[k] > 0);
  const self = isNum(t.load) && t.load > 0 && isNum(t.grid) ? Math.max(0, Math.min(100, (1 - t.grid / t.load) * 100)) : null;
  const tiles = [
    { label: "Produced", v: t.pv, color: SERIES.SOLAR },
    { label: "Consumed", v: t.load, color: SERIES.LOAD },
    { label: "Imported", v: t.grid, color: SERIES.GRID_IMPORT },
    { label: "Exported", v: t.export, color: SERIES.GRID_EXPORT },
  ];
  return (
    <section aria-label="Energy summary">
      <ul className="nz-tiles">
        {tiles.map((x) => (
          <li key={x.label} className="nz-tile">
            <span className="nz-caption nz-muted"><i className="nz-key" style={{ "--nz-key": x.color }} />{x.label}</span>
            <strong className={`nz-num ${any ? "" : "nz-muted"}`}>{any ? <Kwh v={x.v} /> : NA}</strong>
          </li>
        ))}
        <li className="nz-tile nz-tile--ring">
          <span className="nz-caption nz-muted"><i className="nz-key" style={{ "--nz-key": SERIES.BATTERY }} />Self-sufficiency</span>
          <Ring small value={any ? self : null} ariaLabel={any && self != null ? `Self-sufficiency ${Math.round(self)} percent` : "Self-sufficiency not available"} />
        </li>
      </ul>
      {estimated && any ? <p className="nz-caption nz-muted" style={{ marginTop: 6 }}>Day totals are estimated from the power curve.</p> : null}
    </section>
  );
}
