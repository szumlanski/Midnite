import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { noahApi } from "@/lib/noah/api";
import { useApi, useLocalState } from "@/lib/noah/hooks";
import { isNum } from "@/lib/noah/format";
import { periodRange, dateRange } from "@/lib/noah/stringenergy";
import { stringColor } from "./tokens";
import { useStringLabels } from "./stringlabels";
import { Icon } from "./Icon";
import { EmptyState, ErrorNote, Skel } from "./ui";
import { toast } from "./Alerts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const kwhTxt = (v) => (isNum(v) ? `${v.toLocaleString(undefined, { maximumFractionDigits: v >= 100 ? 0 : 1, minimumFractionDigits: v >= 100 ? 0 : 1 })}` : "n/a");

function Tip({ active, payload, label, items, unit }) {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload || {};
  const rows = items.filter((s) => isNum(d[s.k]) && d[s.k] > 0);
  const total = rows.reduce((a, s) => a + d[s.k], 0);
  return (
    <div className="nz-tip" role="presentation">
      <div className="nz-tip__t">{label}</div>
      {rows.map((s) => <div key={s.k} className="nz-tip__r"><span className="nz-tip__dot" style={{ background: s.color }} />{s.name}<b className="nz-num">{kwhTxt(d[s.k])} {unit}</b></div>)}
      {rows.length > 1 ? <div className="nz-tip__r" style={{ marginTop: 4 }}>Total<b className="nz-num">{kwhTxt(total)} {unit}</b></div> : null}
    </div>
  );
}

// Month (daily bars) or Year (monthly bars) by PV string. date = "YYYY-MM" or "YYYY". No underperformer warnings by design.
export function StringsSection({ plantId, kind, date }) {
  const { nameOf, canBackfill, refresh: refreshLabels } = useStringLabels();
  const range = periodRange(kind, date);
  const api = useApi("strings_energy", { plantId, from: range && range.from, to: range && range.to }, { enabled: Boolean(plantId && range) });
  const [hidden, setHidden] = useLocalState(`noah_strings_hidden:${plantId}`, []);
  const [fill, setFill] = useState(null); // {running, stored, note}
  const d = api.data;
  const hide = Array.isArray(hidden) ? hidden : [];

  const model = useMemo(() => {
    if (!d) return null;
    const invIdx = Object.fromEntries((d.inverters || []).map((i, n) => [i.sn, n]));
    const invName = Object.fromEntries((d.inverters || []).map((i) => [i.sn, i.label]));
    const items = (d.strings || []).map((s, n) => ({ k: `s${n}`, key: `${s.sn}:${s.mppt}`, sn: s.sn, mppt: s.mppt, inv: invName[s.sn] || s.sn.slice(-4), color: stringColor(s.mppt, invIdx[s.sn] || 0), name: `${invName[s.sn] || s.sn.slice(-4)} ${nameOf(s.sn, s.mppt)}`, str: s }))
      .sort((a, b) => (invIdx[a.sn] ?? 0) - (invIdx[b.sn] ?? 0) || a.mppt - b.mppt);
    const src = kind === "month" ? d.byDay : d.byMonth;
    const by = new Map((src || []).map((r) => [kind === "month" ? r.day : r.month, r]));
    const cats = kind === "month" ? dateRange(range.from, range.to, 31).map((x) => ({ id: x, t: String(Number(x.slice(8))) })) : MONTHS.map((m, i) => ({ id: `${date}-${String(i + 1).padStart(2, "0")}`, t: m }));
    const rows = cats.map((c) => { const r = by.get(c.id) || {}; return { t: c.t, ...Object.fromEntries(items.map((s) => [s.k, r[s.key] || 0])) }; });
    return { items, rows, invs: (d.inverters || []).filter((i) => items.some((s) => s.sn === i.sn)) };
  }, [d, kind, date, range, nameOf]);

  const toggle = (key) => setHidden(hide.includes(key) ? hide.filter((x) => x !== key) : [...hide, key]);
  const toggleInv = (sn) => {
    const keys = model.items.filter((s) => s.sn === sn).map((s) => s.key);
    const allHidden = keys.every((k) => hide.includes(k));
    setHidden(allHidden ? hide.filter((k) => !keys.includes(k)) : [...new Set([...hide, ...keys])]);
  };

  async function backfill() {
    let to = null, stored = 0;
    setFill({ running: true, stored: 0, note: "Starting" });
    try {
      for (let i = 0; i < 12; i++) {
        const r = await noahApi("strings_backfill", { plantId, days: 30, ...(to ? { to } : {}) });
        stored += r.stored || 0;
        setFill({ running: true, stored, note: r.remaining ? `${r.remaining} inverter days left` : "Finishing" });
        if (!r.remaining || !r.nextTo) break;
        to = r.nextTo;
      }
      setFill(null); toast(stored ? `Backfill done: ${stored} inverter days stored` : "Backfill done: nothing new to store");
      api.refresh(); refreshLabels();
    } catch (e) { setFill(null); toast(e.message || "Backfill failed", { tone: "error" }); }
  }

  if (!range) return null;
  const backfillBtn = canBackfill ? (
    <div className="nz-strings__backfill">
      <button type="button" className="nz-btn nz-btn--secondary" onClick={backfill} disabled={Boolean(fill)}>{fill ? "Backfilling..." : "Backfill 30 days"}</button>
      {fill ? <span className="nz-small nz-muted" role="status"><progress className="nz-progress" aria-label="Backfill progress" /> {fill.stored} stored. {fill.note}</span> : <span className="nz-small nz-muted">Admin. Reads each inverter's history from Sol-Ark and stores string energy.</span>}
    </div>
  ) : null;

  if (api.loading) return <><Skel h={44} /><Skel h={320} /></>;
  if (api.error) return <><ErrorNote error={api.error} onRetry={api.refresh} />{backfillBtn}</>;
  if (!model || !model.items.length) {
    return <section className="nz-card"><EmptyState icon="chart" title="No string energy stored for this period">String energy is collected each night for the day before. {canBackfill ? "Use Backfill to fill in the last 30 days." : "Ask an admin to backfill older days."}</EmptyState>{backfillBtn}</section>;
  }
  const live = model.items.filter((s) => !hide.includes(s.key));
  const allSized = model.items.every((s) => s.str.kw_dc);
  const unit = "kWh";
  return (
    <div className="nz-stack">
      <section className="nz-card nz-strings" aria-label={`Strings ${kind} chart`}>
        <div className="nz-invsel" role="group" aria-label="String inverters">
          {model.invs.map((i) => {
            const on = model.items.some((s) => s.sn === i.sn && !hide.includes(s.key));
            return <button key={i.sn} type="button" className="nz-invpill" aria-pressed={on} onClick={() => toggleInv(i.sn)}><span className="nz-invpill__t">{i.label}</span><span className="nz-invpill__s nz-mono">{i.sn.slice(-8)}</span></button>;
          })}
        </div>
        <div className="nz-chips nz-strings__chips" role="group" aria-label="Strings">
          {model.items.map((s) => (
            <button key={s.key} type="button" className="nz-legend__item" aria-pressed={!hide.includes(s.key)} onClick={() => toggle(s.key)}><span className="nz-legend__sw" style={{ background: s.color }} />{s.name}</button>
          ))}
        </div>
        <div className="nz-chart" role="img" aria-label={`${kind === "year" ? "Year" : "Month"} chart: ${unit} per PV string, stacked.`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={model.rows} stackOffset="sign" barCategoryGap="20%" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--nz-border)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="t" tick={{ fill: "currentColor", fontSize: 12 }} stroke="var(--nz-border)" interval={kind === "month" ? "preserveStartEnd" : 0} minTickGap={8} />
              <YAxis tick={{ fill: "currentColor", fontSize: 12 }} stroke="var(--nz-border)" tickFormatter={(v) => String(Math.round(v * 10) / 10)} width={40} />
              <ReferenceLine y={0} stroke="var(--nz-faint)" />
              <Tooltip cursor={false} content={<Tip items={live} unit={unit} />} />
              {live.map((s) => <Bar key={s.k} dataKey={s.k} name={s.name} stackId="a" fill={s.color} stroke="var(--nz-surface)" strokeWidth={0.5} maxBarSize={kind === "year" ? 44 : 22} activeBar={false} isAnimationActive={false} />)}
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>
      <section className="nz-card" aria-label="String totals">
        <div className="nz-table-wrap">
          <table className="nz-table nz-strings__table">
            <caption className="nz-sr">String energy for the period</caption>
            <thead><tr><th scope="col">String</th><th scope="col" className="is-num">kWh</th>{allSized ? <th scope="col" className="is-num">kWh per kW</th> : null}<th scope="col" className="is-num">Share</th></tr></thead>
            <tbody>
              {model.items.map((s) => (
                <tr key={s.key} className={hide.includes(s.key) ? "is-dim" : ""}>
                  <td><span className="nz-legend__sw nz-strings__sw" style={{ background: s.color }} />{s.name}<span className="nz-row__sub nz-mono">{s.sn.slice(-8)} #{s.mppt}</span></td>
                  <td className="is-num nz-num">{kwhTxt(s.str.kwh)}</td>
                  {allSized ? <td className="is-num nz-num">{kwhTxt(s.str.kwh_per_kw)}</td> : null}
                  <td className="is-num nz-num">{s.str.share != null ? `${Math.round(s.str.share * 100)}%` : "n/a"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th scope="row">Total</th><td className="is-num nz-num">{kwhTxt(d.total)}</td>{allSized ? <td /> : null}<td /></tr></tfoot>
          </table>
        </div>
        {!allSized ? <p className="nz-caption nz-muted" style={{ marginTop: 8 }}>Add a DC size for every string in Settings, Strings to see kWh per kW.</p> : null}
        {backfillBtn}
      </section>
    </div>
  );
}
