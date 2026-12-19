// Alert heartbeat, every 5 minutes (vercel.json cron, added by scripts/sync-to-midnite.mjs). Secured by CRON_SECRET:
//   Authorization: Bearer <secret> (Vercel Cron), x-cron-secret: <secret> or ?secret=<secret>.  ?dry=1 evaluates and sends/writes nothing.
import { supabaseAdmin } from "@/lib/noah/server";
import { runHeartbeat } from "@/lib/noah/notify/run";
import { cronAuthorized } from "@/lib/noah/notify/cron";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const auth = cronAuthorized(req);
  if (auth) return res.status(auth.status).json({ error: auth.error });
  const sb = supabaseAdmin();
  if (!sb) return res.status(500).json({ error: "supabase not configured" });
  try { return res.json(await runHeartbeat({ sb, dry: req.query.dry === "1" || req.query.dry === "true" })); }
  catch (e) { return res.status(500).json({ error: String(e.message || e).slice(0, 200) }); }
}
