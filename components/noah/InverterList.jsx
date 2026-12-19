import { useStringLabels } from "./stringlabels";
import { useState } from "react";
import { isNum, NA } from "@/lib/noah/format";
import { inverterColor } from "./tokens";
import { Amps, EmptyState, Hertz, Kwh, Pct, Power, StatusBadge, Volts, statusKey } from "./ui";
import { Icon } from "./Icon";
import { InverterSettings } from "./InverterSettings";
import { InverterData } from "./InverterData";

// One block = one heading + ONE dl holding all of its key/value rows. `after` (a table) sits outside the dl.
function Block({ title, children, after }) {
  return (
    <div className="nz-block">
      <h4 className="nz-block__t">{title}</h4>
      <dl>{children}</dl>
      {after}
    </div>
  );
}
const KV = ({ k, v }) => <div className="nz-kv"><dt>{k}</dt><dd className="nz-num">{v}</dd></div>;
const Stat = ({ k, children }) => <div className="nz-stat"><dt>{k}</dt><dd>{children}</dd></div>;
const Legs = ({ legs }) => (legs || []).map((l, i) => <KV key={i} k={`L${i + 1}`} v={<><Volts v={l.v} />, <Amps v={l.a} /></>} />);

function PvStrings({ strings, sn }) {
  const { nameOf } = useStringLabels();
  if (!strings || !strings.length) return <p className="nz-small nz-muted">No PV string readings.</p>;
  return (
    <div className="nz-table-wrap">
      <table className="nz-table" aria-label="PV strings">
        <thead><tr><th scope="col">String</th><th scope="col" className="is-num">Voltage</th><th scope="col" className="is-num">Current</th><th scope="col" className="is-num">Power</th></tr></thead>
        <tbody>
          {strings.map((s, i) => (
            <tr key={i}><td>{nameOf(sn, i + 1)}</td><td className="is-num"><Volts v={s.v} /></td><td className="is-num"><Amps v={s.a} /></td><td className="is-num"><Power w={s.w} /></td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InverterCard({ inv, index }) {
  const [open, setOpen] = useState(null); // "settings" | "data" | null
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
        <div className="nz-inv__actions">
          <button type="button" className="nz-btn nz-btn--secondary" onClick={() => setOpen("data")} aria-label={`All data for ${name}`}><Icon name="list" size={16} />All data</button>
          <button type="button" className="nz-btn nz-btn--secondary" onClick={() => setOpen("settings")} aria-label={`Settings for ${name}`}><Icon name="gear" size={16} />Settings</button>
        </div>
      </header>
      <dl className="nz-statrow nz-inv__stats">
        <Stat k="Output now"><Power w={inv.pac} /></Stat>
        <Stat k="Today"><Kwh v={inv.etoday} /></Stat>
        <Stat k="Lifetime"><Kwh v={inv.etotal} d={0} /></Stat>
      </dl>
      {none ? <p className="nz-small nz-muted" style={{ marginTop: 12 }}>No live readings from this inverter right now. It may be offline.</p> : (
        <div className="nz-blocks">
          <Block title="Solar input" after={<PvStrings strings={pv && pv.pv} sn={inv.sn} />}>
            <KV k="Power" v={<Power w={pv && pv.power} />} />
          </Block>
          <Block title="Grid">
            <KV k="Power" v={<Power w={grid && grid.power} />} />
            <KV k="Frequency" v={<Hertz v={grid && grid.freq} />} />
            <Legs legs={grid && grid.legs} />
          </Block>
          <Block title="Load">
            <KV k="Power" v={<Power w={load && load.power} />} />
            <KV k="Output" v={<Power w={output && output.power} />} />
            <Legs legs={load && load.legs} />
          </Block>
          <Block title="Battery">
            <KV k="Charge" v={bat && isNum(bat.soc) && bat.soc > 0 ? <Pct v={bat.soc} /> : NA} />
            <KV k="Power" v={bat ? <Power w={bat.power} /> : NA} />
            <KV k="Voltage" v={bat ? <Volts v={bat.voltage} /> : NA} />
          </Block>
        </div>
      )}
      {open === "settings" ? <InverterSettings inverter={inv} name={name} onClose={() => setOpen(null)} /> : null}
      {open === "data" ? <InverterData inverter={inv} name={name} onClose={() => setOpen(null)} /> : null}
    </article>
  );
}

export function InverterList({ inverters, loading }) {
  if (loading) return <div className="nz-stack">{[0, 1].map((i) => <div key={i} className="nz-card"><span className="nz-skel" style={{ height: 180 }} /></div>)}</div>;
  if (!inverters || !inverters.length) return <section className="nz-card"><EmptyState icon="inverter" title="No data from Sol-Ark for this">Sol-Ark returned no inverters for this plant.</EmptyState></section>;
  return <div className="nz-stack">{inverters.map((inv, i) => <InverterCard key={inv.sn} inv={inv} index={i} />)}</div>;
}
