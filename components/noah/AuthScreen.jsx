import { useState } from "react";
import { getSupabase, supabaseConfigured } from "@/lib/noah/supabaseClient";
import { NoahLogo } from "./Logo";
import { Field } from "./ui";

export function AuthScreen() {
  const [mode, setMode] = useState("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError(""); setInfo("");
    const sb = getSupabase();
    if (!sb) { setError("Sign-in is not configured for this deployment."); return; }
    setBusy(true);
    try {
      if (mode === "in") {
        const { error: err } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (err) throw err;
      } else {
        if (password.length < 8) throw new Error("Use at least 8 characters for the password.");
        const { data, error: err } = await sb.auth.signUp({ email: email.trim(), password });
        if (err) throw err;
        if (!data.session) { setInfo("Account created. Sign in to continue."); setMode("in"); }
      }
    } catch (err) {
      setError(err.message || "Could not sign in");
    } finally { setBusy(false); }
  }

  return (
    <main className="nz-auth">
      <div className="nz-card nz-auth__card">
        <NoahLogo size={44} wordmark style={{ marginBottom: 20 }} />
        <h1 style={{ fontSize: "var(--nz-fs-h2)" }}>{mode === "in" ? "Sign in" : "Create your account"}</h1>
        <p className="nz-muted" style={{ margin: "6px 0 20px" }}>
          Monitor your Sol-Ark inverters, batteries and solar production in one place.
        </p>
        <form onSubmit={submit} noValidate>
          <Field label="Email" id="auth-email">
            <input id="auth-email" className="nz-input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={Boolean(error) || undefined} />
          </Field>
          <Field label="Password" id="auth-password" hint={mode === "up" ? "At least 8 characters." : undefined}>
            <input id="auth-password" className="nz-input" type="password" required value={password} autoComplete={mode === "in" ? "current-password" : "new-password"} onChange={(e) => setPassword(e.target.value)} aria-invalid={Boolean(error) || undefined} aria-describedby={error ? "auth-error" : undefined} />
          </Field>
          <div aria-live="polite">
            {error ? <p id="auth-error" className="nz-formerr" role="alert">{error}</p> : null}
            {info ? <p className="nz-forminfo">{info}</p> : null}
            {!supabaseConfigured() ? <p className="nz-formerr">Missing NEXT_PUBLIC_NOAH_SUPABASE_URL or anon key.</p> : null}
          </div>
          <button type="submit" className="nz-btn nz-btn--primary nz-btn--block" disabled={busy || !email || !password} style={{ marginTop: 8 }}>
            {busy ? "Working..." : mode === "in" ? "Sign in" : "Create account"}
          </button>
        </form>
        <p className="nz-small" style={{ marginTop: 16, textAlign: "center" }}>
          {mode === "in" ? "New here? " : "Already have an account? "}
          <button type="button" className="nz-linkbtn" onClick={() => { setMode(mode === "in" ? "up" : "in"); setError(""); setInfo(""); }}>
            {mode === "in" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </div>
    </main>
  );
}
