import { createClient } from "@supabase/supabase-js";

// Browser Supabase client for Noah Monitoring. Created lazily so a build or prerender
// without env vars never throws; callers get null from getSupabase() when not configured.
const URL_ = () => process.env.NEXT_PUBLIC_NOAH_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const KEY_ = () => process.env.NEXT_PUBLIC_NOAH_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

let _client = null;

export const supabaseConfigured = () => Boolean(URL_() && KEY_());

export function getSupabase() {
  if (_client) return _client;
  if (!supabaseConfigured()) return null;
  _client = createClient(URL_(), KEY_(), {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "noah-auth" },
  });
  return _client;
}
