import { useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { useApi } from "@/lib/noah/hooks";
import { Sheet } from "./Sheet";
import { Icon } from "./Icon";
import { Field, Skel, ErrorNote } from "./ui";
import { confirmAlert, toast } from "./Alerts";

// Create a share: pick a plant (when plantId is not fixed) and an email. View only: credentials never move.
function ShareForm({ plants, fixedPlant, onDone }) {
  const [plantId, setPlantId] = useState(fixedPlant || (plants[0] && plants[0].id) || "");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await noahApi("share_create", { plantId, email: email.trim() });
      toast(r.already ? "Already shared with that address" : r.emailed ? "Shared. Invitation emailed" : "Shared", { ms: 4200 });
      if (r.emailNote) toast(r.emailNote, { tone: "error", ms: 6000 });
      setEmail("");
      await onDone();
    } catch (x) { setErr(x.message || "Could not share"); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} noValidate>
      {!fixedPlant ? (
        <Field label="Plant" id="share-plant">
          <select id="share-plant" className="nz-input" value={plantId} onChange={(e) => setPlantId(e.target.value)}>{plants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </Field>
      ) : null}
      <Field label="Email address" id="share-email" hint="They get view-only access to this plant. They never see your Sol-Ark login.">
        <input id="share-email" className="nz-input" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-invalid={err ? "true" : undefined} aria-describedby={err ? "share-err" : undefined} data-autofocus />
      </Field>
      <div aria-live="polite">{err ? <p id="share-err" className="nz-formerr" role="alert">{err}</p> : null}</div>
      <div className="nz-formactions"><button type="submit" className="nz-btn nz-btn--primary nz-btn--lg" disabled={busy || !email.trim() || !plantId}>{busy ? "Sharing..." : "Share"}</button></div>
    </form>
  );
}

function Outgoing({ rows, onRevoked }) {
  async function revoke(r) {
    if (!(await confirmAlert(`Stop sharing with ${r.shared_with_email}?`, { message: "They lose access right away.", action: "Stop sharing", destructive: true }))) return;
    try { await noahApi("share_revoke", { id: r.id }); toast("Sharing stopped"); await onRevoked(); }
    catch (e) { toast(e.message || "Could not stop sharing", { tone: "error" }); }
  }
  if (!rows.length) return <p className="nz-muted" style={{ margin: "0 16px" }}>Nothing shared yet.</p>;
  return (
    <ul className="nz-group" aria-label="Shared by you">
      {rows.map((r) => (
        <li key={r.id} className="nz-row">
          <span className="nz-row__label nz-ellipsis">{r.shared_with_email}<span className="nz-row__sub nz-ellipsis">{r.plant_name || `Plant ${r.plant_id}`}</span></span>
          <span className={`nz-badge ${r.status === "active" ? "nz-badge--ok" : "nz-badge--off"}`}>{r.status === "active" ? "Active" : "Invited"}</span>
          <button type="button" className="nz-btn nz-btn--ghost nz-btn--danger-text" onClick={() => revoke(r)} aria-label={`Stop sharing ${r.plant_name || r.plant_id} with ${r.shared_with_email}`}>Stop</button>
        </li>
      ))}
    </ul>
  );
}

// Header menu: share the open plant.
export function ShareSheet({ plant, onClose }) {
  const api = useApi("share_list", {});
  const rows = ((api.data && api.data.outgoing) || []).filter((r) => String(r.plant_id) === String(plant.id));
  return (
    <Sheet title="Share this plant" subtitle={plant.name} onClose={onClose}>
      <ShareForm plants={[]} fixedPlant={String(plant.id)} onDone={api.refresh} />
      <h3 className="nz-section">Shared with</h3>
      {api.loading ? <Skel h={48} /> : api.error ? <ErrorNote error={api.error} onRetry={api.refresh} /> : <Outgoing rows={rows} onRevoked={api.refresh} />}
    </Sheet>
  );
}

// Settings > Sharing: share any of your plants, see and revoke, and see what is shared with you.
export function SharingSettings({ ctx, activeId, onSwitch, onBack, viewer }) {
  const api = useApi("share_list", {});
  const d = api.data;
  return (
    <>
      <button type="button" className="nz-btn nz-btn--ghost nz-sheetback" onClick={onBack}><Icon name="back" size={16} />Settings</button>
      {!viewer ? (
        <>
          <h3 className="nz-section">Share a plant</h3>
          {api.loading ? <Skel h={120} /> : d && d.ownPlants && d.ownPlants.length ? <ShareForm plants={d.ownPlants} onDone={api.refresh} /> : <p className="nz-muted" style={{ margin: "0 16px" }}>Link a Sol-Ark account with plants to share them.</p>}
          <h3 className="nz-section">Shared by you</h3>
          {api.loading ? <Skel h={48} /> : api.error ? <ErrorNote error={api.error} onRetry={api.refresh} /> : <Outgoing rows={(d && d.outgoing) || []} onRevoked={api.refresh} />}
        </>
      ) : null}
      <h3 className="nz-section">Shared with you</h3>
      {api.loading ? <Skel h={48} /> : !(d && d.incoming && d.incoming.length) ? <p className="nz-muted" style={{ margin: "0 16px" }}>Nobody has shared a plant with you.</p> : (
        <ul className="nz-group" aria-label="Shared with you">
          {d.incoming.map((a) => (
            <li key={a.id} className="nz-row">
              <span className="nz-row__label nz-ellipsis">{a.plantName}<span className="nz-row__sub nz-ellipsis">From {a.ownerName}. View only</span></span>
              {a.id === activeId ? <span className="nz-badge nz-badge--ok">Active</span> : <button type="button" className="nz-btn nz-btn--ghost" onClick={() => onSwitch(a.id)}>Open</button>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
