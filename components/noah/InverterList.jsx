import { useState } from "react";
import { fmtA, fmtHz, fmtKwh, fmtPct, fmtPower, fmtV, isNum, NA } from "@/lib/noah/format";
import { inverterColor } from "./tokens";
import { EmptyState, StatusBadge, statusKey } from "./ui";
import { Icon } from "./Icon";
import { InverterSettings } from "./InverterSettings";

function Block({ title, children }) {
  return (
    <div className="nz-block">
      <h4 className="nz-block__t">{title}</h4>
      {children}
    </div>
  );
}
const KV = ({ k, v }) => <div className="nz-kv"><dt>{k}</dt><dd className="nz-num">{v}</dd></div>;

function PvStrings({ strings }) {
  if (!strings || !strings.length) return <p className="nz-small nz-muted">No PV string readings.</p>;
  return (
    <div className="nz-table-wrap">
      <table className="nz-table" aria-label="PV strings">
        <thead><tr><th scope="col">String</th><th scope="col" className="is-num">Voltage</th><th scope="col" className="is-num">Current</th><th scope="col" className="is-num">Power</th></tr></thead>
        <tbody>
          {strings.map((s, i) => (
            <tr key={i}><td>PV{i + 1}</td><td className="is-num">{fmtV(s.v)}</td><td className="is-num">{fmtA(s.a)}</td><td className="is-num">{fmtPower(s.w)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InverterCard({ inv, index }) {
  const [open, setOpen] = useState(false);
  const { pvInput: pv, grid, load, battery: bat, output } = inv;
  const none = !pv && !grid && !load && !bat && !output;
  const name = inv.alias || `Inverter ${index + 1}`;
  return (
    <article className="nz-card nz-inv" aria-label={name}>
      <header className="nz-inv__head">
        <span className="nz-inv__dot" style={{ background: inverterColor(index) }} aria-hidden="true" />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h3 className="nz-ellipsis">{name}</h3>
          <p className="nz-caption nz-muted nz-mono nz-ellipsis">{inv.sn}{inv.model ? `  ${inv.model}` : ""}</p>
        </div>
        <StatusBadge status={statusKey(inv.status)} />
        <button type="button" className="nz-btn nz-btn--secondary" onClick={() => setOpen(true)} aria-label={`Settings for ${name}`}><Icon name="gear" size={16} />Settings</button>
      </header>
      <dl className="nz-stats nz-stats--tight">
        <div className="nz-stat"><dt className="nz-caption nz-muted">Output now</dt><dd className="nz-num">{fmtPower(inv.pac)}</dd></div>
        <div className="nz-stat"><dt className="nz-caption nz-muted">Today</dt><dd className="nz-num">{fmtKwh(inv.etoday)}</dd></div>
        <div className="nz-stat"><dt className="nz-caption nz-muted">Lifetime</dt><dd className="nz-num">{fmtKwh(inv.etotal, 0)}</dd></div>
      </dl>
      {none ? <p className="nz-small nz-muted" style={{ marginTop: 12 }}>No live readings from this inverter right now. It may be offline.</p> : (
        <div className="nz-blocks">
          <Block title="Solar input">
            <KV k="Power" v={fmtPower(pv && pv.power)} />
            <PvStrings strings={pv && pv.pv} />
          </Block>
          <Block title="Grid">
            <KV k="Power" v={fmtPower(grid && grid.power)} />
            <KV k="Frequency" v={fmtHz(grid && grid.freq)} />
            {(grid && grid.legs ? grid.legs : []).map((l, i) => <KV key={i} k={`L${i + 1}`} v={`${fmtV(l.v)}, ${fmtA(l.a)}`} />)}
          </Block>
          <Block title="Load">
            <KV k="Power" v={fmtPower(load && load.power)} />
            <KV k="Output" v={fmtPower(output && output.power)} />
            {(load && load.legs ? load.legs : []).map((l, i) => <KV key={i} k={`L${i + 1}`} v={`${fmtV(l.v)}, ${fmtA(l.a)}`} />)}
          </Block>
          <Block title="Battery">
            <KV k="Charge" v={bat && isNum(bat.soc) && bat.soc > 0 ? fmtPct(bat.soc) : NA} />
            <KV k="Power" v={bat ? fmtPower(bat.power) : NA} />
            <KV k="Voltage" v={bat ? fmtV(bat.voltage) : NA} />
          </Block>
        </div>
      )}
      {open ? <InverterSettings inverter={inv} name={name} onClose={() => setOpen(false)} /> : null}
    </article>
  );
}

export function InverterList({ inverters, loading }) {
  if (loading) return <div className="nz-stack">{[0, 1].map((i) => <div key={i} className="nz-card"><span className="nz-skel" style={{ height: 180 }} /></div>)}</div>;
  if (!inverters || !inverters.length) return <section className="nz-card"><EmptyState icon="inverter" title="No inverters found">Sol-Ark returned no inverters for this plant.</EmptyState></section>;
  return <div className="nz-stack">{inverters.map((inv, i) => <InverterCard key={inv.sn} inv={inv} index={i} />)}</div>;
}
