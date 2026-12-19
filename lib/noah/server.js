import { createClient } from "@supabase/supabase-js";
import { decryptCred } from "./crypto.js";
import { login, client, SolArkError } from "./solark.js";

// Env: NOAH_SUPABASE_URL / NOAH_SUPABASE_SERVICE_ROLE_KEY (fall back to the shared NEXT_PUBLIC_/SUPABASE_ names).
const URL_ = () => process.env.NOAH_SUPABASE_URL || process.env.NEXT_PUBLIC_NOAH_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY_ = () => process.env.NOAH_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

let _sb;
export function supabaseAdmin() {
  if (_sb) return _sb;
  const url = URL_(), key = KEY_();
  if (!url || !key) return null;
  _sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _sb;
}

const httpErr = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

export async function getNoahUser(req) {
  const sb = supabaseAdmin();
  if (!sb) throw httpErr(500, "Auth not configured");
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw httpErr(401, "Not authenticated");
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) throw httpErr(401, "Invalid session");
  const user = data.user;
  let { data: prof } = await sb.from("noah_profiles").select("role,display_name").eq("user_id", user.id).maybeSingle();
  if (!prof) {
    await sb.from("noah_profiles").upsert({ user_id: user.id, email: user.email });
    prof = { role: "user", display_name: null };
  }
  return { user, role: prof.role || "user", profile: prof };
}

export async function listAccounts(userId) {
  const sb = supabaseAdmin();
  const { data } = await sb.from("noah_accounts").select("id,label,sa_username,base_url,created_at").eq("user_id", userId).order("created_at");
  return data || [];
}

export async function getAccount(userId, accountId) {
  const sb = supabaseAdmin();
  let q = sb.from("noah_accounts").select("*").eq("user_id", userId);
  if (accountId) q = q.eq("id", accountId);
  const { data } = await q.order("created_at").limit(1);
  const a = data && data[0];
  if (!a) throw httpErr(409, "No linked Sol-Ark account");
  return a;
}

// 4-minute token cache per linked account (avoids a login per poll).
// Sol-Ark may invalidate an older token when a newer login happens, so concurrent requests must never stomp each
// other: logins are de-duplicated per account (one in-flight login is shared), and a 401 only forces a new login
// when the cached token is still the one that failed (otherwise the already-refreshed token is reused).
const sessions = new Map();
const inflight = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function sessionFor(acct, { fresh = false, staleToken = null } = {}) {
  const hit = sessions.get(acct.id);
  if (hit && hit.expiresAt > Date.now()) {
    if (!fresh) return hit;
    if (staleToken && hit.token !== staleToken) return hit;
  }
  if (inflight.has(acct.id)) return inflight.get(acct.id);
  const p = (async () => {
    let pw;
    try { pw = decryptCred(acct.enc_password); } catch { throw httpErr(409, "Stored Sol-Ark password cannot be decrypted. Relink the account."); }
    const s = await login(acct.sa_username, pw, { base: acct.base_url || undefined });
    s.expiresAt = Math.min(s.expiresAt, Date.now() + 4 * 60 * 1000);
    sessions.set(acct.id, s);
    return s;
  })().finally(() => inflight.delete(acct.id));
  inflight.set(acct.id, p);
  return p;
}

// Run fn(client); on a 401 re-login (shared, see above) and retry up to twice with a short pause.
export async function withClient(acct, fn) {
  let s = await sessionFor(acct);
  try { return await fn(client(s)); }
  catch (e) {
    if (!(e instanceof SolArkError && e.status === 401)) throw e;
    let last = e;
    for (let i = 0; i < 2; i++) {
      const s2 = await sessionFor(acct, { fresh: true, staleToken: s.token });
      try { return await fn(client(s2)); }
      catch (e2) {
        if (!(e2 instanceof SolArkError && e2.status === 401)) throw e2;
        last = e2; s = s2; await sleep(600);
      }
    }
    throw last;
  }
}
export function dropSession(accountId) { sessions.delete(accountId); }
