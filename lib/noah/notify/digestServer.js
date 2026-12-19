// Impure daily digest orchestration (shared by the hourly cron and the "send test" action).
import { normalizePlants, normalizeEnergy } from "../solark.js";
import { withClient } from "../server.js";
import { fetchEvents, buildEvents } from "../events.js";
import { resolveSite } from "../siteclock.js";
import { computePlantDigest, renderDigestEmail, sumTotals, MAX_PLANTS, ymdAdd } from "./digest.js";
import { loadHubSeries } from "../hub.js";
import { sendEmail, buildTestMessage } from "./deliver.js";

const settle = async (fn) => { try { return await fn(); } catch { return null; } };
export const validTimezone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return typeof tz === "string" && tz.length < 64; } catch { return false; } };

export function ymdInTz(now, tz) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  return p; // en-CA is YYYY-MM-DD
}
export function hourInTz(now, tz) { return parseInt(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hour12: false }).format(new Date(now)), 10) % 24; }
export const yesterdayInTz = (now, tz) => ymdAdd(ymdInTz(now, tz), -1);
export const dateLabelOf = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });

// Comm Hub charge range for the plant's day (null when no hub is linked or it has no readings).
async function hubRange(sb, plantId, dateStr) {
  if (!sb) return null;
  const s = await loadHubSeries(sb, plantId, { date: dateStr });
  const v = ((s && s.series) || []).map((r) => r.soc).filter((x) => Number.isFinite(x));
  return s && s.linked && v.length ? { socMin: Math.min(...v), socMax: Math.max(...v) } : null;
}

// -> {plants:[digest model], skipped:n, truncated:bool}
export async function buildDigest({ sb = null, acct, dateStr, plantIds = null, now = Date.now() }) {
  const list = normalizePlants(await withClient(acct, (c) => c.plants()));
  let pick = plantIds && plantIds.length ? list.filter((p) => plantIds.includes(p.id)) : list;
  const truncated = pick.length > MAX_PLANTS;
  pick = pick.slice(0, MAX_PLANTS);
  const prevNeeded = parseInt(dateStr.slice(8, 10), 10) <= 7;
  const prevYm = (() => { const d = new Date(`${dateStr.slice(0, 7)}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
  const done = await Promise.all(pick.map(async (p) => {
    const r = await withClient(acct, async (c) => {
      const site = await resolveSite(c, p.id, { now });
      const [day, month, prev, ev] = await Promise.all([
        settle(() => c.energy(p.id, "day", dateStr)), settle(() => c.energy(p.id, "month", dateStr.slice(0, 7))),
        prevNeeded ? settle(() => c.energy(p.id, "month", prevYm)) : null,
        settle(() => fetchEvents(c.get, p.id, { from: dateStr, to: dateStr, site }, now)),
      ]);
      const b = ev && ev.answered > 0 ? buildEvents(ev.items, { alarms: null, now, site }) : { active: [], history: [] };
      return { day: day ? normalizeEnergy(day, "day") : null, month: month ? normalizeEnergy(month, "month") : null, prevMonth: prev ? normalizeEnergy(prev, "month") : null, faults: [...b.active, ...b.history].filter((f) => String(f.time || "").slice(0, 10) === dateStr) };
    });
    const hub = await settle(() => hubRange(sb, p.id, dateStr));
    return computePlantDigest({ plantName: p.name, dateStr, ...r, hub });
  }));
  const plants = done.filter((d) => !d.dead);
  return { plants, skipped: done.length - plants.length, truncated };
}

// Build and email one digest. force = a test send: still sends a friendly note when there is no data.
export async function buildAndSendDigest({ sb = null, acct, to, tz, plantIds = null, force = false, now = Date.now() }) {
  if (!to) return { ok: false, reason: "no email on this account" };
  const dateStr = yesterdayInTz(now, tz);
  const { plants, skipped, truncated } = await buildDigest({ sb, acct, dateStr, plantIds, now });
  if (!plants.length && !force) return { ok: true, sent: false, reason: "no data for any plant", skipped };
  const dateLabel = dateLabelOf(dateStr);
  const note = truncated ? `Showing the first ${MAX_PLANTS} plants.` : !plants.length ? "No plant reported data for this day yet, but email delivery works." : null;
  const msg = plants.length ? renderDigestEmail({ dateLabel, plants, totals: sumTotals(plants), note }) : { ...buildTestMessage(), subject: "Noah: daily summary test" };
  const r = await sendEmail({ to, ...msg });
  return { ok: r.ok, sent: r.ok, skipped: r.skipped ? true : undefined, reason: r.reason, plants: plants.length, dateStr };
}

// Hourly cron body. dry = report who is due, send nothing, write nothing.
export async function runDigestCron({ sb, now = Date.now(), dry = false, budgetMs = 50000 }) {
  const deadline = now + budgetMs;
  const out = { ok: true, dry, due: 0, sent: 0, errors: [], items: [] };
  const { data: digests, error } = await sb.from("noah_digests").select("*").eq("enabled", true);
  if (error) return { ...out, ok: false, errors: [{ err: error.message }] };
  const due = (digests || []).filter((d) => { const tz = validTimezone(d.timezone) ? d.timezone : "UTC"; return hourInTz(now, tz) === Number(d.send_hour) && d.last_sent_date !== ymdInTz(now, tz); });
  out.due = due.length;
  if (!due.length) return out;
  const ids = due.map((d) => d.user_id);
  const [{ data: profs }, { data: accts }] = await Promise.all([sb.from("noah_profiles").select("user_id,email").in("user_id", ids), sb.from("noah_accounts").select("*").in("user_id", ids).order("created_at")]);
  const email = Object.fromEntries((profs || []).map((p) => [p.user_id, p.email]));
  const acctOf = {}; for (const a of accts || []) if (!acctOf[a.user_id]) acctOf[a.user_id] = a;
  for (const d of due) {
    const tz = validTimezone(d.timezone) ? d.timezone : "UTC";
    if (Date.now() > deadline) { out.errors.push({ user: d.user_id, err: "skipped: out of time budget" }); continue; }
    if (dry) { out.items.push({ user: d.user_id, tz, hour: d.send_hour, plants: d.plant_ids || "all" }); continue; }
    const acct = acctOf[d.user_id];
    if (!acct) { out.errors.push({ user: d.user_id, err: "no linked Sol-Ark account" }); continue; }
    try {
      const r = await buildAndSendDigest({ sb, acct, to: email[d.user_id], tz, plantIds: d.plant_ids, now });
      if (r.ok) { await sb.from("noah_digests").update({ last_sent_date: ymdInTz(now, tz) }).eq("user_id", d.user_id); if (r.sent) out.sent++; }
      else out.errors.push({ user: d.user_id, err: r.reason || "send failed" });
    } catch (e) { out.errors.push({ user: d.user_id, err: String(e.message || e).slice(0, 160) }); }
  }
  return out;
}
