import { useEffect, useMemo, useState } from "react";
import { useApi, useNow } from "@/lib/noah/hooks";
import { downloadJson, isNum } from "@/lib/noah/format";
import { flatten, fieldRows, bankLines, DAY_IDS, DAY_ID_NAMES, GAP_W } from "@/lib/noah/recon";
import { ymdAdd } from "@/lib/noah/hubmath";
import { Skel, Tabs } from "./ui";
import { Icon } from "./Icon";
import { toast } from "./Alerts";

// Raw reconciliation (admin debug). Every raw number from one coherent fetch plus every derived balance. Nothing is fixed or hidden.
// Open state is remembered in localStorage `noah_debug_recon`; the header "..." menu opens it through openRecon().
const KEY = "noah_debug_recon";
const EVT = "noah:recon";
export function openRecon() {
  try { localStorage.setItem(KEY, "true"); } catch { /* storage blocked */ }
  try { window.dispatchEvent(new Event(EVT)); } catch { /* no window */ }
  setTimeout(() => { try { document.getElementById("noah-recon")?.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* ignore */ } }, 350);
}
const readOpen = () => { try { return localStorage.getItem(KEY) === "true"; } catch { return false; } };

const MISSING = <span className="nz-recon__miss">missing</span>;
const hms = (ms) => (Number.isFinite(ms) ? new Date(ms).toLocaleTimeString([], { hour12: false }) + "." + String(ms % 1000).padStart(3, "0") : null);
const w = (v) => (Number.isFinite(v) ? `${v > 0 ? "+" : ""}${Math.round(v).toLocaleString()} W` : null);
const cell = (v) => {
  if (v === undefined || v === null || v === "") return MISSING;
  if (typeof v === "boolean") return String(v);
  return typeof v === "number" ? String(v) : String(v);
};
const sec = (s) => (Number.isFinite(s) ? `${s} s` : null);

function Section({ title, hint, children }) {
  return (
    <section className="nz-recon__sec">
      <h4 className="nz-recon__h">{title}</h4>
      {hint ? <p className="nz-caption nz-muted nz-recon__hint">{hint}</p> : null}
      {children}
    </section>
  );
}

function KV({ rows, label }) {
  return (
    <div className="nz-recon__scroll">
      <table className="nz-recon__t" aria-label={label}>
        <tbody>{rows.map(([k, v], i) => <tr key={`${k}-${i}`}><th scope="row">{k}</th><td className="nz-num">{cell(v)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

function SourcesTable({ sources, now }) {
  return (
    <div className="nz-recon__scroll">
      <table className="nz-recon__t" aria-label="Sources and ages">
        <thead><tr><th scope="col">Source</th><th scope="col">Fetched</th><th scope="col">Its own time</th><th scope="col">Own age</th><th scope="col">Fetch age</th><th scope="col">State</th></tr></thead>
        <tbody>
          {sources.map((s, i) => {
            const fetchAge = Number.isFinite(s.fetchedAt) && now ? Math.max(0, Math.round((now - s.fetchedAt) / 1000)) : null;
            return (
              <tr key={`${s.name}-${i}`}>
                <th scope="row">{s.name}</th>
                <td className="nz-num">{cell(hms(s.fetchedAt))}</td>
                <td className="nz-num">{s.ownTime != null ? <>{String(s.ownTime)}<span className="nz-recon__sub"> {s.ownTimeKey}{s.ownTimeNote ? `, ${s.ownTimeNote}` : ""}</span></> : MISSING}</td>
                <td className="nz-num">{cell(sec(s.ownTimeAgeSec))}</td>
                <td className="nz-num">{cell(sec(fetchAge))}</td>
                <td>{s.ok ? "ok" : <span className="nz-recon__bad">{s.error || "failed"}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PerInverter({ invs }) {
  const maps = useMemo(() => invs.map((i) => {
    const out = [];
    flatten(i.item, "list", out);
    for (const k of ["input", "output", "grid", "load", "battery", "gen"]) {
      const b = i.blocks[k];
      if (b && b.raw != null) flatten(b.raw, k, out);
      else out.push([`${k}`, b && b.error ? `error: ${b.error}` : null]);
    }
    for (const id of DAY_IDS) {
      const s = i.day && i.day.latest ? i.day.latest[id] : null;
      out.push([`day.${id} ${DAY_ID_NAMES[id] || ""}`.trim(), s ? `${s.value} @ ${s.time}` : null]);
    }
    if (i.day && i.day.error) out.push(["day.error", i.day.error]);
    out.push(["time.updateAt (UTC)", i.time.updateAt], ["time.local " + (i.time.localTimeKey || ""), i.time.localTime], ["time.local minus UTC (h)", i.time.localMinusUtcHours]);
    return out;
  }), [invs]);
  const rows = useMemo(() => fieldRows(maps), [maps]);
  let last = "";
  return (
    <div className="nz-recon__scroll">
      <table className="nz-recon__t nz-recon__t--wide" aria-label="Per inverter raw fields">
        <thead><tr><th scope="col">Field</th>{invs.map((i) => <th scope="col" key={i.sn}>{i.label}<span className="nz-recon__sub"> {String(i.sn).slice(-6)}</span></th>)}</tr></thead>
        <tbody>
          {rows.map((r) => {
            const grp = r.path.split(/[.[]/)[0];
            const head = grp !== last ? (last = grp) : null;
            return [
              head ? <tr key={`g-${grp}`} className="nz-recon__grp"><th scope="colgroup" colSpan={invs.length + 1}>{grp}</th></tr> : null,
              <tr key={r.path}><th scope="row">{r.path}</th>{r.cells.map((v, n) => <td key={n} className="nz-num">{cell(v)}</td>)}</tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function HubSection({ hub }) {
  if (!hub || !hub.linked) return <p className="nz-small nz-muted">{hub && hub.error ? `Comm Hub read failed: ${hub.error}` : "Comm Hub: not linked for this plant."}</p>;
  const l = hub.latest, a60 = hub.avg60, a5 = hub.avg5m;
  const rawRows = hub.latestRaw ? flatten(hub.latestRaw) : [];
  return (
    <>
      <KV label="Comm Hub summary" rows={[
        ["hub", `${hub.hubName || "?"} / ${hub.siteName || "?"}`],
        ["latest recorded_at", l && l.recordedAt], ["age", l && sec(l.ageSec)], ["rows in the last 5 min", hub.rowsInWindow],
        ["latest V", l && l.volts], ["latest A (+ charging)", l && l.amps], ["latest W = V * A (+ charging)", l && w(l.watts)], ["latest SOC %", l && l.soc], ["latest remaining Ah", l && l.remainingAh],
        [`mean last 60 s (n=${a60.n})`, a60.n ? `${a60.amps} A, ${a60.volts} V, ${w(a60.watts)} (mean of V*A), ${w(a60.wattsOfMeans)} (V mean * A mean)` : null],
        [`mean last 5 min (n=${a5.n})`, a5.n ? `${a5.amps} A, ${a5.volts} V, ${w(a5.watts)} (mean of V*A), ${w(a5.wattsOfMeans)} (V mean * A mean)` : null],
        ...(Object.keys(hub.picked || {}).length ? Object.entries(hub.picked).map(([k, v]) => [`row.${k} (window / sample / min / max)`, v]) : [["row window / sample_count / min,max current", null]]),
      ]} />
      <h5 className="nz-recon__h2">Latest row, every column as received</h5>
      <KV label="Comm Hub latest row raw" rows={rawRows.length ? rawRows : [["row", null]]} />
    </>
  );
}

function Recon({ lines }) {
  return (
    <div className="nz-recon__scroll">
      <table className="nz-recon__t nz-recon__t--wide" aria-label="Reconciliation lines">
        <thead><tr><th scope="col">Line</th><th scope="col">Value</th><th scope="col">Residual</th><th scope="col">Formula</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id} className={l.gap ? "nz-recon__gaprow" : ""}>
              <th scope="row">{l.id}<span className="nz-recon__sub"> {l.title}</span></th>
              <td className="nz-num">{l.textOnly ? null : cell(w(l.value))}</td>
              <td className="nz-num">{l.textOnly ? null : l.residual == null ? MISSING : <>{w(l.residual)}{l.gap ? <b className="nz-recon__gap"> gap</b> : null}</>}</td>
              <td className="nz-recon__formula">
                {l.formula}
                {l.a !== undefined || l.b !== undefined ? <span className="nz-recon__sub"> A = {cell(w(l.a))}, B = {cell(w(l.b))}</span> : null}
                {l.amps != null ? <span className="nz-recon__sub"> = {l.amps} A at {l.packV} V</span> : null}
                {l.note ? <span className="nz-recon__warn"> {l.note}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function R7({ rows }) {
  const k = [["pv", "PV input"], ["output", "AC output"], ["load", "Load"], ["battery", "Battery (+ dis)"], ["grid", "Grid (+ imp)"], ["residual", "pv + grid + battery - load"]];
  return (
    <div className="nz-recon__scroll">
      <table className="nz-recon__t nz-recon__t--wide" aria-label="R7 per inverter balance">
        <thead><tr><th scope="col">R7</th>{rows.map((r, i) => <th scope="col" key={r.sn || i}>INV-{i + 1}<span className="nz-recon__sub"> {String(r.sn || "").slice(-6)}</span></th>)}</tr></thead>
        <tbody>
          {k.map(([f, name]) => (
            <tr key={f}><th scope="row">{name}</th>{rows.map((r, i) => <td key={i} className="nz-num">{r[f] == null ? MISSING : <>{w(r[f]).replace("+", f === "residual" ? "+" : "")}{f === "residual" && r.gap ? <b className="nz-recon__gap"> gap</b> : null}</>}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const BANK_WINDOWS = [{ id: "30", label: "30 min" }, { id: "60", label: "1 h" }, { id: "180", label: "3 h" }, { id: "720", label: "12 h" }];
const kwh2 = (v) => (isNum(v) ? `${v > 0 ? "+" : ""}${v.toFixed(2)}` : null);

// SOC based bank balance: R8 and R9 for the chosen window plus the hourly table of the last 24 h (bank kWh from remaining Ah, which moves in 24 Ah steps).
function BankSection({ plantId }) {
  const [win, setWin] = useState("60");
  const bank = useApi("bankbalance", { plantId, windowMin: Number(win) }, { pollMs: 60000 });
  const today = useApi("bankbalance_hourly", { plantId }, { pollMs: 300000 });
  const todayDate = today.data && today.data.linked ? today.data.date : null;
  const yday = useApi("bankbalance_hourly", { plantId, date: todayDate ? ymdAdd(todayDate, -1) : null }, { enabled: Boolean(todayDate) });
  const lines = bank.data && bank.data.linked ? bankLines(bank.data) : [];
  const t = today.data && today.data.linked ? today.data : null, y = yday.data && yday.data.linked ? yday.data : null;
  const rows = [...(y ? y.rows.map((r) => ({ ...r, date: y.date })) : []), ...(t ? t.rows.map((r) => ({ ...r, date: t.date })) : [])].slice(-24);
  const sum = (k) => { const v = rows.map((r) => r[k]).filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const unlinked = (bank.data && bank.data.linked === false) || (today.data && today.data.linked === false);
  return (
    <Section title="Bank balance from SOC" hint="Bank power = slope of the Comm Hub remaining Ah times pack V. Plus is charging the bank. The hub pack current undercounts at low current, so it is shown only for comparison.">
      {unlinked ? <p className="nz-small nz-muted">Comm Hub: not linked for this plant.</p> : (
        <>
          <Tabs className="nz-tabs--block" label="Bank balance window" value={win} onChange={setWin} tabs={BANK_WINDOWS} />
          {bank.error ? <p className="nz-formerr" role="alert">{bank.error.message || "Bank balance failed"}</p> : null}
          {lines.length ? (
            <div className="nz-recon__scroll">
              <table className="nz-recon__t nz-recon__t--wide" aria-label="Bank balance lines R8 and R9">
                <thead><tr><th scope="col">Line</th><th scope="col">Value</th><th scope="col">Residual</th><th scope="col">Formula</th></tr></thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.id}>
                      <th scope="row">{l.id}<span className="nz-recon__sub"> {l.title}</span></th>
                      <td className="nz-num">{l.textOnly ? null : cell(w(l.value))}</td>
                      <td className="nz-num">{l.textOnly ? null : l.residual == null ? MISSING : w(l.residual)}</td>
                      <td className="nz-recon__formula">{l.formula}
                        {!l.textOnly ? <span className="nz-recon__sub"> Sol-Ark inverters = {cell(w(l.a))}, hub current = {cell(w(l.b))}</span> : null}
                        {l.note ? <span className="nz-recon__warn"> {l.note}</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : bank.loading ? null : <p className="nz-small nz-muted">No bank balance for this window yet.</p>}
          <h5 className="nz-recon__h2">Hourly, last 24 h (site time, kWh, plus = charging)</h5>
          <div className="nz-recon__scroll">
            <table className="nz-recon__t nz-recon__t--wide" aria-label="Hourly bank balance">
              <thead><tr><th scope="col">Hour</th><th scope="col">Bank (SOC)</th><th scope="col">Change Ah</th><th scope="col">Sol-Ark</th><th scope="col">Unaccounted</th><th scope="col">Hub current</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.date}-${r.hour}`}>
                    <th scope="row">{r.date.slice(5)} {r.label}</th>
                    <td className="nz-num">{cell(kwh2(r.bankKwh))}</td><td className="nz-num">{cell(isNum(r.dAh) ? (r.dAh > 0 ? "+" : "") + Math.round(r.dAh) : null)}</td>
                    <td className="nz-num">{cell(kwh2(r.inverterKwh))}</td><td className="nz-num">{cell(kwh2(r.unaccountedKwh))}</td><td className="nz-num">{cell(kwh2(r.hubCurrentKwh))}</td>
                  </tr>
                ))}
                {rows.length ? (
                  <tr className="nz-recon__grp"><th scope="row">Total</th><td className="nz-num">{cell(kwh2(sum("bankKwh")))}</td><td className="nz-num">{cell(isNum(sum("dAh")) ? Math.round(sum("dAh")) : null)}</td><td className="nz-num">{cell(kwh2(sum("inverterKwh")))}</td><td className="nz-num">{cell(kwh2(sum("unaccountedKwh")))}</td><td className="nz-num">{cell(kwh2(sum("hubCurrentKwh")))}</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="nz-caption nz-muted">{(t && t.note) || "Bank kWh comes from remaining Ah, which moves in steps of about 24 Ah (about 1.3 kWh), so single hours are coarse."}</p>
        </>
      )}
    </Section>
  );
}

export function ReconPanel({ plantId }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(readOpen());
    const on = () => setOpen(readOpen());
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  const toggle = () => { const n = !open; setOpen(n); try { localStorage.setItem(KEY, String(n)); } catch { /* ignore */ } };
  const api = useApi("livecheck", { plantId, save: false }, { pollMs: 10000, enabled: open && Boolean(plantId) });
  const now = useNow(1000);
  const payload = api.data && api.data.payload;
  const recon = payload && payload.recon;
  const full = useMemo(() => (payload ? { capturedAt: new Date(api.at).toISOString(), plantId, ...payload } : null), [payload, api.at, plantId]);
  const json = useMemo(() => (open && full ? JSON.stringify(full, null, 2) : ""), [open, full]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(json); toast("JSON copied"); } catch { toast("Copy failed. Use Download JSON.", { tone: "error" }); }
  };
  const stamp = full ? full.capturedAt.replace(/[:.]/g, "-") : "";
  const ageSec = api.at ? Math.max(0, Math.round((now - api.at) / 1000)) : null;

  return (
    <section id="noah-recon" className="nz-card nz-recon" aria-label="Raw reconciliation">
      <div className="nz-card__head">
        <h3 className="nz-card__title">Raw reconciliation</h3>
        <button type="button" className="nz-btn nz-btn--ghost" onClick={toggle} aria-expanded={open}>{open ? "Hide" : "Show"}</button>
      </div>
      {!open ? <p className="nz-caption nz-muted">Admin debug. Every raw Sol-Ark and Comm Hub number and every balance, refreshed every 10 s while open.</p> : null}
      {open ? (
        <div aria-live="polite">
          <div className="nz-recon__bar">
            <button type="button" className="nz-btn nz-btn--secondary" onClick={copy} disabled={!json}>Copy JSON</button>
            <button type="button" className="nz-btn nz-btn--secondary" onClick={() => downloadJson(`noah-recon-${plantId}-${stamp}.json`, full)} disabled={!full}><Icon name="download" size={16} />Download JSON</button>
            <button type="button" className="nz-btn nz-btn--ghost" onClick={api.refresh}><Icon name="refresh" size={16} />Refresh</button>
            <span className="nz-caption nz-muted nz-num">{ageSec != null ? `fetched ${ageSec} s ago${payload && payload.fetchMs ? `, took ${payload.fetchMs} ms` : ""}` : api.loading ? "fetching" : ""}</span>
          </div>
          {api.error ? <p className="nz-formerr" role="alert">{api.error.message || "Reading failed"} {api.data ? "(showing the last reading)" : ""}</p> : null}
          {!recon && api.loading ? <div className="nz-stack"><Skel h={120} /><Skel h={200} /></div> : null}
          {recon ? (
            <>
              <p className="nz-caption nz-muted">{recon.signs}</p>
              <Section title="Sources and ages" hint="Fetched = when our request finished. Its own time = the timestamp inside the answer.">
                <SourcesTable sources={recon.sources} now={now} />
              </Section>
              <Section title="Plant flow raw" hint="Every field exactly as received.">
                {recon.flow.error ? <p className="nz-formerr">{recon.flow.error}</p> : null}
                <KV label="Plant flow raw fields" rows={recon.flow.raw ? flatten(recon.flow.raw) : [["flow", null]]} />
                <h5 className="nz-recon__h2">Normalized (what the app uses)</h5>
                <KV label="Plant flow normalized" rows={recon.flow.normalized ? [
                  ["pv (dc + micro floored)", recon.flow.normalized.pv], ["pvPower (dc)", recon.flow.normalized.pvDc], ["micro (floored under 100 W)", recon.flow.normalized.micro], ["minPower raw", recon.computed.microRaw],
                  ["load", recon.flow.normalized.load], ["grid (+ import)", recon.flow.normalized.grid], ["battery (+ discharging)", recon.flow.normalized.battery], ["gen", recon.flow.normalized.gen], ["soc", recon.flow.normalized.soc],
                ] : [["flow", null]]} />
              </Section>
              <Section title="Per inverter" hint="Every raw field of every block. Scroll sideways on a phone.">
                {recon.inverters.length ? <PerInverter invs={recon.inverters} /> : <p className="nz-small nz-muted">No inverters returned.</p>}
              </Section>
              <Section title="Comm Hub"><HubSection hub={recon.hub} /></Section>
              <BankSection plantId={plantId} />
              <Section title="Reconciliation" hint={`Residuals over ${GAP_W} W are labelled gap. Sums are plain additions of the raw numbers.`}>
                <KV label="Computed sums" rows={[
                  ["sumPvInput", recon.computed.sumPvInput], ["sumPvInput.pac only", recon.computed.sumPvInputPac], ["sum of string ppv", recon.computed.sumPvStrings],
                  ["sumOutputPac", recon.computed.sumOutputPac], ["sumLoadTotalPower", recon.computed.sumLoadTotalPower], ["sumLoadLegs (vip power)", recon.computed.sumLoadLegs],
                  ["sumGridPac", recon.computed.sumGridPac], ["sumGenPac", recon.computed.sumGenPac],
                  ["sumBatteryPower (as received, + discharging)", recon.computed.sumBatteryPower], ["sumBatteryCurrent", recon.computed.sumBatteryCurrent],
                  ["Comm Hub pack current x V (partial, + charging)", recon.computed.hubChargeW], ["same, 60 s mean", recon.computed.hubChargeW60s], ["same in Noah sign (partial)", recon.computed.hubNoahSign],
                ]} />
                <Recon lines={recon.reconciliation} />
                <R7 rows={recon.perInverter} />
              </Section>
              <Section title="Raw JSON">
                <details><summary className="nz-small">Show the whole object ({json.length.toLocaleString()} characters)</summary><pre className="nz-pre nz-pre--tall" tabIndex={0} aria-label="Raw JSON">{json}</pre></details>
              </Section>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
