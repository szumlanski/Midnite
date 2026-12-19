import { useEffect, useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { fmtAgo } from "@/lib/noah/format";
import { Field } from "./ui";
import { confirmAlert, toast } from "./Alerts";

// Admin: link the open plant to a FourScoped Comm Hub site (noah_hub_links), or unlink it. Shows the last reading age.
export function HubLinkCard({ plant }) {
  const [st, setSt] = useState({ loading: true, sites: [], link: null, error: "" });
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const pid = plant ? plant.id : null;

  async function load() {
    if (!pid) { setSt({ loading: false, sites: [], link: null, error: "" }); return; }
    try {
      const r = await noahApi("hublinks", { plantId: pid });
      setSt({ loading: false, sites: r.sites || [], link: r.link && r.link.linked ? r.link : null, error: "" });
    } catch (e) { setSt({ loading: false, sites: [], link: null, error: e.message || "Could not read Comm Hub sites" }); }
  }
  useEffect(() => { setSt((s) => ({ ...s, loading: true })); load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [pid]);

  async function link() {
    if (!pick) return;
    setBusy(true);
    try { await noahApi("hublink_set", { plantId: pid, hubSiteId: pick }); toast("Comm Hub linked"); setPick(""); await load(); }
    catch (e) { toast(e.message || "Link failed", { tone: "error" }); }
    finally { setBusy(false); }
  }
  async function unlink() {
    if (!(await confirmAlert("Unlink the Comm Hub?", { message: `${plant.name} goes back to the inverter state of charge.`, action: "Unlink", destructive: true }))) return;
    setBusy(true);
    try { await noahApi("hublink_set", { plantId: pid, hubSiteId: null }); toast("Comm Hub unlinked"); await load(); }
    catch (e) { toast(e.message || "Unlink failed", { tone: "error" }); }
    finally { setBusy(false); }
  }

  const link_ = st.link;
  return (
    <section aria-label="Comm Hub link">
      <h3 className="nz-section">Comm Hub link</h3>
      {!plant ? <p className="nz-small nz-muted">Open a plant first.</p> : st.error ? <p className="nz-small nz-muted" role="status">{st.error}</p> : link_ ? (
        <>
          <ul className="nz-group">
            <li className="nz-row"><span className="nz-row__label">Linked to</span><span className="nz-row__value nz-row__value--strong">{link_.siteName}</span></li>
            <li className="nz-row"><span className="nz-row__label">Last reading</span><span className="nz-row__value">{link_.ageSec != null ? `${fmtAgo(link_.ageSec)}${link_.stale ? ", offline" : ""}` : "none yet"}</span></li>
          </ul>
          <button type="button" className="nz-btn nz-btn--secondary" onClick={unlink} disabled={busy} style={{ marginTop: 10 }}>Unlink</button>
        </>
      ) : (
        <>
          <p className="nz-small nz-muted" style={{ marginBottom: 10 }}>Use a FourScoped Comm Hub for the state of charge, pack current and external charger estimate of {plant.name}.</p>
          <Field label="Comm Hub site" id="hub-site">
            <select id="hub-site" className="nz-input" value={pick} onChange={(e) => setPick(e.target.value)} disabled={st.loading || busy}>
              <option value="">{st.loading ? "Loading" : st.sites.length ? "Choose a site" : "No Comm Hub sites found"}</option>
              {st.sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.ageSec != null ? ` (last reading ${fmtAgo(s.ageSec)})` : ""}</option>)}
            </select>
          </Field>
          <button type="button" className="nz-btn nz-btn--primary" onClick={link} disabled={!pick || busy} style={{ marginTop: 10 }}>Link Comm Hub</button>
        </>
      )}
    </section>
  );
}
