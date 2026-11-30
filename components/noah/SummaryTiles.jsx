import { fmtKwh, isNum, NA } from "@/lib/noah/format";
import { SERIES_TEXT } from "./tokens";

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
    { label: "Produced", value: fmtKwh(t.pv), color: SERIES_TEXT.SOLAR },
    { label: "Consumed", value: fmtKwh(t.load), color: SERIES_TEXT.LOAD },
    { label: "Imported", value: fmtKwh(t.grid), color: SERIES_TEXT.GRID_IMPORT },
    { label: "Exported", value: fmtKwh(t.export), color: SERIES_TEXT.GRID_EXPORT },
    { label: "Self-sufficiency", value: self == null ? NA : `${Math.round(self)}%`, color: SERIES_TEXT.BATTERY },
  ];
  return (
    <section aria-label="Energy summary">
      <ul className="nz-tiles">
        {tiles.map((x) => (
          <li key={x.label} className="nz-tile">
            <span className="nz-caption nz-muted">{x.label}</span>
            <strong className={`nz-num ${any ? "" : "nz-muted"}`} style={{ color: any ? x.color : undefined }}>{any ? x.value : NA}</strong>
          </li>
        ))}
      </ul>
      {estimated && any ? <p className="nz-caption nz-muted" style={{ marginTop: 6 }}>Day totals are estimated from the power curve.</p> : null}
    </section>
  );
}
