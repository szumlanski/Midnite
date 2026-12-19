// Delivery: email via SMTP (nodemailer, lazy) else Resend, no-op when unconfigured. Branded Noah email shell.
// Email-safe HTML only: tables and inline styles, no SVG, no emoji icons (Gmail strips SVG).
//
// Env: SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS (+ SMTP_SECURE) or RESEND_API_KEY.
//      ALERTS_FROM_EMAIL (From; defaults to SMTP_USER, else Resend's onboarding sender), NOAH_APP_URL or NEXT_PUBLIC_APP_URL (link base).
const BRAND = "Noah Monitoring";
const TEAL = "#0A6470", INK = "#0E1A1D", MUTED = "#55656B", LINE = "#D9DFE2", BG = "#F2F4F5", WARN = "#8A5A00", DANGER = "#C22F3D", OK = "#17794F";

export const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Link into the app (hosted under /noah). Empty when no base URL is configured: the button is then left out.
export function appUrl(path = "") {
  const base = (process.env.NOAH_APP_URL || process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
  if (!base) return "";
  return /\/noah$/.test(base) ? base + path : `${base}/noah${path}`;
}

const smtpConfigured = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
export const emailConfigured = () => smtpConfigured() || Boolean(process.env.RESEND_API_KEY);
export function channelConfigured(channel = "email") { return channel === "email" ? emailConfigured() : false; }
const fromAddress = () => process.env.ALERTS_FROM_EMAIL || (smtpConfigured() ? `${BRAND} <${process.env.SMTP_USER}>` : `${BRAND} <onboarding@resend.dev>`);

let _smtp = null;
async function smtpTransport() {
  if (_smtp) return _smtp;
  const { default: nodemailer } = await import("nodemailer");
  const port = parseInt(process.env.SMTP_PORT || "465", 10);
  const secure = process.env.SMTP_SECURE != null ? /^(1|true|yes)$/i.test(process.env.SMTP_SECURE) : port === 465;
  _smtp = nodemailer.createTransport({ host: process.env.SMTP_HOST, port, secure, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
  return _smtp;
}
async function viaSmtp({ to, subject, html, text }) {
  try { const info = await (await smtpTransport()).sendMail({ from: fromAddress(), to, subject, html, text }); return { ok: true, providerId: info && info.messageId || null }; }
  catch (e) { return { ok: false, reason: "smtp: " + (e.message || String(e)) }; }
}
async function viaResend({ to, subject, html, text }) {
  try {
    const res = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: fromAddress(), to: [to], subject, html, text }) });
    const body = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, providerId: body.id || null } : { ok: false, reason: body.message || `Resend ${res.status}` };
  } catch (e) { return { ok: false, reason: e.message }; }
}
// Never throws. {ok, skipped?, reason?, providerId?}. skipped = nothing configured (caller must not stamp a cooldown).
export async function sendEmail({ to, subject, html, text }) {
  if (!to) return { ok: false, skipped: true, reason: "no recipient email" };
  if (smtpConfigured()) return viaSmtp({ to, subject, html, text });
  if (process.env.RESEND_API_KEY) return viaResend({ to, subject, html, text });
  return { ok: false, skipped: true, reason: "no email transport configured (set SMTP_* or RESEND_API_KEY)" };
}

// ── shell ────────────────────────────────────────────────────────────────────
// blocks: HTML strings (already escaped). accent colors the title.
export function shell({ title, blocks, accent = TEAL, footer, cta = true, wide = false }) {
  const url = cta ? appUrl() : "";
  const button = url ? `<tr><td style="padding:6px 24px 22px"><a href="${esc(url)}" style="display:inline-block;padding:11px 20px;background:${TEAL};color:#FFFFFF;border-radius:10px;font-size:14px;font-weight:600;text-decoration:none">Open Noah</a></td></tr>` : "";
  return `<!doctype html><html><body style="margin:0;padding:0;background:${BG}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${wide ? 620 : 540}px;background:#FFFFFF;border:1px solid ${LINE};border-radius:16px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:${INK}">
<tr><td style="padding:20px 24px 4px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${MUTED}">${BRAND}</td></tr>
<tr><td style="padding:2px 24px 12px;font-size:20px;line-height:1.3;font-weight:700;color:${accent}">${esc(title)}</td></tr>
<tr><td style="padding:0 24px 12px;font-size:14px;line-height:1.55;color:${INK}">${blocks.join("")}</td></tr>
${button}
<tr><td style="padding:14px 24px;border-top:1px solid ${LINE};font-size:12px;line-height:1.5;color:${MUTED}">${footer || `You are receiving this because you set up notifications in ${BRAND}. Change or turn them off in Settings, Notifications.`}</td></tr>
</table></td></tr></table></body></html>`;
}
const p = (html, color = INK) => `<p style="margin:0 0 10px;color:${color}">${html}</p>`;
const SEV_COLOR = { info: MUTED, warning: WARN, fault: DANGER };

function faultBlock(f) {
  const color = SEV_COLOR[f.severity] || WARN;
  const checks = f.checks && f.checks.length ? `<div style="margin-top:6px;font-size:13px;color:${MUTED}">First checks:</div><ol style="margin:4px 0 0 18px;padding:0;font-size:13px;color:${INK}">${f.checks.map((c) => `<li style="margin:0 0 3px">${esc(c)}</li>`).join("")}</ol>` : "";
  const who = [f.alias, f.sn].filter(Boolean).join(" ");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;border:1px solid ${LINE};border-radius:10px"><tr><td style="padding:12px 14px">
<div style="font-size:12px;font-weight:700;color:${color};text-transform:uppercase;letter-spacing:.05em">${esc(f.severityWord)} ${esc(f.code || "")}</div>
<div style="font-size:15px;font-weight:600;margin:2px 0 4px">${esc(f.name)}</div>
<div style="font-size:14px">${esc(f.plain)}</div>${checks}
<div style="margin-top:8px;font-size:12px;color:${MUTED}">${esc(who)}${f.time ? ` at ${esc(f.time)} (plant time)` : ""}${f.callInstaller ? ". Call your installer if it keeps coming back." : ""}</div>
</td></tr></table>`;
}

// msg = engine message {title, line, faults?, place}; ctx = {ruleSummary, when}
export function buildAlertMessage(msg, ctx = {}) {
  const blocks = [];
  if (msg.faults) { blocks.push(p(esc(msg.line))); msg.faults.forEach((f) => blocks.push(faultBlock(f))); }
  else blocks.push(p(esc(msg.line)));
  if (ctx.ruleSummary) blocks.push(p(`Rule: ${esc(ctx.ruleSummary)}`, MUTED));
  if (ctx.when) blocks.push(p(`As of ${esc(ctx.when)}`, MUTED));
  const accent = msg.faults && msg.faults.some((f) => f.severity === "fault") ? DANGER : msg.faults ? WARN : TEAL;
  const place = msg.place ? `${msg.place}: ` : "";
  const textFaults = msg.faults ? "\n\n" + msg.faults.map((f) => `${f.severityWord} ${f.code || ""} ${f.name}\n${f.plain}${f.checks.length ? "\nFirst checks:\n" + f.checks.map((c, i) => `${i + 1}. ${c}`).join("\n") : ""}`).join("\n\n") : "";
  const url = appUrl();
  return {
    subject: `${BRAND}: ${place}${msg.title}`.slice(0, 200),
    html: shell({ title: msg.title, blocks, accent }),
    text: `${msg.title}\n${msg.line}${textFaults}${ctx.ruleSummary ? `\n\nRule: ${ctx.ruleSummary}` : ""}${url ? `\n\nOpen ${BRAND}: ${url}` : ""}`,
  };
}

// Share invitation. invited = the recipient has no Noah login yet (the email says to sign up with this address).
export function buildShareMessage({ ownerName, plantName, invited = false }) {
  const title = `${ownerName || "Someone"} shared a plant with you`;
  const line = `${ownerName || "Someone"} gave you view-only access to ${plantName || "a plant"} in ${BRAND}. You can see its live data, energy, faults and settings. You cannot change anything and you never get the owner's Sol-Ark login.`;
  const how = invited ? "Create a Noah account with this email address, then open Noah. The plant appears in your account switcher." : "Open Noah and pick the plant in Settings, Sol-Ark accounts.";
  const url = appUrl();
  return {
    subject: `${BRAND}: ${title}`.slice(0, 200),
    html: shell({ title, blocks: [p(esc(line)), p(esc(how), MUTED)], footer: `You are receiving this because ${esc(ownerName || "someone")} entered your email address in ${BRAND}.` }),
    text: `${title}\n${line}\n${how}${url ? `\n\nOpen ${BRAND}: ${url}` : ""}`,
  };
}

export function buildCapMessage({ cap }) {
  const title = "Daily notification limit reached";
  const line = `You have reached your daily limit of ${cap} notifications. More are paused until tomorrow so your inbox is not flooded. Your rules keep evaluating.`;
  return { subject: `${BRAND}: ${title}`, html: shell({ title, blocks: [p(esc(line)), p("If you see many alerts, raise thresholds or cooldowns in Settings, Notifications.", MUTED)], accent: WARN }), text: `${title}\n${line}` };
}

export function buildTestMessage({ plantName } = {}) {
  const title = "Test notification";
  const line = `This is a test from ${BRAND}. Email delivery is working${plantName ? ` for ${plantName}` : ""}.`;
  return { subject: `${BRAND}: ${title}`, html: shell({ title, blocks: [p(esc(line))], accent: OK }), text: `${title}\n${line}` };
}

// Short push payload from an engine message.
export function pushPayload(msg, { plantName } = {}) {
  const body = msg.faults ? msg.faults.map((f) => `${f.code || ""} ${f.name}: ${f.plain}`.trim()).join(" | ") : msg.line;
  return { title: `${BRAND}: ${msg.title}`.slice(0, 80), body: String(body).slice(0, 220), url: "/noah", tag: `noah-${plantName || "alert"}`.slice(0, 60) };
}
