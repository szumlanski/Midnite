import { useStringLabels } from "./stringlabels";
import { useMemo, useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { isNum } from "@/lib/noah/format";
import { Sheet } from "./Sheet";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { Icon } from "./Icon";
import { toast } from "./Alerts";

const TITLES = { battery: "Battery", grid: "Grid", input: "Solar input", load: "Load", output: "Output", bms: "BMS", gen: "Generator", info: "Info" };
const titleOf = (s) => TITLES[s] || String(s || "Other").replace(/^./, (c) => c.toUpperCase());
const show = (v) => (v == null || v === "" ? "n/a" : typeof v === "boolean" ? (v ? "On" : "Off") : typeof v === "object" ? JSON.stringify(v) : String(v));
const volts = (v) => (isNum(v) ? `${v.toFixed(3)} V` : "n/a");

// Compact bar grid for per-cell or per-module voltages. Bars are scaled to the spread so imbalance is visible.
function CellGrid({ items, label }) {
  const vals = items.map((c) => c.value).filter(isNum);
  if (!vals.length) return null;
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(hi - lo, hi * 0.01);
  const floor = lo - pad, top = hi + pad * 0.25;
  return (
    <div className="nz-cellgrid" role="img" aria-label={`${label}: ${vals.length} readings from ${volts(lo)} to ${volts(hi)}`}>
      {items.map((c, i) => {
        const h = isNum(c.value) ? Math.max(6, ((c.value - floor) / (top - floor)) * 100) : 0;
        const tag = c.value === lo && lo !== hi ? " is-min" : c.value === hi && lo !== hi ? " is-max" : "";
        return (
          <div key={c.key + i} className={`nz-cell${tag}`} title={`${c.label}: ${volts(c.value)}`}>
            <span className="nz-cell__bar"><span style={{ height: `${h}%` }} /></span>
            <span className="nz-cell__n">{i + 1}</span>
          </div>
        );
      })}
    </div>
  );
}

function Rows({ rows }) {
  return (
    <ul className="nz-group">
      {rows.map((r, i) => (
        <li key={`${r.key}${i}`} className="nz-row">
          <span className="nz-row__label">{r.label || r.key}{r.label && r.label !== r.key ? <span className="nz-row__sub nz-mono">{r.key}</span> : null}</span>
          <span className="nz-row__value nz-row__value--strong">{show(r.value)}{r.unit ? <span className="nz-unit">{r.unit}</span> : null}</span>
        </li>
      ))}
    </ul>
  );
}

function BatteryExtras({ battery }) {
  const b = battery || {};
  const cells = b.cellVoltages || [], mods = b.moduleVoltages || [], packs = b.voltages || [];
  if (!cells.length && !mods.length && !packs.length) return null;
  const spread = isNum(b.cellMin) && isNum(b.cellMax) ? b.cellMax - b.cellMin : null;
  return (
    <>
      <h3 className="nz-section">Battery pack</h3>
      <ul className="nz-group">
        {packs.map((p, i) => <li key={p.key + i} className="nz-row"><span className="nz-row__label">{p.label || "Pack voltage"}</span><span className="nz-row__value nz-row__value--strong">{volts(p.value)}</span></li>)}
        {isNum(b.cellMin) ? <li className="nz-row"><span className="nz-row__label">Lowest cell</span><span className="nz-row__value nz-row__value--strong">{volts(b.cellMin)}</span></li> : null}
        {isNum(b.cellMax) ? <li className="nz-row"><span className="nz-row__label">Highest cell</span><span className="nz-row__value nz-row__value--strong">{volts(b.cellMax)}</span></li> : null}
        {spread != null ? <li className="nz-row"><span className="nz-row__label">Spread</span><span className="nz-row__value nz-row__value--strong">{(spread * 1000).toFixed(0)}<span className="nz-unit">mV</span></span></li> : null}
      </ul>
      {cells.length ? <><h3 className="nz-section">Cell voltages</h3><CellGrid items={cells} label="Cell voltages" /></> : null}
      {mods.length ? <><h3 className="nz-section">Module voltages</h3><CellGrid items={mods} label="Module voltages" /></> : null}
    </>
  );
}

function BmsSummary({ bms }) {
  const b = bms || {};
  const rows = [
    ["State of charge", b.soc, "%"], ["State of health", b.soh, "%"], ["Temperature", b.temp, "°C"], ["Max temperature", b.tempMax, "°C"], ["Min temperature", b.tempMin, "°C"],
    ["Cycles", b.cycles, ""], ["Charge current limit", b.chargeLimitA, "A"], ["Discharge current limit", b.dischargeLimitA, "A"], ["Charge voltage limit", b.chargeVoltLimit, "V"],
  ].filter(([, v]) => isNum(v)).map(([label, value, unit]) => ({ key: label, label, value, unit }));
  const flags = (b.flags || []).map((f) => ({ key: f.key, label: f.label, value: f.value, unit: "" }));
  if (!rows.length && !flags.length) return null;
  return (
    <>
      <h3 className="nz-section">BMS summary</h3>
      <Rows rows={[...rows, ...flags]} />
    </>
  );
}

export function InverterData({ inverter, name, onClose }) {
  const { nameOf } = useStringLabels();
  const { data, error, loading, refresh } = useApi("inverterdata", { sn: inverter.sn });
  const [q, setQ] = useState("");
  const [raw, setRaw] = useState(false);
  const rows = useMemo(() => (data && Array.isArray(data.rows) ? data.rows : []).map((r) => {
    const m = /^pvIV\.(\d+)\.(.+)$/i.exec(String(r.key)); // PV string readings carry the string name
    return m ? { ...r, label: `${nameOf(inverter.sn, Number(m[1]) + 1)} ${String(r.label || m[2]).replace(/^.*?\b\d+\s+/, "")}`.trim() } : r;
  }), [data, nameOf, inverter.sn]);
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const m = new Map();
    for (const r of rows) {
      if (needle && !`${r.section} ${r.key} ${r.label} ${r.value} ${r.unit}`.toLowerCase().includes(needle)) continue;
      if (!m.has(r.section)) m.set(r.section, []);
      m.get(r.section).push(r);
    }
    return [...m.entries()];
  }, [rows, q]);
  const shown = groups.reduce((s, [, g]) => s + g.length, 0);
  const missing = data && data.sections ? Object.entries(data.sections).filter(([, s]) => s && s.ok === false).map(([n]) => titleOf(n)) : [];
  const json = useMemo(() => (data ? JSON.stringify(data.raw ?? data, null, 2) : ""), [data]);
  const searching = q.trim().length > 0;

  async function copy() {
    try { await navigator.clipboard.writeText(json); toast("JSON copied"); }
    catch { toast("Could not copy. Use the raw view and select all.", { tone: "error" }); }
  }

  return (
    <Sheet title={`${name} all data`} subtitle={`Read only. ${inverter.sn}`} onClose={onClose} wide>
      {loading ? <div className="nz-stack">{[0, 1, 2, 3].map((i) => <Skel key={i} h={28} />)}</div>
        : error ? <ErrorNote error={error} onRetry={refresh} />
        : !rows.length ? <EmptyState icon="inverter" title="No data from Sol-Ark for this">Sol-Ark did not return readings for this inverter. It may be offline.</EmptyState>
        : (
          <div className="nz-stack">
            <div className="nz-toolbar">
              <div className="nz-search">
                <Icon name="search" size={18} />
                <input className="nz-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search all data" aria-label="Search all data" data-autofocus />
              </div>
              <button type="button" className="nz-chip" aria-pressed={raw} onClick={() => setRaw((r) => !r)}>Raw JSON</button>
              <button type="button" className="nz-btn nz-btn--secondary" onClick={copy}><Icon name="download" size={16} />Copy JSON</button>
            </div>
            {missing.length ? <p className="nz-note nz-note--warn"><Icon name="alert" size={18} /><span>No data from Sol-Ark for: {missing.join(", ")}.</span></p> : null}
            {raw ? <pre className="nz-pre nz-pre--tall" tabIndex={0} aria-label="Raw JSON">{json}</pre> : (
              <div>
                <p className="nz-caption nz-muted" aria-live="polite">{shown} of {rows.length} values</p>
                {!searching ? <><BmsSummary bms={data.bms} /><BatteryExtras battery={data.battery} /></> : null}
                {groups.length === 0 ? <p className="nz-muted" style={{ marginTop: 12 }}>Nothing matches "{q}".</p> : groups.map(([sec, items]) => (
                  <section key={sec} aria-label={titleOf(sec)}>
                    <h3 className="nz-section">{titleOf(sec)}</h3>
                    <Rows rows={items} />
                  </section>
                ))}
              </div>
            )}
          </div>
        )}
    </Sheet>
  );
}
