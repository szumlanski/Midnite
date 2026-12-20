import { avg, fmtAgo, isNum, sum } from "@/lib/noah/format";
import { hubUsable, timeToLimitW } from "@/lib/noah/hubmath";
import { Icon } from "./Icon";
import { Amps, Celsius, EmptyState, Kwh, Num, Power, Ring, Volts } from "./ui";
import { BankBalance } from "./BankBalance";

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

const fmtHours = (h) => { const m = Math.round(h * 60); if (m < 60) return `${m} min`; const hh = Math.floor(m / 60), mm = m % 60; return hh >= 24 ? `${Math.floor(hh / 24)} d ${hh % 24} h` : `${hh} h ${mm} min`; };
const fmtAh = (v) => (isNum(v) ? Math.round(v).toLocaleString() : "n/a");

// hub = the hubstate object (linked plants only). A fresh hub replaces the inverter SOC and supplies voltage, remaining Ah, kWh remaining, cells and
// temperature. POWER, CURRENT and the charging state are always the Sol-Ark inverter side: the hub pack current undercounts at low current
// (VERIFIED 2026-12-20), so it only appears in the collapsed diagnostic block. A stale hub falls back with a note.
export function BankDiagnostic({ hub }) {
  const bank = (a) => (isNum(a) ? `${a.toFixed(1)} A` : "n/a");
  return (
    <details className="nz-hubdiag">
      <summary className="nz-caption nz-muted">Comm Hub current (diagnostic)</summary>
      <ul className="nz-group">
        <Row label="Comm Hub pack current (partial, undercounts at low current)"><Amps v={hub.amps} /> <span className="nz-muted">{isNum(hub.powerW) ? `(${Math.round(hub.powerW).toLocaleString()} W, + charging)` : ""}</span></Row>
        <Row label="Bank B (CAN)">{bank(hub.bankBA)}</Row>
        <Row label="Bank A (RS485)">{bank(hub.bankAA)}</Row>
        <Row label="Packs found (RS485)">{isNum(hub.packsFound) ? String(hub.packsFound) : "n/a"}</Row>
      </ul>
      {hub.currentPartial ? <p className="nz-caption nz-muted nz-hubnote" role="status">Partial: bank A reads 0.0 A while bank B reads {Math.abs(hub.bankBA).toFixed(1)} A, so the site current is missing most of the real current. Power on this card is the Sol-Ark number.</p> : null}
    </details>
  );
}

export function BatteryCard({ plantId = null, inverters, flow, hub, note = null, subset = false }) {
  const b0 = summarizeBattery(inverters, flow);
  const useHub = hubUsable(hub);
  const hubOffline = Boolean(hub && hub.linked && !useHub);
  const b = b0 || (useHub ? {} : null);
  if (!b) {
    return (
      <section className="nz-card" aria-label="Battery">
        <div className="nz-card__head"><h3 className="nz-card__title">Battery</h3></div>
        <EmptyState icon="battery" title="No battery data">This plant has no battery reporting right now.</EmptyState>
      </section>
    );
  }
  const invSoc = isNum(b.soc) ? Math.max(0, Math.min(100, b.soc)) : null;
  const soc = useHub ? Math.max(0, Math.min(100, hub.soc)) : invSoc;
  const power = flow && isNum(flow.battery) ? flow.battery : b0 && isNum(b0.power) ? b0.power : null; // + = discharging, Sol-Ark inverter side (flow is already the sum of a selection)
  const state = !isNum(power) ? "Charge" : power > 20 ? "Discharging" : power < -20 ? "Charging" : "Idle";
  const diff = useHub && isNum(invSoc) ? Math.round(invSoc - soc) : null;
  const eta = useHub ? timeToLimitW(hub.remainingAh, hub.totalAh, power) : null;
  const src = (t) => (useHub ? <> <span className="nz-src-inline">{t}</span></> : null);
  const sfx = useHub ? " (inverters)" : "";
  return (
    <section className="nz-card" aria-label="Battery">
      <div className="nz-card__head"><h3 className="nz-card__title">Battery</h3></div>
      {hubOffline ? (
        <p className="nz-note nz-note--warn nz-hubnote" role="status"><Icon name="alert" size={18} /><span>Comm Hub offline{isNum(hub.ageSec) ? `, last reading ${fmtAgo(hub.ageSec)}` : ""}. Showing the inverter value.</span></p>
      ) : null}
      <div className="nz-gauge nz-gauge--stack">
        <Ring value={soc} label={state} />
        {useHub ? (
          <div className="nz-gauge__src nz-caption nz-muted">
            <p>Comm Hub</p>
            {isNum(invSoc) ? <p>Inverters report {Math.round(invSoc)} %{Math.abs(diff) > 3 ? `, ${Math.abs(diff)} points ${diff > 0 ? "higher" : "lower"}` : ""}</p> : null}
          </div>
        ) : null}
        <ul className="nz-group">
          <Row label={<>Voltage{src("Comm Hub")}</>}><Volts v={useHub && isNum(hub.volts) ? hub.volts : b.voltage} /></Row>
          <Row label={<>Current{src("inverters")}</>}><Amps v={b.current} /></Row>
          <Row label={<>Power{src("inverters")}</>}><Power w={isNum(power) ? Math.abs(power) : null} /></Row>
          {useHub ? <Row label="Capacity"><Num value={fmtAh(hub.remainingAh)} /> <span className="nz-muted">of {fmtAh(hub.totalAh)} Ah</span></Row> : null}
          {useHub && isNum(hub.kwhRemaining) ? <Row label="Energy remaining"><Kwh v={hub.kwhRemaining} /></Row> : null}
          {eta ? <Row label={eta.dir === "full" ? "Time to full" : "Time to empty"}>{fmtHours(eta.hours)}</Row> : null}
          {useHub && isNum(hub.cellMinV) && isNum(hub.cellMaxV) ? <Row label="Cells">{hub.cellMinV.toFixed(3)} to {hub.cellMaxV.toFixed(3)} V<span className="nz-muted">{isNum(hub.cellDeltaMv) ? `, delta ${Math.round(hub.cellDeltaMv)} mV` : ""}</span></Row> : null}
          <Row label={<>Temperature{src("Comm Hub")}</>}><Celsius v={useHub && isNum(hub.tempC) ? hub.tempC : b.temp} /></Row>
          {b0 ? <Row label={`Charged today${sfx}`}><Kwh v={b.chargeToday} /></Row> : null}
          {b0 ? <Row label={`Discharged today${sfx}`}><Kwh v={b.dischargeToday} /></Row> : null}
        </ul>
        {note ? <p className="nz-caption nz-muted nz-hubnote" role="status">{note}</p> : null}
        {useHub && hub.warnings && hub.warnings.length ? <p className="nz-note nz-note--warn nz-hubnote" role="status"><Icon name="alert" size={18} /><span>{hub.warnings.join(", ")}</span></p> : null}
      </div>
      {hub && hub.linked ? <BankBalance plantId={plantId} enabled={!subset && Boolean(plantId)} /> : null}
      {useHub ? <BankDiagnostic hub={hub} /> : null}
    </section>
  );
}
