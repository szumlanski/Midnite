import { useState } from "react";
import { noahApi, setActiveAccountId } from "@/lib/noah/api";
import { Sheet } from "./Sheet";
import { Field } from "./ui";
import { Icon } from "./Icon";
import { LinkAccount } from "./LinkAccount";
import { AdminTools } from "./AdminTools";
import { NotificationsSettings } from "./NotificationsSettings";
import { confirmAlert, toast } from "./Alerts";
import { SharingSettings } from "./Sharing";
import { StringsSettings } from "./StringsSettings";

function Back({ onClick }) {
  return <button type="button" className="nz-btn nz-btn--ghost nz-sheetback" onClick={onClick}><Icon name="back" size={16} />Settings</button>;
}

function AccountView({ ctx, activeId, onSwitch, onChanged, onBack }) {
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
    <>
      <Back onClick={onBack} />
      <h3 className="nz-section">Linked Sol-Ark accounts</h3>
      {accounts.length === 0 ? <p className="nz-muted">No account linked.</p> : (
        <ul className="nz-group" aria-label="Linked accounts">
          {accounts.map((a) => (
            <li key={a.id} className="nz-row">
              <span className="nz-row__label nz-ellipsis">{a.label || a.sa_username}<span className="nz-row__sub nz-ellipsis">{a.sa_username}</span></span>
              {a.id === activeId ? <span className="nz-badge nz-badge--ok">Active</span> : <button type="button" className="nz-btn nz-btn--ghost" onClick={() => onSwitch(a.id)}>Switch</button>}
              <button type="button" className="nz-btn nz-btn--ghost nz-btn--danger-text" onClick={() => unlink(a)} aria-label={`Unlink ${a.label || a.sa_username}`}>Unlink</button>
            </li>
          ))}
        </ul>
      )}
      {(ctx.sharedAccounts || []).length ? (
        <>
          <h3 className="nz-section">Shared with you</h3>
          <ul className="nz-group" aria-label="Shared with you">
            {ctx.sharedAccounts.map((a) => (
              <li key={a.id} className="nz-row">
                <span className="nz-row__label nz-ellipsis">{a.plantName}<span className="nz-row__sub nz-ellipsis">From {a.ownerName}. View only</span></span>
                {a.id === activeId ? <span className="nz-badge nz-badge--ok">Active</span> : <button type="button" className="nz-btn nz-btn--ghost" onClick={() => onSwitch(a.id)}>Switch</button>}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {canAdd ? (
        <div className="nz-group nz-group--gap">
          <button type="button" className="nz-row nz-row--link" onClick={() => setLinking(true)}><span className="nz-row__label">Link a Sol-Ark account</span></button>
        </div>
      ) : <p className="nz-group__foot">Your plan allows one linked account. Unlink it to link a different one.</p>}
    </>
  );
}

function ProfileView({ ctx, onChanged, onBack }) {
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
    <>
      <Back onClick={onBack} />
      <form onSubmit={save} noValidate>
        <h3 className="nz-section">Profile</h3>
        <ul className="nz-group nz-group--gap">
          <li className="nz-row"><span className="nz-row__label">Email</span><span className="nz-row__value">{ctx.email || ""}</span></li>
        </ul>
        <Field label="Display name" id="prof-name"><input id="prof-name" className="nz-input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="How should we greet you?" /></Field>
        <button type="submit" className="nz-btn nz-btn--primary nz-btn--lg nz-btn--block" disabled={busy}>{busy ? "Saving..." : "Save"}</button>
      </form>
    </>
  );
}

export function SettingsModal({ ctx, activeId, onSwitch, onChanged, onSignOut, plant, viewer = false, initialTab = "menu", onClose }) {
  const [view, setView] = useState(initialTab === "account" ? "menu" : initialTab);
  const isAdmin = ctx.role === "admin" && !viewer;
  const accounts = ctx.accounts || [];
  const active = accounts.find((a) => a.id === activeId) || accounts[0];
  const sharedActive = (ctx.sharedAccounts || []).find((a) => a.id === activeId);
  const titles = { menu: "Settings", account: "Accounts", profile: "Profile", admin: "Admin tools", notifications: "Notifications", sharing: "Sharing", strings: "PV strings" };
  const back = () => setView("menu");
  return (
    <Sheet title={titles[view] || "Settings"} subtitle={ctx.email} onClose={onClose} wide>
      {view === "menu" ? (
        <>
          <h3 className="nz-section">Account</h3>
          <div className="nz-group">
            <button type="button" className="nz-row nz-row--link" onClick={() => setView("account")}><span className="nz-row__label">Sol-Ark accounts</span><span className="nz-row__value">{sharedActive ? `${sharedActive.plantName} (shared)` : active ? active.label || active.sa_username : "None"}</span></button>
            <button type="button" className="nz-row nz-row--link" onClick={() => setView("sharing")}><span className="nz-row__label">Sharing</span><span className="nz-row__value">{viewer ? "Shared with you" : "Share a plant, view only"}</span></button>
            {plant && !viewer ? <button type="button" className="nz-row nz-row--link" onClick={() => setView("strings")}><span className="nz-row__label">Strings</span><span className="nz-row__value">Names and DC size</span></button> : null}
            <button type="button" className="nz-row nz-row--link" onClick={() => setView("notifications")}><span className="nz-row__label">Notifications</span><span className="nz-row__value">Alerts, daily digest, push</span></button>
            <button type="button" className="nz-row nz-row--link" onClick={() => setView("profile")}><span className="nz-row__label">Profile</span><span className="nz-row__value">{(ctx.profile && ctx.profile.display_name) || ""}</span></button>
          </div>
          {isAdmin ? (
            <>
              <h3 className="nz-section">Admin</h3>
              <div className="nz-group">
                <button type="button" className="nz-row nz-row--link" onClick={() => setView("admin")}><span className="nz-row__label">Admin tools</span><span className="nz-row__value">Diagnostics, raw API</span></button>
              </div>
            </>
          ) : null}
          <div className="nz-group nz-group--gap">
            <button type="button" className="nz-row nz-row--danger" onClick={onSignOut}><span className="nz-row__label">Sign out</span></button>
          </div>
        </>
      ) : null}
      {view === "account" ? <AccountView ctx={ctx} activeId={activeId} onSwitch={onSwitch} onChanged={onChanged} onBack={back} /> : null}
      {view === "sharing" ? <SharingSettings ctx={ctx} activeId={activeId} viewer={viewer} onSwitch={(id) => { onSwitch(id); onClose(); }} onBack={back} /> : null}
      {view === "strings" && plant && !viewer ? <StringsSettings plant={plant} onBack={back} /> : null}
      {view === "notifications" ? <NotificationsSettings plant={plant} onBack={back} /> : null}
      {view === "profile" ? <ProfileView ctx={ctx} onChanged={onChanged} onBack={back} /> : null}
      {view === "admin" && isAdmin ? <><Back onClick={back} /><AdminTools plant={plant} /></> : null}
    </Sheet>
  );
}
