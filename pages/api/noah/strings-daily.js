// Nightly per PV string energy, every hour at :15 (vercel.json cron, added by scripts/sync-to-midnite.mjs). Secured by CRON_SECRET
// (Bearer, x-cron-secret or ?secret=). A plant is due while ITS local hour (derived site clock) is 1 to 5 AM; the first run does the work,
// later hours retry inverters whose yesterday rows are still missing. Budget 45 s. ?dry=1 computes and writes nothing; ?plant=<id> forces one plant.
import { supabaseAdmin, withClient } from "@/lib/noah/server";
import { normalizePlants, normalizeInverters } from "@/lib/noah/solark";
import { resolveSite } from "@/lib/noah/siteclock";
import { cronAuthorized } from "@/lib/noah/notify/cron";
import { nightlyDue, runPool } from "@/lib/noah/stringenergy";
import { collectDay, everActiveSet, storedDays } from "@/lib/noah/strings";

export const config = { maxDuration: 60 };
const BUDGET_MS = 45000;
const FALLBACK_OFFSET = -300; // plant clock unknown: Eastern standard, only when nothing derives

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const t0 = Date.now();
  const auth = cronAuthorized(req);
  if (auth) return res.status(auth.status).json({ error: auth.error });
  const sb = supabaseAdmin();
  if (!sb) return res.status(500).json({ error: "supabase not configured" });
  const dry = req.query.dry === "1" || req.query.dry === "true";
  const only = req.query.plant ? String(req.query.plant) : null;
  const { data: accts, error } = await sb.from("noah_accounts").select("*").order("created_at");
  if (error) return res.status(500).json({ error: error.message });
  const report = [], jobs = [];
  const seen = new Set();
  for (const acct of accts || []) {
    if (Date.now() - t0 > 25000) break;
    try {
      await withClient(acct, async (c) => {
        for (const p of normalizePlants(await c.plants())) {
          if (seen.has(String(p.id)) || (only && String(p.id) !== only)) continue;
          seen.add(String(p.id));
          const site = await resolveSite(c, p.id, { fallbackMin: FALLBACK_OFFSET });
          const { due, yesterday, hour } = nightlyDue(Date.now(), site.offsetMinutes);
          if (!due && !only) continue;
          const invs = normalizeInverters(await c.plantInverters(String(p.id)));
          const serials = invs.map((i) => i.sn);
          const have = await storedDays(sb, serials, yesterday, yesterday);
          const missing = serials.filter((sn) => !have.has(`${sn}|${yesterday}`));
          const r = { plant: p.name, plantId: String(p.id), day: yesterday, localHour: hour, clock: site.source, missing: missing.length, results: [] };
          report.push(r);
          if (!missing.length) continue;
          const everActive = await everActiveSet(sb, serials);
          for (const sn of missing) jobs.push({ r, sn, acct, run: () => withClient(acct, (cc) => collectDay({ c: cc, sb, sn, day: yesterday, everActive, dry })) });
        }
      });
    } catch (e) { report.push({ account: acct.id, error: String(e.message || e).slice(0, 160) }); }
  }
  const { results, skipped } = await runPool(jobs, { concurrency: 4, deadline: t0 + BUDGET_MS });
  for (const x of results) x.job.r.results.push(x.ok ? { sn: x.job.sn, stored: x.value.stored, strings: x.value.strings, ...(dry ? { rows: x.value.rows } : {}) } : { sn: x.job.sn, error: x.error });
  for (const j of skipped) j.r.results.push({ sn: j.sn, deferred: true });
  return res.json({ ok: true, dry, ms: Date.now() - t0, plantsDue: report.length, stored: results.reduce((a, x) => a + (x.ok ? x.value.stored : 0), 0), deferred: skipped.length, plants: report });
}
