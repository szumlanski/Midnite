import { useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { downloadJson } from "@/lib/noah/format";
import { Field } from "./ui";
import { Icon } from "./Icon";
import { HubLinkCard } from "./HubLinkCard";
import { toast } from "./Alerts";

const MAX_SHOWN = 20000;

// Captures raw Sol-Ark responses for one plant (admin only) and saves them as a JSON download.
export async function downloadAllData(plant) {
  if (!plant) return;
  try {
    const r = await noahApi("diagnostics", { plantId: plant.id, siteName: plant.name });
    downloadJson(`noah-diagnostics-${plant.id}.json`, r);
    toast("All data downloaded");
  } catch (e) { toast(e.message || "Download failed", { tone: "error" }); }
}

export function AdminTools({ plant }) {
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("/api/v1/plants");
  const [query, setQuery] = useState('{"page":1,"limit":10}');
  const [out, setOut] = useState("");
  const [err, setErr] = useState("");
  const [sweep, setSweep] = useState(null);
  const [sweeping, setSweeping] = useState("");
  const [live, setLive] = useState({ busy: false, key: null, error: "" });
  const [scan, setScan] = useState({ busy: false, text: "", error: false });

  // Bounded endpoint sweep (up to ~50 s). The full result is saved server side (noah_diagnostics, site_name "sweep:<group>").
  async function probe(group) {
    if (!plant) return;
    setSweeping(group); setSweep(null);
    try {
      const r = await noahApi("sweep", { plantId: plant.id, group });
      setSweep({ group, hitCount: r.hitCount, probed: r.probed, top: r.top || [], saved: Boolean(r.id) });
    } catch (e) { toast(e.message || "Probe failed", { tone: "error" }); }
    finally { setSweeping(""); }
  }

  // Loops the paramscan cursor (each call is bounded to ~45 s server side) until every id from 1 to 1500 has been tried.
  async function scanParams() {
    if (!plant) return;
    const TO = 1500;
    const found = new Map();
    let from = 1, stalls = 0;
    setScan({ busy: true, text: `Scanning 1 to ${TO}...`, error: false });
    try {
      while (from) {
        const r = await noahApi("paramscan", { plantId: plant.id, from, to: TO });
        for (const p of r.params || []) found.set(p.id, p);
        if (r.saveError) throw new Error(`Found ${found.size} but the catalog table refused the save: ${r.saveError}`);
        if (r.done || !r.next) { from = 0; break; }
        stalls = r.next <= from ? stalls + 1 : 0;
        if (stalls >= 3) throw new Error(`Scan stopped at ${r.next} (no progress). ${found.size} parameters saved so far.`);
        from = r.next;
        setScan({ busy: true, text: `Scanning ${from} of ${TO}... ${found.size} found`, error: false });
      }
      setScan({ busy: false, text: found.size ? `Saved ${found.size} parameters. Tell Claude.` : "Sol-Ark answered no parameter ids. Check the saved paramscan diagnostics, then tell Claude.", error: !found.size });
    } catch (e) { setScan({ busy: false, text: e.message || "Scan failed", error: true }); }
  }

  // Saves a "livecheck" row (plant flow raw, inverter blocks, Comm Hub reading, balance residual and gate) and shows the five key numbers.
  async function checkLive() {
    if (!plant) return;
    setLive({ busy: true, key: null, error: "" });
    try {
      const r = await noahApi("livecheck", { plantId: plant.id });
      setLive({ busy: false, key: r.key || {}, error: "", saved: Boolean(r.id) });
    } catch (e) { setLive({ busy: false, key: null, error: e.message || "Check failed" }); }
  }

  async function diag() {
    if (!plant) return;
    setBusy(true);
    try {
      const r = await noahApi("diagnostics", { plantId: plant.id, siteName: plant.name });
      downloadJson(`noah-diagnostics-${plant.id}.json`, r);
      toast("Diagnostics downloaded");
    } catch (e) { toast(e.message || "Diagnostics failed", { tone: "error" }); }
    finally { setBusy(false); }
  }

  async function run(e) {
    e.preventDefault();
    setErr(""); setOut("");
    let q;
    if (query.trim()) { try { q = JSON.parse(query); } catch { setErr("Query must be valid JSON, for example {\"page\":1}."); return; } }
    setBusy(true);
    try {
      const r = await noahApi("raw", { path: path.trim(), query: q });
      const text = JSON.stringify(r && r.data !== undefined ? r.data : r, null, 2);
      setOut(text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}\n... truncated (${text.length} chars)` : text);
    } catch (e2) { setErr(e2.message || "Request failed"); }
    finally { setBusy(false); }
  }

  return (
    <div className="nz-stack">
      <HubLinkCard plant={plant} />
      <section>
        <h3 className="nz-section">Diagnostics</h3>
        <p className="nz-small nz-muted" style={{ marginBottom: 10 }}>
          Captures raw Sol-Ark responses for one plant so response shapes can be checked. Passwords are never included.
        </p>
        <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={diag} disabled={busy || !plant}>
          <Icon name="download" size={16} />{plant ? `Download diagnostics for ${plant.name}` : "Open a plant first"}
        </button>
      </section>
      <section>
        <h3 className="nz-section">Live readings</h3>
        <p className="nz-small nz-muted" style={{ marginBottom: 10 }}>Reads the plant flow, every inverter and the Comm Hub at the same moment, checks that the inverter side balances, and saves it.</p>
        <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={checkLive} disabled={live.busy || !plant}>{live.busy ? "Checking..." : "Check live readings"}</button>
        <div aria-live="polite">
          {live.error ? <p className="nz-formerr" style={{ marginTop: 10 }} role="alert">{live.error}</p> : null}
          {live.key ? (
            <>
              <p className="nz-small" style={{ marginTop: 10 }}>{live.saved ? "Saved. Tell Claude." : "Not saved."}</p>
              <ul className="nz-group" aria-label="Key numbers">
                {[["Home", live.key.homeW], ["Solar", live.key.solarW], ["Inverter battery (+ discharging)", live.key.inverterBatteryW], ["Comm Hub pack current x V (partial, + charging)", live.key.hubBankW], ["Balance residual", live.key.residualW]].map(([label, v]) => (
                  <li key={label} className="nz-row"><span className="nz-row__label">{label}</span><span className="nz-row__value nz-num">{Number.isFinite(v) ? `${Math.round(v).toLocaleString()} W` : "n/a"}</span></li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      </section>
      <section>
        <h3 className="nz-section">Endpoint probes</h3>
        <p className="nz-small nz-muted" style={{ marginBottom: 10 }}>Tries many paths and query parameters on both Sol-Ark hosts. Takes up to a minute.</p>
        <div className="nz-stack">
          <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={() => probe("faults")} disabled={Boolean(sweeping) || !plant}>{sweeping === "faults" ? "Probing..." : "Probe fault endpoints"}</button>
          <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={() => probe("inverter")} disabled={Boolean(sweeping) || !plant}>{sweeping === "inverter" ? "Probing..." : "Probe inverter day endpoints"}</button>
          <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={() => probe("plant")} disabled={Boolean(sweeping) || !plant}>{sweeping === "plant" ? "Probing..." : "Probe plant detail (time zone)"}</button>
          <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={() => probe("inverterday")} disabled={Boolean(sweeping) || !plant}>{sweeping === "inverterday" ? "Probing..." : "Probe inverter day columns"}</button>
        </div>
        <div aria-live="polite">
          {sweep ? (
            <>
              <p className="nz-small" style={{ marginTop: 10 }}><b className="nz-num">{sweep.hitCount}</b> hit{sweep.hitCount === 1 ? "" : "s"} from {sweep.probed} requests. {sweep.saved ? "Saved. Tell Claude." : "Not saved."}</p>
              {sweep.top.length ? (
                <ul className="nz-group" aria-label="Top results">
                  {sweep.top.map((h, i) => (
                    <li key={i} className="nz-row">
                      <span className="nz-row__label nz-mono nz-small" style={{ overflowWrap: "anywhere" }}>{h.path}<span className="nz-row__sub">{h.query ? new URLSearchParams(Object.entries(h.query).map(([k, v]) => [k, String(v)])).toString() : "no params"}{h.base ? ` · ${h.base.replace("https://", "")}` : ""}</span></span>
                      <span className="nz-row__value">{h.hit ? "200 data" : h.httpStatus || "error"}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      </section>
      <section>
        <h3 className="nz-section">Inverter parameters</h3>
        <p className="nz-small nz-muted" style={{ marginBottom: 10 }}>Finds which numeric parameter ids the per-inverter day endpoint answers and saves their names. Run this once; the Explorer and the Day chart use the result. Takes a few minutes.</p>
        <button type="button" className="nz-btn nz-btn--secondary nz-btn--wrap" onClick={scanParams} disabled={scan.busy || !plant}>{scan.busy ? "Scanning..." : "Scan inverter parameters (1 to 1500)"}</button>
        <div aria-live="polite">{scan.text ? <p className={scan.error ? "nz-formerr" : "nz-small"} style={{ marginTop: 10 }} role={scan.error ? "alert" : undefined}>{scan.text}</p> : null}</div>
      </section>
      <section>
        <h3 className="nz-section">Raw API runner</h3>
        <form onSubmit={run} noValidate>
          <Field label="Path (must start with /api/v1/)" id="raw-path"><input id="raw-path" className="nz-input nz-mono" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} autoCapitalize="none" /></Field>
          <Field label="Query (JSON, optional)" id="raw-query"><textarea id="raw-query" className="nz-input nz-mono" rows={2} value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} /></Field>
          <div aria-live="polite">{err ? <p className="nz-formerr" role="alert">{err}</p> : null}</div>
          <button type="submit" className="nz-btn nz-btn--primary" disabled={busy || !path}>{busy ? "Running..." : "Run GET"}</button>
        </form>
        {out ? <pre className="nz-pre" tabIndex={0} aria-label="Response">{out}</pre> : null}
      </section>
    </div>
  );
}
