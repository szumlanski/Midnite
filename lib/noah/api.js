import { getSupabase } from "./supabaseClient";

// Client for /api/noah. Adds the Supabase JWT and the active linked account id to every call.
const ACCOUNT_KEY = "noah_account_id";

export const getActiveAccountId = () => {
  try { return localStorage.getItem(ACCOUNT_KEY) || null; } catch { return null; }
};
export const setActiveAccountId = (id) => {
  try { id ? localStorage.setItem(ACCOUNT_KEY, id) : localStorage.removeItem(ACCOUNT_KEY); } catch { /* storage blocked */ }
};

// Session cache for immutable history only: energy for a day/month/year that is already over.
const cache = new Map();
export const clearApiCache = () => cache.clear();

const pad = (n) => String(n).padStart(2, "0");
function isHistorical(action, body) {
  if ((action !== "energy" && action !== "inverterenergy") || !body.date) return false;
  const now = new Date();
  const d = String(body.date);
  if (body.kind === "day") return d < `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (body.kind === "month") return d < `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  if (body.kind === "year") return d < String(now.getFullYear());
  return false;
}

export async function noahApi(action, body = {}) {
  const sb = getSupabase();
  if (!sb) throw Object.assign(new Error("Sign-in is not configured for this deployment"), { status: 500 });
  const payload = { ...body };
  if (payload.accountId == null) {
    const id = getActiveAccountId();
    if (id) payload.accountId = id;
  }
  const key = isHistorical(action, payload) ? action + JSON.stringify(payload) : null;
  if (key && cache.has(key)) return cache.get(key);

  const { data } = await sb.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw Object.assign(new Error("Not signed in"), { status: 401 });

  let res;
  try {
    res = await fetch(`/api/noah?action=${encodeURIComponent(action)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  } catch {
    throw Object.assign(new Error("Network error. Check your connection."), { status: 0 });
  }
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok) throw Object.assign(new Error((json && json.error) || `Request failed (${res.status})`), { status: res.status });
  if (key) cache.set(key, json);
  return json;
}
