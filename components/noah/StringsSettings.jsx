import { useMemo, useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { useStringLabels } from "./stringlabels";
import { Icon } from "./Icon";
import { Skel, ErrorNote, EmptyState } from "./ui";
import { toast } from "./Alerts";

function Row({ plantId, inv, mppt, saved, seen, onSaved }) {
  const [label, setLabel] = useState((saved && saved.label) || "");
  const [kw, setKw] = useState(saved && saved.kw_dc != null ? String(saved.kw_dc) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const dirty = label.trim() !== ((saved && saved.label) || "") || kw.trim() !== (saved && saved.kw_dc != null ? String(Number(saved.kw_dc)) : "");
  async function save(e) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await noahApi("strings_save", { plantId, sn: inv.sn, mppt, label: label.trim(), kw_dc: kw.trim() }); toast("String saved"); await onSaved(); }
    catch (x) { setErr(x.message || "Could not save"); }
    finally { setBusy(false); }
  }
  const id = `str-${inv.sn}-${mppt}`;
  return (
    <form className="nz-strrow" onSubmit={save} noValidate>
      <div className="nz-strrow__h"><span className="nz-strrow__n">PV{mppt}</span>{seen ? null : <span className="nz-caption nz-muted">not seen producing</span>}</div>
      <div className="nz-strrow__f">
        <label className="nz-label nz-sr" htmlFor={`${id}-n`}>Name for PV{mppt} on {inv.label}</label>
        <input id={`${id}-n`} className="nz-input" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder={`PV${mppt}, e.g. East roof`} />
        <label className="nz-label nz-sr" htmlFor={`${id}-k`}>DC size in kW for PV{mppt} on {inv.label}</label>
        <input id={`${id}-k`} className="nz-input nz-strrow__kw" inputMode="decimal" value={kw} onChange={(e) => setKw(e.target.value)} placeholder="kW DC" aria-invalid={err ? "true" : undefined} />
        {dirty ? <button type="submit" className="nz-btn nz-btn--primary" disabled={busy}>{busy ? "Saving..." : "Save"}</button> : null}
      </div>
      {err ? <p className="nz-formerr" role="alert">{err}</p> : null}
    </form>
  );
}

// Settings > Strings. Names and DC size per inverter serial + MPPT. Only with a plant open; hidden for share viewers.
export function StringsSettings({ plant, onBack }) {
  const { data, error, loading, refresh, canEdit } = useStringLabels();
  const by = useMemo(() => new Map(((data && data.labels) || []).map((l) => [`${l.sn}:${l.mppt}`, l])), [data]);
  return (
    <>
      <button type="button" className="nz-btn nz-btn--ghost nz-sheetback" onClick={onBack}><Icon name="back" size={16} />Settings</button>
      <h3 className="nz-section">PV strings{plant ? `, ${plant.name}` : ""}</h3>
      <p className="nz-muted" style={{ margin: "0 16px 12px" }}>Names follow the inverter serial and MPPT number. They show on the Day chart, Inverters and All data. DC size is optional and adds kWh per kW on the Strings view.</p>
      {loading && !data ? <div className="nz-stack"><Skel h={64} /><Skel h={64} /></div>
        : error ? <ErrorNote error={error} onRetry={refresh} />
        : !data || !data.inverters.length ? <EmptyState icon="inverter" title="No inverters">Sol-Ark returned no inverters for this plant.</EmptyState>
        : data.inverters.map((inv) => {
          const mppts = [...new Set([1, 2, 3, ...inv.active, ...((data.labels || []).filter((l) => l.sn === inv.sn).map((l) => Number(l.mppt)))])].sort((a, b) => a - b);
          return (
            <section key={inv.sn} aria-label={`${inv.label} strings`}>
              <h3 className="nz-section">{inv.label}{inv.alias ? `, ${inv.alias}` : ""} <span className="nz-mono nz-muted">{inv.sn}</span></h3>
              <div className="nz-group">
                {mppts.map((m) => <Row key={`${inv.sn}:${m}:${(by.get(`${inv.sn}:${m}`) || {}).updated_at || ""}`} plantId={plant.id} inv={inv} mppt={m} saved={by.get(`${inv.sn}:${m}`)} seen={inv.active.includes(m)} onSaved={refresh} />)}
              </div>
            </section>
          );
        })}
      {!canEdit && data ? <p className="nz-group__foot">View-only access: names cannot be changed.</p> : null}
    </>
  );
}
