// Daily digest, hourly cron (vercel.json). Sends to every enabled digest whose send_hour is the current hour in its timezone and
// whose last_sent_date differs. Same CRON_SECRET auth as the heartbeat. ?dry=1 reports who is due and sends nothing.
import { supabaseAdmin } from "@/lib/noah/server";
import { runDigestCron } from "@/lib/noah/notify/digestServer";
import { cronAuthorized } from "@/lib/noah/notify/cron";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const auth = cronAuthorized(req);
  if (auth) return res.status(auth.status).json({ error: auth.error });
  const sb = supabaseAdmin();
  if (!sb) return res.status(500).json({ error: "supabase not configured" });
  try { return res.json(await runDigestCron({ sb, dry: req.query.dry === "1" || req.query.dry === "true" })); }
  catch (e) { return res.status(500).json({ error: String(e.message || e).slice(0, 200) }); }
}
