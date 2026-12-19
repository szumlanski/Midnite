import { isNum, NA } from "@/lib/noah/format";
import { SERIES } from "./tokens";
import { Kwh, Ring } from "./ui";

// Totals come from normalizeEnergy: month/year have `totals`; day has none, so the caller passes
// totals integrated from the day power series (estimated=true). pv already includes the micro inverter.
export { totalsFromDay } from "@/lib/noah/totals";

export function SummaryTiles({ totals, estimated = false, extKwh = null }) {
  const t = totals || {};
  const any = ["pv", "load", "grid", "export"].some((k) => isNum(t[k]) && t[k] > 0);
  const self = isNum(t.load) && t.load > 0 && isNum(t.grid) ? Math.max(0, Math.min(100, (1 - t.grid / t.load) * 100)) : null;
  const micro = isNum(t.micro) && t.micro > 0 ? t.micro : null;
  const showBatt = isNum(t.charge) && isNum(t.discharge) && (t.charge > 0 || t.discharge > 0);
  const extra = [
    ...(showBatt ? [{ label: "Battery charged", v: t.charge, color: SERIES.BATTERY }, { label: "Battery discharged", v: t.discharge, color: SERIES.BATTERY }] : []),
    ...(micro ? [{ label: "Micro inverter", v: micro, color: SERIES.MICRO }] : []),
    ...(isNum(extKwh) ? [{ label: "External charging", v: extKwh, color: SERIES.EXT }] : []),
  ];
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
      {extra.length ? (
        <ul className="nz-tiles" style={{ marginTop: 8, gridTemplateColumns: `repeat(${extra.length > 3 ? 2 : extra.length}, minmax(0, 1fr))` }}>
          {extra.map((x) => (
            <li key={x.label} className="nz-tile">
              <span className="nz-caption nz-muted"><i className="nz-key" style={{ "--nz-key": x.color }} />{x.label}</span>
              <strong className="nz-num"><Kwh v={x.v} /></strong>
            </li>
          ))}
        </ul>
      ) : null}
      {micro ? <p className="nz-caption nz-muted" style={{ marginTop: 6 }}>Produced includes the micro inverter (AC-coupled solar).</p> : null}
      {isNum(extKwh) ? <p className="nz-caption nz-muted" style={{ marginTop: 6 }}>External charging is an estimate: Comm Hub battery power minus what the inverters report.</p> : null}
      {estimated && any ? <p className="nz-caption nz-muted" style={{ marginTop: 6 }}>Day totals are estimated from the power curve.</p> : null}
    </section>
  );
}
