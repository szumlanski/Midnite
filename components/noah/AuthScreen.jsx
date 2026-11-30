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

  async function google() {
    setError(""); setInfo("");
    const sb = getSupabase();
    if (!sb) { setError("Sign-in is not configured for this deployment."); return; }
    setBusy(true);
    const { error: err } = await sb.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}${window.location.pathname}` },
    });
    if (err) { setError(err.message || "Google sign-in failed"); setBusy(false); }
  }

  return (
    <main className="nz-auth">
      <div className="nz-card nz-auth__card">
        <NoahLogo size={44} wordmark style={{ marginBottom: 20 }} />
        <h1 style={{ fontSize: "var(--nz-fs-h2)" }}>{mode === "in" ? "Sign in" : "Create your account"}</h1>
        <p className="nz-muted" style={{ margin: "6px 0 20px" }}>
          Monitor your Sol-Ark inverters, batteries and solar production in one place.
        </p>
        <button type="button" className="nz-btn nz-btn--secondary nz-btn--block" onClick={google} disabled={busy}>
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
            <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/>
            <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/>
            <path fill="#FBBC05" d="M10.5 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.9-6.1z"/>
            <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/>
          </svg>
          Continue with Google
        </button>
        <p className="nz-small nz-muted" style={{ textAlign: "center", margin: "14px 0" }}>or use email</p>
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
