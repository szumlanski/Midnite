import { avg, isNum, sum } from "@/lib/noah/format";
import { Amps, Celsius, EmptyState, Kwh, Power, Ring, Volts } from "./ui";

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

function Row({ label, children }) {
  return <li className="nz-row"><span className="nz-row__label">{label}</span><span className="nz-row__value nz-row__value--strong">{children}</span></li>;
}

export function BatteryCard({ inverters, flow }) {
  const b = summarizeBattery(inverters, flow);
  if (!b) {
    return (
      <section className="nz-card" aria-label="Battery">
        <div className="nz-card__head"><h3 className="nz-card__title">Battery</h3></div>
        <EmptyState icon="battery" title="No battery data">This plant has no battery reporting right now.</EmptyState>
      </section>
    );
  }
  const soc = isNum(b.soc) ? Math.max(0, Math.min(100, b.soc)) : null;
  const state = !isNum(b.power) ? "Charge" : b.power > 20 ? "Discharging" : b.power < -20 ? "Charging" : "Idle";
  return (
    <section className="nz-card" aria-label="Battery">
      <div className="nz-card__head"><h3 className="nz-card__title">Battery</h3></div>
      <div className="nz-gauge nz-gauge--stack">
        <Ring value={soc} label={state} />
        <ul className="nz-group">
          <Row label="Voltage"><Volts v={b.voltage} /></Row>
          <Row label="Current"><Amps v={b.current} /></Row>
          <Row label="Power"><Power w={isNum(b.power) ? Math.abs(b.power) : null} /></Row>
          <Row label="Temperature"><Celsius v={b.temp} /></Row>
          <Row label="Charged today"><Kwh v={b.chargeToday} /></Row>
          <Row label="Discharged today"><Kwh v={b.dischargeToday} /></Row>
        </ul>
      </div>
    </section>
  );
}
