import { useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { downloadJson } from "@/lib/noah/format";
import { Field } from "./ui";
import { Icon } from "./Icon";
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
