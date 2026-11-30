import { avg, fmtA, fmtKwh, fmtPct, fmtPower, fmtTemp, fmtV, isNum, sum, NA } from "@/lib/noah/format";
import { EmptyState } from "./ui";

// Aggregates battery blocks from every inverter in `inverters`; falls back to flow.soc.
export function summarizeBattery(inverters, flow) {
  const bats = (inverters || []).map((i) => i.battery).filter(Boolean);
  const live = bats.filter((b) => isNum(b.voltage) && b.voltage > 0);
  const soc = live.length ? avg(live, (b) => b.soc) : (flow && isNum(flow.soc) && flow.soc > 0 ? flow.soc : null);
  if (!live.length && soc == null) return null;
  return {
    soc,
    voltage: avg(live, (b) => b.voltage),
    current: live.length ? sum(live, (b) => b.current) : null,
    power: live.length ? sum(live, (b) => b.power) : null,
    temp: avg(live.filter((b) => b.temp), (b) => b.temp),
    chargeToday: live.length ? sum(live, (b) => b.chargeToday) : null,
    dischargeToday: live.length ? sum(live, (b) => b.dischargeToday) : null,
  };
}

function Stat({ label, value }) {
  return (
    <div className="nz-stat">
      <dt className="nz-caption nz-muted">{label}</dt>
      <dd className="nz-num">{value}</dd>
    </div>
  );
}

export function BatteryCard({ inverters, flow }) {
  const b = summarizeBattery(inverters, flow);
  if (!b) {
    return (
      <section className="nz-card" aria-label="Battery">
        <h3 className="nz-card__title">Battery</h3>
        <EmptyState icon="battery" title="No battery data">This plant has no battery reporting right now.</EmptyState>
      </section>
    );
  }
  const soc = isNum(b.soc) ? Math.max(0, Math.min(100, b.soc)) : null;
  const state = !isNum(b.power) ? "" : b.power > 20 ? "Discharging" : b.power < -20 ? "Charging" : "Idle";
  const tone = soc == null ? "" : soc < 20 ? "is-low" : "";
  return (
    <section className="nz-card" aria-label="Battery">
      <div className="nz-between"><h3 className="nz-card__title" style={{ margin: 0 }}>Battery</h3>{state ? <span className="nz-badge nz-badge--ok">{state}</span> : null}</div>
      <div className="nz-between" style={{ alignItems: "baseline", margin: "8px 0 6px" }}>
        <span className="nz-display nz-num">{soc == null ? NA : fmtPct(soc)}</span>
        <span className="nz-small nz-muted">state of charge</span>
      </div>
      <div className={`nz-meter ${tone}`} role="progressbar" aria-label="Battery state of charge" aria-valuemin={0} aria-valuemax={100} aria-valuenow={soc == null ? undefined : Math.round(soc)}>
        <span style={{ width: `${soc || 0}%` }} />
      </div>
      <dl className="nz-stats">
        <Stat label="Voltage" value={fmtV(b.voltage)} />
        <Stat label="Current" value={fmtA(b.current)} />
        <Stat label="Power" value={isNum(b.power) ? fmtPower(Math.abs(b.power)) : NA} />
        <Stat label="Temperature" value={fmtTemp(b.temp)} />
        <Stat label="Charged today" value={fmtKwh(b.chargeToday)} />
        <Stat label="Discharged today" value={fmtKwh(b.dischargeToday)} />
      </dl>
    </section>
  );
}
