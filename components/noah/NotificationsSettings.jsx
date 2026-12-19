import { useCallback, useEffect, useMemo, useState } from "react";
import { noahApi } from "@/lib/noah/api";
import { getTrigger, triggerGroups, summarizeRule, validateRule, defaultCooldownFor, hourLabel } from "@/lib/noah/notify/triggers";
import { pushSupported, isStandalone, isIos, getSubscription, subscribePush, unsubscribePush } from "@/lib/noah/pwa";
import { Icon } from "./Icon";
import { Field, Skel } from "./ui";
import { Switch } from "./Switch";
import { confirmAlert, toast } from "./Alerts";

const COOLDOWNS = [[0, "No wait"], [15, "15 minutes"], [60, "1 hour"], [180, "3 hours"], [360, "6 hours"], [720, "12 hours"], [1440, "1 day"], [10080, "1 week"]];
const cooldownLabel = (m) => (m === 0 ? "sends every time" : `repeats at most every ${(COOLDOWNS.find(([v]) => v === m) || [m, `${m} min`])[1].toLowerCase()}`);
const COMMON_TZ = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "UTC"];
const browserTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York"; } catch { return "America/New_York"; } };
const when = (iso) => { try { return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch { return ""; } };
const LOG_LABEL = { test: "Test", digest: "Daily digest", cap: "Daily limit" };

function Back({ onClick, label = "Settings" }) {
  return <button type="button" className="nz-btn nz-btn--ghost nz-sheetback" onClick={onClick}><Icon name="back" size={16} />{label}</button>;
}

// ── Add / edit one alert (a view inside the settings sheet; the form is generated from lib/noah/notify/triggers.js) ──
function RuleForm({ plants, initial, defaultPlantId, onCancel, onSaved }) {
  const edit = Boolean(initial && initial.id);
  const first = initial || {};
  const [plantId, setPlantId] = useState(first.plant_id || defaultPlantId || (plants[0] && plants[0].id) || "");
  const [type, setType] = useState(first.trigger_type || "battery_soc_below");
  const t = getTrigger(type);
  const [sn, setSn] = useState(first.sn || "");
  const [threshold, setThreshold] = useState(first.threshold != null && !t.noThreshold ? String(first.threshold) : String(t.defaultThreshold ?? ""));
  const [gate, setGate] = useState(first.time_gate_hour != null ? first.time_gate_hour : t.defaultGateHour ?? 18);
  const [cool, setCool] = useState(first.cooldown_min != null ? first.cooldown_min : defaultCooldownFor(type));
  const [email, setEmail] = useState(first.channel_email !== false);
  const [push, setPush] = useState(first.channel_push === true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const plant = plants.find((p) => p.id === plantId);
  const invs = (plant && plant.inverters) || [];

  const pickType = (v) => {
    const n = getTrigger(v); setType(v);
    setThreshold(String(n.defaultThreshold ?? "")); setCool(defaultCooldownFor(v)); setGate(n.defaultGateHour ?? 18);
    if (n.scope === "plant") setSn("");
  };
  const body = { id: first.id, plant_id: plantId, sn: sn || null, trigger_type: type, threshold, cooldown_min: Number(cool), time_gate_hour: t.timeGate ? Number(gate) : null, channel_email: email, channel_push: push, enabled: first.enabled !== false };
  async function save(e) {
    e.preventDefault();
    const v = validateRule(body);
    if (!v.ok) { setErr(v.error); return; }
    setBusy(true); setErr(null);
    try { const r = await noahApi("alertrule_save", body); toast(edit ? "Alert saved" : "Alert added"); onSaved(r.rule); }
    catch (x) { setErr(x.message || "Could not save"); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={save} noValidate className="nz-nf-form">
      <Back onClick={onCancel} label="Notifications" />
      <h3 className="nz-section">{edit ? "Edit alert" : "New alert"}</h3>
      <Field label="Plant" id="nf-plant">
        <select id="nf-plant" className="nz-input" value={plantId} onChange={(e) => { setPlantId(e.target.value); setSn(""); }} disabled={edit}>
          {plants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <Field label="Alert me when" id="nf-type" hint={t.help}>
        <select id="nf-type" className="nz-input" value={type} onChange={(e) => pickType(e.target.value)}>
          {triggerGroups().map((g) => <optgroup key={g.group} label={g.group}>{g.triggers.map((x) => <option key={x.type} value={x.type}>{x.label}</option>)}</optgroup>)}
        </select>
      </Field>
      {t.scope === "both" ? (
        <Field label="Applies to" id="nf-sn">
          <select id="nf-sn" className="nz-input" value={sn} onChange={(e) => setSn(e.target.value)}>
            <option value="">Whole plant</option>
            {invs.map((i) => <option key={i.sn} value={i.sn}>{i.alias ? `${i.alias} (${i.sn})` : i.sn}</option>)}
          </select>
        </Field>
      ) : null}
      {!t.noThreshold ? (
        <Field label="Threshold" id="nf-th">
          <div className="nz-nf-inline">
            <input id="nf-th" className="nz-input" type="number" inputMode="decimal" min={t.min} max={t.max} step={t.step} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
            <span className="nz-nf-unit">{t.unit}</span>
          </div>
        </Field>
      ) : null}
      {t.timeGate ? (
        <Field label="Only check after" id="nf-gate" hint="Plant local time, so a cloudy morning does not trip it.">
          <select id="nf-gate" className="nz-input" value={gate} onChange={(e) => setGate(e.target.value)}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </Field>
      ) : null}
      <Field label="Wait before repeating" id="nf-cd" hint={t.op === "event" ? "New faults are sent as they appear. Raise this to batch them." : "After it sends, this alert stays quiet for this long."}>
        <select id="nf-cd" className="nz-input" value={cool} onChange={(e) => setCool(e.target.value)}>
          {(COOLDOWNS.some(([v]) => v === Number(cool)) ? COOLDOWNS : [...COOLDOWNS, [Number(cool), `${cool} minutes`]]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <fieldset className="nz-fieldgroup" style={{ border: 0, padding: 0, margin: "8px 0 0" }}>
        <legend className="nz-label">Notify by</legend>
        <label className="nz-nf-check"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />Email</label>
        <label className="nz-nf-check"><input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />Push notification on my devices</label>
      </fieldset>
      {err ? <p className="nz-formerr" role="alert">{err}</p> : null}
      <div className="nz-nf-actions">
        <button type="submit" className="nz-btn nz-btn--primary nz-btn--lg" disabled={busy || !plantId}>{busy ? "Saving..." : edit ? "Save" : "Add alert"}</button>
        <button type="button" className="nz-btn nz-btn--secondary nz-btn--lg" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// ── Daily digest card ──
function DigestCard({ plants, plant, status }) {
  const [d, setD] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [hour, setHour] = useState(7);
  const [tz, setTz] = useState(browserTz());
  const [scope, setScope] = useState("all");
  const [busy, setBusy] = useState(null);
  const tzList = useMemo(() => [...new Set([tz, browserTz(), ...COMMON_TZ])], [tz]);

  useEffect(() => {
    let live = true;
    noahApi("digest_get").then((r) => {
      if (!live) return;
      const x = r.digest; setD(r);
      if (x) { setEnabled(Boolean(x.enabled)); setHour(x.send_hour ?? 7); setTz(x.timezone || browserTz()); setScope(Array.isArray(x.plant_ids) && x.plant_ids.length ? "this" : "all"); }
    }).catch(() => { if (live) setD({ error: true }); });
    return () => { live = false; };
  }, []);

  const ids = scope === "this" && plant ? [plant.id] : scope === "this" ? (d && d.digest && d.digest.plant_ids) || null : null;
  async function save(next = {}) {
    setBusy("save");
    try { await noahApi("digest_save", { enabled, send_hour: hour, timezone: tz, plant_ids: ids, ...next }); toast("Daily digest saved"); }
    catch (e) { toast(e.message || "Could not save", { tone: "error" }); }
    finally { setBusy(null); }
  }
  async function test() {
    setBusy("test");
    try { const r = await noahApi("digest_test", { timezone: tz, plant_ids: ids }); toast(r.ok ? `Test digest sent to ${r.to}` : r.reason || "Could not send", { tone: r.ok ? "ok" : "error" }); }
    catch (e) { toast(e.message || "Could not send", { tone: "error" }); }
    finally { setBusy(null); }
  }
  if (!d) return <Skel h={150} />;
  return (
    <>
      <ul className="nz-group">
        <li className="nz-row"><span className="nz-row__label" id="dg-on">Email me a daily summary<span className="nz-row__sub">Yesterday: solar, use, grid, battery, faults</span></span><Switch checked={enabled} onChange={(v) => { setEnabled(v); save({ enabled: v }); }} label="Email me a daily summary" /></li>
        <li className="nz-row"><label className="nz-row__label" htmlFor="dg-hour">Send at</label>
          <select id="dg-hour" className="nz-input" style={{ width: "auto" }} value={hour} onChange={(e) => setHour(Number(e.target.value))}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></li>
        <li className="nz-row"><label className="nz-row__label" htmlFor="dg-tz">Time zone</label>
          <select id="dg-tz" className="nz-input" style={{ width: "auto", maxWidth: "60%" }} value={tz} onChange={(e) => setTz(e.target.value)}>{tzList.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}</select></li>
        <li className="nz-row"><label className="nz-row__label" htmlFor="dg-scope">Plants</label>
          <select id="dg-scope" className="nz-input" style={{ width: "auto", maxWidth: "60%" }} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All plants ({plants.length || "all"})</option>
            <option value="this" disabled={!plant && !(d.digest && d.digest.plant_ids)}>{plant ? `Only ${plant.name}` : "Only the plant I picked"}</option>
          </select></li>
      </ul>
      <div className="nz-nf-actions">
        <button type="button" className="nz-btn nz-btn--primary" disabled={busy != null} onClick={() => save()}>{busy === "save" ? "Saving..." : "Save"}</button>
        <button type="button" className="nz-btn nz-btn--secondary" disabled={busy != null || !status.emailConfigured} onClick={test}>{busy === "test" ? "Sending..." : "Send test digest"}</button>
      </div>
    </>
  );
}

// ── Push ──
function PushCard({ status, refresh }) {
  const supported = pushSupported(), standalone = isStandalone(), ios = isIos();
  const [subbed, setSubbed] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; getSubscription().then((s) => { if (live) setSubbed(Boolean(s)); }); return () => { live = false; }; }, []);
  const needInstall = ios && !standalone;
  async function enable() {
    setBusy(true);
    try {
      const { publicKey } = await noahApi("pushKey");
      const sub = await subscribePush(publicKey);
      await noahApi("pushSubscribe", { subscription: sub });
      setSubbed(true); toast("Push enabled on this device"); refresh();
    } catch (e) { toast(e.message || "Could not enable push", { tone: "error" }); }
    finally { setBusy(false); }
  }
  async function disable() {
    setBusy(true);
    try { const ep = await unsubscribePush(); if (ep) await noahApi("pushUnsubscribe", { endpoint: ep }); setSubbed(false); toast("Push turned off on this device"); refresh(); }
    catch (e) { toast(e.message || "Could not turn off push", { tone: "error" }); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    try { const r = await noahApi("pushTest"); toast(r.ok ? "Test push sent" : "Push was not delivered", { tone: r.ok ? "ok" : "error" }); }
    catch (e) { toast(e.status === 404 ? "This device is not subscribed yet" : e.message || "Could not send", { tone: "error" }); }
    finally { setBusy(false); }
  }
  return (
    <>
      <ul className="nz-group nz-group--gap">
        <li className="nz-row"><span className="nz-row__label">Push on this device<span className="nz-row__sub">{needInstall ? "Add Noah to your Home Screen first" : !supported ? "Not supported by this browser" : subbed ? "On" : "Off"}</span></span>
          {subbed ? <button type="button" className="nz-btn nz-btn--secondary" disabled={busy} onClick={disable}>Turn off</button>
            : <button type="button" className="nz-btn nz-btn--primary" disabled={busy || !supported || needInstall} onClick={enable}>Enable push</button>}
        </li>
      </ul>
      {needInstall ? <p className="nz-group__foot">On iPhone and iPad, push only works from the installed app. Tap Share, then Add to Home Screen, open Noah from the new icon, and come back here.</p> : null}
      {subbed ? <div className="nz-nf-actions"><button type="button" className="nz-btn nz-btn--secondary" disabled={busy} onClick={test}>Send test push</button></div> : null}
    </>
  );
}

export function NotificationsSettings({ plant, onBack }) {
  const [state, setState] = useState({ loading: true });
  const [plants, setPlants] = useState([]);
  const [log, setLog] = useState([]);
  const [form, setForm] = useState(null); // null | {initial}
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, l] = await Promise.all([noahApi("alertrules"), noahApi("alertlog").catch(() => ({ log: [] }))]);
      setState({ loading: false, ...r }); setLog(l.log || []);
    } catch (e) { setState({ loading: false, error: e }); }
  }, []);
  useEffect(() => { load(); noahApi("alertplants").then((r) => setPlants(r.plants || [])).catch(() => setPlants([])); }, [load]);

  const nameOf = useCallback((id) => (plants.find((p) => p.id === String(id)) || {}).name || `Plant ${id}`, [plants]);
  const invName = (rule) => { const p = plants.find((x) => x.id === String(rule.plant_id)); const i = p && p.inverters.find((x) => x.sn === rule.sn); return i && i.alias ? i.alias : rule.sn; };
  const grouped = useMemo(() => {
    const m = new Map();
    for (const r of state.rules || []) { const k = String(r.plant_id); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    return [...m.entries()];
  }, [state.rules]);

  async function toggle(r, enabled) {
    setState((s) => ({ ...s, rules: s.rules.map((x) => (x.id === r.id ? { ...x, enabled } : x)) }));
    try { await noahApi("alertrule_save", { ...r, threshold: r.threshold, enabled }); }
    catch (e) { toast(e.message || "Could not update", { tone: "error" }); load(); }
  }
  async function remove(r) {
    if (!(await confirmAlert("Delete this alert?", { message: summarizeRule(r), action: "Delete", destructive: true }))) return;
    try { await noahApi("alertrule_delete", { id: r.id }); toast("Alert deleted"); load(); } catch (e) { toast(e.message || "Could not delete", { tone: "error" }); }
  }
  async function testEmail() {
    setTesting(true);
    try { const r = await noahApi("alerttest", {}); toast(r.ok ? `Test email sent to ${r.to}` : r.reason || "Could not send", { tone: r.ok ? "ok" : "error" }); load(); }
    catch (e) { toast(e.message || "Could not send", { tone: "error" }); }
    finally { setTesting(false); }
  }

  if (form) return <RuleForm plants={plants} initial={form.initial} defaultPlantId={plant && plant.id} onCancel={() => setForm(null)} onSaved={() => { setForm(null); load(); }} />;
  if (state.loading) return <><Back onClick={onBack} /><div className="nz-nf-stack"><Skel h={110} /><Skel h={180} /></div></>;
  if (state.error) return <><Back onClick={onBack} /><p className="nz-note nz-note--danger" role="alert"><Icon name="alert" size={18} />{state.error.message || "Could not load notifications"}</p></>;

  return (
    <>
      <Back onClick={onBack} />
      {!state.emailConfigured ? (
        <p className="nz-note nz-note--warn" role="status"><Icon name="alert" size={18} /><span>Email is not set up on the server yet, so nothing can be sent. Your alerts still save and will start working once an admin sets SMTP or Resend in Vercel.</span></p>
      ) : null}

      <h3 className="nz-section">Daily digest</h3>
      <DigestCard plants={plants} plant={plant} status={state} />

      <h3 className="nz-section">Alerts</h3>
      {grouped.length === 0 ? <p className="nz-muted" style={{ margin: "0 16px 8px" }}>No alerts yet. Add one to hear about low battery, faults, or a plant that stops reporting.</p> : null}
      {grouped.map(([pid, rules]) => (
        <section key={pid} aria-label={nameOf(pid)}>
          <p className="nz-group__head nz-eyebrow">{nameOf(pid)}</p>
          <ul className="nz-group">
            {rules.map((r) => (
              <li key={r.id} className="nz-row">
                <button type="button" className="nz-row__label nz-btn nz-btn--wrap" style={{ background: "transparent", flex: "1 1 0", padding: 0, minHeight: 44, justifyContent: "flex-start", fontWeight: 400 }} onClick={() => setForm({ initial: r })} aria-label={`Edit alert: ${summarizeRule(r)}`}>
                  <span style={{ display: "block", minWidth: 0 }}>{summarizeRule(r)}
                    <span className="nz-row__sub" style={{ display: "block", fontWeight: 400 }}>{r.sn ? invName(r) : "Whole plant"}, {[r.channel_email !== false && "email", r.channel_push && "push"].filter(Boolean).join(" + ")}, {cooldownLabel(r.cooldown_min)}</span></span>
                </button>
                <Switch checked={r.enabled !== false} onChange={(v) => toggle(r, v)} label={`${summarizeRule(r)} enabled`} />
                <button type="button" className="nz-iconbtn" onClick={() => remove(r)} aria-label={`Delete alert: ${summarizeRule(r)}`}><Icon name="x" /></button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="nz-group nz-group--gap">
        <button type="button" className="nz-row nz-row--link" onClick={() => setForm({ initial: null })} disabled={!plants.length}><span className="nz-row__label">Add an alert</span></button>
      </div>
      <p className="nz-group__foot">{state.sentToday} of {state.cap} notifications sent today.</p>

      <h3 className="nz-section">Delivery</h3>
      <ul className="nz-group">
        <li className="nz-row"><span className="nz-row__label">Email<span className="nz-row__sub">{state.email || "no email on this login"}</span></span>
          <button type="button" className="nz-btn nz-btn--secondary" disabled={testing || !state.emailConfigured} onClick={testEmail}>{testing ? "Sending..." : "Send test email"}</button></li>
      </ul>
      <PushCard status={state} refresh={load} />

      <h3 className="nz-section">Recent notifications</h3>
      {log.length === 0 ? <p className="nz-muted" style={{ margin: "0 16px" }}>Nothing sent yet.</p> : (
        <ul className="nz-group nz-nf-log" aria-label="Recent notifications">
          {log.map((l) => (
            <li key={l.id} className="nz-row">
              <span className="nz-row__label">{LOG_LABEL[l.trigger_type] || (getTrigger(l.trigger_type) || {}).label || l.trigger_type}
                <span className="nz-row__sub">{when(l.sent_at)}, {l.channel}{l.plant_id ? `, ${nameOf(l.plant_id)}` : ""}. {l.message}</span></span>
              <span className={`nz-badge ${l.ok ? "nz-badge--ok" : "nz-badge--danger"}`}>{l.ok ? "Sent" : "Not sent"}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
