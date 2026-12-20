// Site sharing (view only). The recipient never gets credentials: their requests run through the OWNER's stored linked account
// (service role, decrypted server side as usual) and are scoped to the ONE shared plant. Table: noah_shares
// (id, owner_user_id, owner_account_id, plant_id, plant_name, shared_with_email, shared_with_user_id, status pending|active|revoked, created_at).
// The active account id of a viewer is "share:<noah_shares.id>".
import { normalizePlants, normalizeInverters } from "./solark.js";
import { withClient } from "./server.js";

export const SHARE_PREFIX = "share:";
export { isShareId } from "./share-client.js";
import { isShareId } from "./share-client.js";
export const shareIdOf = (id) => String(id).slice(SHARE_PREFIX.length);
export const MAX_SHARES = 50;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
export const normEmail = (e) => String(e || "").trim().toLowerCase();
export const validEmail = (e) => EMAIL_RE.test(normEmail(e)) && normEmail(e).length <= 200;

const httpErr = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

// Actions a share viewer may call. Everything else (diagnostics, raw, sweep, paramscan, hublink_set, linkaccount, share management ...) is refused.
export const VIEWER_ACTIONS = new Set([
  "plants", "plant", "flow", "energy", "inverterenergy", "inverterdata", "inverterparams", "paramcatalog", "faults", "compare", "settings",
  "hubstate", "hubseries", "hubday", "bankbalance", "bankbalance_hourly", "strings_get", "strings_energy",
]);
// Actions that need the plant named in the body (plantId must be the shared plant).
const NEEDS_PLANT = new Set(["plant", "flow", "energy", "faults", "compare", "hubstate", "hubseries", "hubday", "bankbalance", "bankbalance_hourly", "strings_get", "strings_energy"]);

// Pure scope guard. share = {plantId}. getSerials() -> serials of the shared plant (async). Throws a 403 httpErr.
export async function enforceShareScope(action, body, share, getSerials) {
  if (!VIEWER_ACTIONS.has(action)) throw httpErr(403, "This is view-only access. That action is not available.");
  const pid = body && body.plantId != null ? String(body.plantId) : "";
  if (pid && pid !== String(share.plantId)) throw httpErr(403, "That plant is not shared with you.");
  if (NEEDS_PLANT.has(action) && !pid) throw httpErr(403, "That plant is not shared with you.");
  const sns = [];
  if (body && body.sn != null && body.sn !== "") sns.push(String(body.sn));
  if (body && body.sns != null) { if (!Array.isArray(body.sns)) throw httpErr(403, "That inverter is not shared with you."); sns.push(...body.sns.map(String)); }
  if (sns.length) {
    const own = new Set(await getSerials());
    if (sns.some((s) => !own.has(s))) throw httpErr(403, "That inverter is not shared with you.");
  }
  return true;
}

// Claim logic (pure). Pending rows whose email matches the signed-in user (case-insensitive) become active for them.
export function rowsToClaim(rows, user) {
  const email = normEmail(user && user.email);
  if (!email || !user || !user.id) return [];
  return (rows || []).filter((r) => r.status === "pending" && normEmail(r.shared_with_email) === email && r.owner_user_id !== user.id).map((r) => r.id);
}
export async function claimShares(sb, user) {
  try {
    const email = normEmail(user.email);
    if (!email) return 0;
    const { data } = await sb.from("noah_shares").select("id,status,shared_with_email,owner_user_id").eq("status", "pending").ilike("shared_with_email", email.replace(/[%_]/g, (c) => `\\${c}`));
    const ids = rowsToClaim(data, user);
    if (!ids.length) return 0;
    await sb.from("noah_shares").update({ shared_with_user_id: user.id, status: "active" }).in("id", ids).eq("status", "pending");
    return ids.length;
  } catch { return 0; }
}

// Incoming shares of a user as account-switcher entries. -> [{id:"share:<id>", shareId, plantId, plantName, ownerName, ownerEmail, shared:true}]
export async function sharedAccounts(sb, userId) {
  try {
    const { data } = await sb.from("noah_shares").select("id,plant_id,plant_name,owner_user_id,created_at").eq("shared_with_user_id", userId).eq("status", "active").order("created_at");
    const rows = data || [];
    const owners = [...new Set(rows.map((r) => r.owner_user_id))];
    const { data: profs } = owners.length ? await sb.from("noah_profiles").select("user_id,email,display_name").in("user_id", owners) : { data: [] };
    const by = Object.fromEntries((profs || []).map((p) => [p.user_id, p]));
    return rows.map((r) => ({ id: SHARE_PREFIX + r.id, shareId: r.id, plantId: String(r.plant_id), plantName: r.plant_name || `Plant ${r.plant_id}`, ownerName: (by[r.owner_user_id] && (by[r.owner_user_id].display_name || by[r.owner_user_id].email)) || "the owner", shared: true }));
  } catch { return []; }
}

// The viewer's request context: {acct (the owner's linked account row), share:{id, plantId, plantName}}. Throws 403/409.
export async function getShareContext(sb, user, accountId) {
  const { data: sh } = await sb.from("noah_shares").select("*").eq("id", shareIdOf(accountId)).eq("shared_with_user_id", user.id).eq("status", "active").maybeSingle();
  if (!sh) throw httpErr(403, "This shared plant is no longer available to you.");
  let q = sb.from("noah_accounts").select("*").eq("user_id", sh.owner_user_id);
  if (sh.owner_account_id) q = q.eq("id", sh.owner_account_id);
  const { data: accts } = await q.order("created_at");
  let acct = null;
  for (const a of accts || []) {
    try {
      const list = await withClient(a, async (c) => normalizePlants(await c.plants()));
      if (list.some((p) => String(p.id) === String(sh.plant_id))) { acct = a; break; }
    } catch { /* try the next account */ }
  }
  if (!acct) throw httpErr(409, "The owner's Sol-Ark account is not available right now.");
  return { acct, share: { id: sh.id, plantId: String(sh.plant_id), plantName: sh.plant_name } };
}

// Serials of a plant on an account, cached 5 minutes. Throws when Sol-Ark does not answer (the request is then denied).
const serialCache = new Map();
export async function plantSerials(acct, plantId) {
  const k = `${acct.id}:${plantId}`, hit = serialCache.get(k);
  if (hit && hit.at > Date.now() - 5 * 60000) return hit.sns;
  const sns = await withClient(acct, async (c) => normalizeInverters(await c.plantInverters(String(plantId))).map((i) => i.sn));
  serialCache.set(k, { at: Date.now(), sns });
  return sns;
}
