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
const sessions = new Map();
export async function sessionFor(acct, { fresh = false } = {}) {
  const hit = sessions.get(acct.id);
  if (hit && !fresh && hit.expiresAt > Date.now()) return hit;
  let pw;
  try { pw = decryptCred(acct.enc_password); } catch { throw httpErr(409, "Stored Sol-Ark password cannot be decrypted. Relink the account."); }
  const s = await login(acct.sa_username, pw, { base: acct.base_url || undefined });
  s.expiresAt = Math.min(s.expiresAt, Date.now() + 4 * 60 * 1000);
  sessions.set(acct.id, s);
  return s;
}

// Run fn(client) and retry once with a fresh login on a 401.
export async function withClient(acct, fn) {
  try { return await fn(client(await sessionFor(acct))); }
  catch (e) {
    if (e instanceof SolArkError && e.status === 401) return fn(client(await sessionFor(acct, { fresh: true })));
    throw e;
  }
}
export function dropSession(accountId) { sessions.delete(accountId); }
