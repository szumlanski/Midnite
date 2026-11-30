import { useState } from "react";
import { noahApi, setActiveAccountId } from "@/lib/noah/api";
import { Sheet } from "./Sheet";
import { Tabs, Field } from "./ui";
import { Icon } from "./Icon";
import { LinkAccount } from "./LinkAccount";
import { AdminTools } from "./AdminTools";
import { confirmAlert, toast } from "./Alerts";

function AccountTab({ ctx, activeId, onSwitch, onChanged }) {
  const [linking, setLinking] = useState(false);
  const accounts = ctx.accounts || [];
  const canAdd = ctx.role === "admin" || accounts.length === 0;

  async function unlink(a) {
    const ok = await confirmAlert(`Unlink ${a.label || a.sa_username}?`, { message: "Noah stops reading this Sol-Ark account. You can link it again later.", action: "Unlink", destructive: true });
    if (!ok) return;
    try { await noahApi("unlinkaccount", { accountId: a.id }); toast("Account unlinked"); if (a.id === activeId) setActiveAccountId(null); await onChanged(); }
    catch (e) { toast(e.message || "Could not unlink", { tone: "error" }); }
  }

  if (linking) return <LinkAccount inline onCancel={() => setLinking(false)} onLinked={async (a) => { setLinking(false); toast("Sol-Ark account linked"); if (a && a.id) { setActiveAccountId(a.id); } await onChanged(true); }} />;
  return (
    <div className="nz-stack">
      <h3 className="nz-section">Linked Sol-Ark accounts</h3>
      {accounts.length === 0 ? <p className="nz-muted">No account linked.</p> : (
        <ul className="nz-list" aria-label="Linked accounts">
          {accounts.map((a) => (
            <li key={a.id} className="nz-list__row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong className="nz-ellipsis" style={{ display: "block" }}>{a.label || a.sa_username}</strong>
                <span className="nz-caption nz-muted nz-ellipsis" style={{ display: "block" }}>{a.sa_username}</span>
              </div>
              {a.id === activeId ? <span className="nz-badge nz-badge--ok">Active</span> : <button type="button" className="nz-btn nz-btn--secondary" onClick={() => onSwitch(a.id)}>Switch</button>}
              <button type="button" className="nz-btn nz-btn--ghost" onClick={() => unlink(a)} aria-label={`Unlink ${a.label || a.sa_username}`}>Unlink</button>
            </li>
          ))}
        </ul>
      )}
      {canAdd ? <div><button type="button" className="nz-btn nz-btn--primary" onClick={() => setLinking(true)}><Icon name="link" size={16} />Link a Sol-Ark account</button></div>
        : <p className="nz-small nz-muted">Your plan allows one linked account. Unlink it to link a different one.</p>}
    </div>
  );
}

function ProfileTab({ ctx, onChanged, onSignOut }) {
  const [name, setName] = useState((ctx.profile && ctx.profile.display_name) || "");
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try { await noahApi("updateprofile", { display_name: name.trim() }); toast("Profile saved"); await onChanged(); }
    catch (err) { toast(err.message || "Could not save", { tone: "error" }); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={save} className="nz-stack" noValidate>
      <Field label="Email" id="prof-email"><input id="prof-email" className="nz-input" value={ctx.email || ""} readOnly /></Field>
      <Field label="Display name" id="prof-name"><input id="prof-name" className="nz-input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="How should we greet you?" /></Field>
      <div className="nz-row">
        <button type="submit" className="nz-btn nz-btn--primary" disabled={busy}>{busy ? "Saving..." : "Save"}</button>
        <button type="button" className="nz-btn nz-btn--secondary" onClick={onSignOut}><Icon name="logout" size={16} />Sign out</button>
      </div>
    </form>
  );
}

export function SettingsModal({ ctx, activeId, onSwitch, onChanged, onSignOut, plant, initialTab = "account", onClose }) {
  const [tab, setTab] = useState(initialTab);
  const isAdmin = ctx.role === "admin";
  const tabs = [{ id: "account", label: "Account" }, { id: "profile", label: "Profile" }, ...(isAdmin ? [{ id: "admin", label: "Admin" }] : [])];
  return (
    <Sheet title="Settings" subtitle={ctx.email} onClose={onClose} wide>
      <div className="nz-stack">
        <Tabs tabs={tabs} value={tab} onChange={setTab} label="Settings sections" />
        <div role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {tab === "account" ? <AccountTab ctx={ctx} activeId={activeId} onSwitch={onSwitch} onChanged={onChanged} /> : null}
          {tab === "profile" ? <ProfileTab ctx={ctx} onChanged={onChanged} onSignOut={onSignOut} /> : null}
          {tab === "admin" && isAdmin ? <AdminTools plant={plant} /> : null}
        </div>
      </div>
    </Sheet>
  );
}
