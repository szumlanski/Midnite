// Web push for Noah. web-push is imported lazily so it never reaches a client bundle.
// VAPID keys: env NOAH_VAPID_PUBLIC_KEY + NOAH_VAPID_PRIVATE_KEY win, else the single noah_vapid_keys row (generated once with a
// plain insert, so a lost race re-reads the winner). Keys are never logged or returned except the public one.
// Subscriptions live in noah_push_subs(endpoint pk, user_id, p256dh, auth, failure_count).
const subject = () => process.env.NOAH_VAPID_SUBJECT || "mailto:noah-alerts@noah.invalid";

export const pushEnvKeys = () => (process.env.NOAH_VAPID_PUBLIC_KEY && process.env.NOAH_VAPID_PRIVATE_KEY
  ? { publicKey: process.env.NOAH_VAPID_PUBLIC_KEY, privateKey: process.env.NOAH_VAPID_PRIVATE_KEY } : null);

let cached = null;
export async function getVapidKeys(sb) {
  const env = pushEnvKeys();
  if (env) return env;
  if (cached) return cached;
  if (!sb) return null;
  const read = async () => { const { data } = await sb.from("noah_vapid_keys").select("public_key,private_key").eq("id", 1).maybeSingle(); return data && data.public_key && data.private_key ? { publicKey: data.public_key, privateKey: data.private_key } : null; };
  let k = await read();
  if (!k) {
    const wp = (await import("web-push")).default;
    const g = wp.generateVAPIDKeys();
    await sb.from("noah_vapid_keys").insert({ id: 1, public_key: g.publicKey, private_key: g.privateKey }); // a lost race errors: re-read below
    k = await read();
  }
  cached = k;
  return k;
}

// Normalize a browser PushSubscription JSON into a noah_push_subs row (null when malformed).
export function parseSubscription(sub, userId) {
  if (!sub || typeof sub !== "object" || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || sub.endpoint.length > 1000) return null;
  const k = sub.keys || {};
  if (typeof k.p256dh !== "string" || typeof k.auth !== "string") return null;
  return { endpoint: sub.endpoint, user_id: userId, p256dh: k.p256dh, auth: k.auth, failure_count: 0 };
}

export async function hasSubscription(sb, userId) {
  const { count } = await sb.from("noah_push_subs").select("endpoint", { count: "exact", head: true }).eq("user_id", userId);
  return (count || 0) > 0;
}

// Send to every subscription of one user. 404/410 delete the row, other failures bump failure_count. -> {sent, removed, failed, none}
export async function pushToUser(sb, userId, payload) {
  const out = { sent: 0, removed: 0, failed: 0, none: false };
  const { data: subs } = await sb.from("noah_push_subs").select("endpoint,p256dh,auth,failure_count").eq("user_id", userId);
  if (!subs || !subs.length) return { ...out, none: true };
  const keys = await getVapidKeys(sb);
  if (!keys) return { ...out, failed: subs.length };
  const wp = (await import("web-push")).default;
  wp.setVapidDetails(subject(), keys.publicKey, keys.privateKey);
  await Promise.all(subs.map(async (s) => {
    try {
      await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600 });
      out.sent++;
      if (s.failure_count) await sb.from("noah_push_subs").update({ failure_count: 0 }).eq("endpoint", s.endpoint);
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) { out.removed++; await sb.from("noah_push_subs").delete().eq("endpoint", s.endpoint); }
      else { out.failed++; await sb.from("noah_push_subs").update({ failure_count: (s.failure_count || 0) + 1 }).eq("endpoint", s.endpoint); }
    }
  }));
  return out;
}
