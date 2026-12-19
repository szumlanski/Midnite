// Shared CRON_SECRET check. Returns null when authorized, else {status, error}. Constant-time compare.
import { timingSafeEqual } from "node:crypto";

export function cronAuthorized(req, env = process.env) {
  const secret = env.CRON_SECRET;
  if (!secret) return { status: 503, error: "CRON_SECRET not set, refusing to run unauthenticated" };
  const q = req.query && req.query.secret;
  const got = String((req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim() || req.headers["x-cron-secret"] || (Array.isArray(q) ? q[0] : q) || "");
  const a = Buffer.from(got), b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { status: 401, error: "unauthorized" };
  return null;
}
