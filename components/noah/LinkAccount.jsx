import { useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { NoahLogo } from "./Logo";
import { Field } from "./ui";
import { Icon } from "./Icon";

// Link a Sol-Ark (MySolArk) login. Used full-screen on first run and inside Settings.
export function LinkAccount({ onLinked, onCancel, onSignOut, inline = false }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError(""); setBusy(true);
    try {
      const r = await noahApi("linkaccount", { username: username.trim(), password, label: label.trim() || undefined, accountId: null });
      onLinked?.(r && r.account);
    } catch (err) {
      setError(err.message || "Could not link that account");
    } finally { setBusy(false); }
  }

  const form = (
    <form onSubmit={submit} noValidate>
      <Field label="Sol-Ark username" id="link-user"><input id="link-user" className="nz-input" autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required /></Field>
      <Field label="Sol-Ark password" id="link-pass"><input id="link-pass" className="nz-input" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} required aria-describedby={error ? "link-error" : undefined} /></Field>
      <Field label="Nickname (optional)" id="link-label"><input id="link-label" className="nz-input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Home" /></Field>
      <p className="nz-note nz-note--info"><Icon name="shield" size={18} /><span>Your Sol-Ark password is encrypted on our server (AES-256-GCM) and is never sent back to your browser. We use it only to read your plants.</span></p>
      <div aria-live="polite">{error ? <p id="link-error" className="nz-formerr" role="alert">{error}</p> : null}</div>
      <div className="nz-row" style={{ marginTop: 12 }}>
        <button type="submit" className="nz-btn nz-btn--primary" disabled={busy || !username || !password}>{busy ? "Checking with Sol-Ark..." : "Link account"}</button>
        {onCancel ? <button type="button" className="nz-btn nz-btn--secondary" onClick={onCancel}>Cancel</button> : null}
      </div>
    </form>
  );
  if (inline) return form;
  return (
    <main className="nz-auth">
      <div className="nz-card nz-auth__card">
        <NoahLogo size={44} wordmark style={{ marginBottom: 20 }} />
        <h1 style={{ fontSize: "var(--nz-fs-h2)" }}>Link your Sol-Ark account</h1>
        <p className="nz-muted" style={{ margin: "6px 0 20px" }}>Enter the login you use for the MySolArk app or website.</p>
        {form}
        {onSignOut ? <p className="nz-small" style={{ marginTop: 16, textAlign: "center" }}><button type="button" className="nz-linkbtn" onClick={onSignOut}>Sign out</button></p> : null}
      </div>
    </main>
  );
}
