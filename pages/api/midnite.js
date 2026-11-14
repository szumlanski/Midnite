import { getTrigger } from "@/lib/notifications/triggers";
import { send, buildTestMessage, buildShareMessage, buildShareInviteMessage, channelConfigured } from "@/lib/notifications/deliver";
import { DAILY_CAP } from "@/lib/notifications/server";
import { buildAndSendDigest } from "@/lib/notifications/digestServer";
import { GEN_WRITABLE } from "@/lib/generator/registers";
import { siteKeyOf } from "@/lib/generator/core";

const CryptoJS = require("crypto-js");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const BASE = "https://service.midnitepower.com/API/CodeIgniter/index.php";
const AES_KEY = "05469137076236813460585715952089";
const AES_IV = "5161557162012237";
const SALT = "05469137076236813460585715952089";

// ── SaaS auth + credential encryption ───────────────────────────────────────
let _sb = null;
function supabaseAdmin() {
  if (_sb) return _sb;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  _sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _sb;
}
// 32-byte key from CREDS_ENC_KEY (accepts hex64 / base64-32 / any passphrase → sha256).
function encKey() {
  const k = process.env.CREDS_ENC_KEY || "";
  if (/^[0-9a-fA-F]{64}$/.test(k)) return Buffer.from(k, "hex");
  try { const b = Buffer.from(k, "base64"); if (b.length === 32) return b; } catch {}
  return crypto.createHash("sha256").update(String(k)).digest();
}
function encryptCred(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
function decryptCred(blob) {
  const b = Buffer.from(blob, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", encKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
// Verify the Supabase access token, ensure a profile exists, return { user, role }.
async function getSaasUser(req) {
  const sb = supabaseAdmin();
  if (!sb) { const e = new Error("Auth not configured"); e.code = 500; throw e; }
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) { const e = new Error("Not authenticated"); e.code = 401; throw e; }
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) { const e = new Error("Invalid session"); e.code = 401; throw e; }
  const user = data.user;
  let { data: prof } = await sb.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!prof) { await sb.from("profiles").upsert({ id: user.id, email: user.email }); prof = { role: "user" }; }
  return { user, role: prof.role || "user" };
}
// Resolve which linked Midnite account this request uses (by id, or the user's only one).
async function getLinkedAccount(userId, accountId) {
  const sb = supabaseAdmin();
  let q = sb.from("midnite_accounts").select("*").eq("user_id", userId);
  if (accountId) q = q.eq("id", accountId);
  const { data } = await q.order("created_at").limit(1);
  const acct = data && data[0];
  if (!acct) { const e = new Error("No linked Midnite account"); e.code = 409; throw e; }
  return acct;
}

function makeSign(params) {
  const filtered = Object.fromEntries(Object.entries(params).filter(([,v])=>v!==null&&v!==""&&typeof v!=="boolean"));
  const sortedKeys = Object.keys(filtered).sort();
  const parts = sortedKeys.map(k=>Array.isArray(filtered[k])?`${k}=Array`:`${k}=${filtered[k]}`);
  const plaintext = parts.join("&")+"&"+SALT;
  const key = CryptoJS.enc.Utf8.parse(AES_KEY);
  const iv  = CryptoJS.enc.Utf8.parse(AES_IV);
  return CryptoJS.AES.encrypt(plaintext,key,{iv,mode:CryptoJS.mode.CBC,padding:CryptoJS.pad.Pkcs7}).toString();
}

// Generic poster to an absolute URL (used to talk to the consumer "view" host as
// well as the installer "service" host). origin/referer must match the target site.
async function hostPost(fullUrl, body, token, origin, referer) {
  const headers = {
    "Content-Type": "application/json;charset=UTF-8",
    "Accept": "application/json",
    "Origin": origin,
    "Referer": referer || (origin + "/"),
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
    "Cookie": "timezone=America%2FNew_York",
  };
  if (token) headers["authorization"] = token;
  const res = await fetch(fullUrl, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 200) }; }
}

async function midnitePost(path, body, token = null) {
  const headers = {
    "Content-Type": "application/json;charset=UTF-8",
    "Accept": "application/json",
    "Origin": "https://service.midnitepower.com",
    "Referer": "https://service.midnitepower.com/",
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    "Cookie": "timezone=America%2FNew_York"
  };
  if (token) headers["authorization"] = token;
  
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Midnite ${res.status}: ${text}`);
  }
  return res.json();
}

async function login(user = null, pass = null) {
  const username = user || process.env.MIDNITE_USERNAME || "Wise Naples";
  const password = pass || process.env.MIDNITE_PASSWORD || "921551";

  let eagleToken = null, eagleMemberId = "";
  let senToken = null, senMemberId = "";

  // Try Eagle (installer) login
  try {
    const opParams = { MemberID: username, PassWord: password };
    opParams.sign = makeSign(opParams);
    const opData = await midnitePost("/Eagle/v1/Operation/login", opParams);
    if (opData.token) { eagleToken = opData.token; eagleMemberId = String(opData.MemberAutoID || ""); }
  } catch (e) { /* try Senergytec */ }

  // Always also try Senergytec login — gives us end-user memberAutoId even when Eagle succeeds
  try {
    const params = { MemberID: username, Password: password, type: "1" };
    params.sign = makeSign(params);
    const data = await midnitePost("/Senergytec/web/v2/Inverterapi/UserLogin", { ...params, remember: false });
    if (data.status === "ok") { senToken = data.token; senMemberId = String(data.MemberAutoID || ""); }
  } catch (e) { /* installer-only account */ }

  if (!eagleToken && !senToken) throw new Error("Login failed: Invalid username or password");

  const memberAutoId = senMemberId || eagleMemberId;
  if (eagleToken) {
    // Installer path — store BOTH tokens so Senergytec endpoints always use senToken
    return { token: eagleToken, senToken: senToken || null, memberAutoId, accountType: "installer", username };
  }
  return { token: senToken, senToken: senToken, memberAutoId, accountType: "enduser", username };
}

// Cache Midnite logins (tokens are long-lived) so high-frequency polling (5s flow, status, …) doesn't
// hammer the Midnite login endpoint on every proxy call and trip its rate limits → 500s.
const _midAuthCache = new Map(); // username(lc) → { auth, ts }
async function loginCached(username, password) {
  const k = (username || "").toLowerCase();
  const hit = _midAuthCache.get(k);
  if (hit && Date.now() - hit.ts < 4 * 60 * 1000) return hit.auth;
  const auth = await login(username, password);
  _midAuthCache.set(k, { auth, ts: Date.now() });
  return auth;
}

// Handles the richer getInverterStatus response (has mppts[], smartPortA/B/C, etc.)
function normalizeRich(raw) {
  if (!raw?.data) return null;
  const d = raw.data;
  // grid netW: negative current on a line = exporting
  const gridNetW = (d.grid?.lines||[]).reduce((s,l)=>s+((l.current||0)<0?-1:1)*(l.power||0),0);
  return {
    inverter: {
      online: d.inverter?.online ?? true,
      model: d.inverter?.model || "",
      sn: d.inverter?.sn || "",
      temperature: d.inverter?.temperature || 0,
      lastUpdateTime: d.inverter?.lastUpdateTime || "",
      selfConsumptionPercent: d.inverter?.selfConsumptionPercent ?? null,
      selfSufficiencyPercent: d.inverter?.selfSufficiencyPercent ?? null,
      state: d.inverter?.state ?? null,
      workMode: d.inverter?.workMode ?? null,
      wifiSignal: d.inverter?.wifi?.mdb ?? null,
      dspVer: d.inverter?.dspVer || "",
      slaveDspVer: d.inverter?.slaveDspVer || "",
      csbVer: d.inverter?.csbVer || "",
    },
    photovoltaic: {
      mppts: d.photovoltaic?.mppts || [],
      power: d.photovoltaic?.power || { totalDc:0, peak:0 },
      production: d.photovoltaic?.production || { today:0, total:0 },
    },
    grid: {
      lines: d.grid?.lines || [],
      netW: gridNetW,
      sold: d.grid?.sold || { today:0, total:0 },
      consumption: d.grid?.consumption || { today:0, total:0 },
    },
    load: {
      lines: d.load?.lines || [],
      power: d.load?.power || { today:0, total:0 },
    },
    battery: {
      brand: d.battery?.brand || "",
      capacityAh: parseFloat(d.battery?.capacity || 0),
      voltage: d.battery?.voltage || 0,
      current: d.battery?.current || 0,
      charge: d.battery?.charge || 0,
      discharge: d.battery?.discharge || 0,
      soc: d.battery?.soc || 0,
      healthPercent: d.battery?.healthPercent || 0,
      temperature: d.battery?.temperature || 0,
      chargeIn: d.battery?.chargeIn || { today:0, total:0 },
      dischargeOut: d.battery?.dischargeOut || { today:0, total:0 },
      bmsStatus: d.battery?.bmsStatus || "",
      bmsFWVer: d.battery?.bmsFWVer || "",
    },
    smartPorts: {
      A: d.smartPortA || null,
      B: d.smartPortB || null,
      C: d.smartPortC || null,
    },
    gen: d.gen || null,
  };
}

function normalizeDetail(raw, sn) {
  if(!raw || raw.GoodsID === undefined) return null;
  const pvW = parseFloat(raw.TotalDCpower || 0);
  // Some inverter models (AIO and others) serve load through the EPS port rather than the AC load port.
  // Auto-detect: if loadCurrpac sums to zero but epsCurrpac has power, use epsCurrpac.
  const loadPacRaw = raw.loadCurrpac;
  const epsPacRaw = raw.epsCurrpac;
  const loadSum = (parseFloat(loadPacRaw?.[0]||0) + parseFloat(loadPacRaw?.[1]||0) + parseFloat(loadPacRaw?.[2]||0));
  const epsSum  = (parseFloat(epsPacRaw?.[0]||0)  + parseFloat(epsPacRaw?.[1]||0));
  const useEPS  = loadSum === 0 && epsSum > 0;
  const loadPac = useEPS ? epsPacRaw : loadPacRaw;
  const loadVac = useEPS ? raw.epsVac : raw.loadVac;
  const loadIac = useEPS ? raw.epsIac : raw.loadIac;
  const loadEnergyDay   = useEPS ? parseFloat(raw.EPSDay   || 0) : parseFloat(raw.ELDay   || 0);
  const loadEnergyTotal = useEPS ? parseFloat(raw.EPSTotal || 0) : parseFloat(raw.ELTotal || 0);
  const loadW = (parseFloat(loadPac?.[0] || 0) + parseFloat(loadPac?.[1] || 0) + parseFloat(loadPac?.[2] || 0));
  // gridCurrpac: positive = importing from grid, negative = exporting to grid
  const gridNetW = (parseFloat(raw.gridCurrpac?.[0] || 0) + parseFloat(raw.gridCurrpac?.[1] || 0) + parseFloat(raw.gridCurrpac?.[2] || 0));
  const batChargeW = parseFloat(raw.toPbat || 0);
  const batDischargeW = parseFloat(raw.fromPbat || 0);
  return {
    inverter: {
      online: true,
      model: raw.modelName || "",
      sn: raw.GoodsID,
      temperature: parseFloat(raw.Tntc || 0),
      lastUpdateTime: raw.DataTime || "",
    },
    photovoltaic: {
      power: { totalDc: pvW, peak: parseFloat(raw.Peackpower || 0) },
      production: {
        today: parseFloat(raw.EToday || 0) * 1000,
        total: parseFloat(raw.ETotal || 0) * 1000,
      },
    },
    grid: {
      lines: [
        { power: Math.abs(parseFloat(raw.gridCurrpac?.[0] || 0)), voltage: parseFloat(raw.gridVac?.[0] || 0), current: parseFloat(raw.gridIac?.[0] || 0), frequency: parseFloat(raw.gridFac || 0) },
        { power: Math.abs(parseFloat(raw.gridCurrpac?.[1] || 0)), voltage: parseFloat(raw.gridVac?.[1] || 0), current: parseFloat(raw.gridIac?.[1] || 0), frequency: parseFloat(raw.gridFac || 0) },
      ],
      netW: gridNetW,
      sold: { today: parseFloat(raw.ETDay || 0) * 1000, total: parseFloat(raw.ETTotal || 0) * 1000 },
      consumption: { today: parseFloat(raw.EFDay || 0) * 1000, total: parseFloat(raw.EFTotal || 0) * 1000 },
    },
    load: {
      lines: [
        { power: parseFloat(loadPac?.[0] || 0), voltage: parseFloat(loadVac?.[0] || 0), current: parseFloat(loadIac?.[0] || 0) },
        { power: parseFloat(loadPac?.[1] || 0), voltage: parseFloat(loadVac?.[1] || 0), current: parseFloat(loadIac?.[1] || 0) },
      ],
      power: { today: loadEnergyDay * 1000, total: loadEnergyTotal * 1000 },
    },
    battery: {
      brand: raw.brand || "",
      // Total bank Ah across BOTH BMS inputs (capacity is per-BMS total; a 2nd parallel bank lands in
      // capacity2). Summing fixes dual-BMS undercounts; single-bank systems keep capacity (capacity2 empty → +0).
      capacityAh: parseFloat(raw.capacity || 0) + parseFloat(raw.capacity2 || 0),
      voltage: parseFloat(raw.volt || 0),
      current: parseFloat(raw.cur || 0),
      charge: batChargeW,
      discharge: batDischargeW,
      soc: parseFloat(raw.SOC || 0),
      healthPercent: parseFloat(raw.SOH || 0),
      temperature: parseFloat(raw.BMS_temp || 0),
      // Etotal_batChrg/Dischrg are in kWh — convert to Wh for fmtE()
      chargeIn: { total: parseFloat(raw.Etotal_batChrg || 0) * 1000 },
      dischargeOut: { total: parseFloat(raw.Etotal_batDischrg || 0) * 1000 },
    },
  };
}

// ---- Access log (admin) ----------------------------------------------------
// Persists to Vercel KV when KV_REST_API_URL/TOKEN are set; otherwise keeps a recent
// in-memory buffer (resets on cold start / redeploy — add a KV store for durability).
let _accessLog = [];
function kvEnv() {
  return {
    url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
    tok: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
  };
}
async function kvCmd(cmd) {
  const { url, tok } = kvEnv();
  if (!url || !tok) return null;
  try {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
    return await r.json();
  } catch (e) { console.log("[kv]", e.message); return null; }
}
async function logAccess(evt) {
  const rec = { ...evt, ts: new Date().toISOString() };
  const kv = await kvCmd(["lpush", "accesslog", JSON.stringify(rec)]);
  if (kv) { await kvCmd(["ltrim", "accesslog", "0", "999"]); }
  else { _accessLog.unshift(rec); if (_accessLog.length > 500) _accessLog.length = 500; }
}
async function readAccessLog() {
  const kv = await kvCmd(["lrange", "accesslog", "0", "499"]);
  if (kv && Array.isArray(kv.result)) return kv.result.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
  return _accessLog;
}

// Detect "notifications tables not set up" across Postgres (42P01) and PostgREST
// (PGRST205 / "schema cache") error shapes, so we can show a clear setup hint.
function schemaMissing(err) {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || /schema cache|Could not find the table/i.test(err.message || "");
}
const SCHEMA_HINT = "Notifications tables aren't set up yet — run supabase/schema.sql in the Supabase SQL editor, then reload.";

// ── Per-site metric helpers (used by admin_fleet to avoid duplicating switch-case logic) ────────────
async function fetchFlowForSerials(serials, auth) {
  return Promise.all(serials.map(async sn => {
    const body = { GoodsID: sn }; body.sign = makeSign(body);
    try {
      const r = await midnitePost("/Eagle/v1/Inverterapi/getHybridFlowgraphRealTimeData", body, auth.token);
      return { sn, ok: true, online: r?.online ?? false,
        pv: parseFloat(r?.TotalDCpower || 0), grid: parseFloat(r?.gridCurrpac || 0),
        load: parseFloat(r?.loadCurrpac || 0), eps: parseFloat(r?.epsCurrpac || 0),
        gen: parseFloat(r?.genCurrpac || 0), battery: parseFloat(r?.Pbat || 0),
        soc: parseFloat(r?.SOC || 0) };
    } catch(e) { return { sn, ok: false, online: false }; }
  }));
}
async function fetchStatusForSerials(serials, autoIds, memberAutoId, auth) {
  return Promise.all(serials.map(async (sn, idx) => {
    const autoId = autoIds?.[idx];
    const memberId = memberAutoId || auth.memberAutoId;
    if (autoId && memberId) {
      try {
        const richBody = { AutoId: String(autoId), memberAutoID: String(memberId) }; richBody.sign = makeSign(richBody);
        const rich = await midnitePost("/Eagle/v1/Inverterapi/getInverterStatus", richBody, auth.token);
        if (rich?.data?.photovoltaic?.mppts) { const data = normalizeRich(rich); return { sn, ok: !!data, data }; }
      } catch(e) { /* fall through to detail endpoint */ }
    }
    const senTok = auth.senToken || auth.token;
    const body = { GoodsID: sn, MemberAutoID: auth.memberAutoId }; body.sign = makeSign(body);
    try {
      const raw = await midnitePost("/Senergytec/web/v2/Inverterapi/InverterDetailInfoNewone", body, senTok);
      const data = normalizeDetail(raw, sn); return { sn, ok: !!data, data };
    } catch(e) { return { sn, ok: false, data: null }; }
  }));
}

// ── Site list loader (extracted so the `sites` action AND share-scoping can both use it) ─────────────
async function loadSites(auth) {
  if (auth.accountType === "installer") {
    const now = new Date();
    const baseBody = { MemberID: auth.username, EndUserName: "", OperationName: "", GoodsID: "", inDate: now.toISOString().split("T")[0], inTime: now.toTimeString().split(" ")[0], status: 0 };
    const sites = [];
    for (let page = 1; page <= 100; page++) {
      const body = { ...baseBody, Page: page }; body.sign = makeSign(body);
      const data = await midnitePost("/Eagle/v1/Operation/terminaluserinfo", body, auth.token);
      const pageSites = Array.isArray(data) ? data : []; sites.push(...pageSites);
      if (pageSites.length === 0) break;
    }
    const autoIdMap = {};
    for (const memberID of new Set(sites.map(s => s.MemberID).filter(Boolean))) {
      try {
        const ilb = { MemberID: memberID }; ilb.sign = makeSign(ilb);
        const result = await midnitePost("/Eagle/v1/Inverterapi/InverterList", ilb, auth.token);
        for (const inv of (result?.AllInverterList || [])) if (inv.GoodsID && inv.AutoID) autoIdMap[inv.GoodsID] = { autoId: String(inv.AutoID), memberAutoId: String(inv.MemberAutoID || "") };
      } catch (e) { console.log("[Eagle InverterList err]", e.message); }
    }
    const enriched = sites.map(s => {
      const firstSn = typeof s.GoodsID?.[0] === "string" ? s.GoodsID[0] : s.GoodsID?.[0]?.GoodsID;
      const siteMemberAutoId = autoIdMap[firstSn]?.memberAutoId || s.MemberAutoID || "";
      return { ...s, MemberAutoID: siteMemberAutoId, GoodsID: (s.GoodsID || []).map(g => { const sn = typeof g === "string" ? g : g.GoodsID; return { GoodsID: sn, AutoID: autoIdMap[sn]?.autoId || null }; }) };
    });
    return { accountType: "installer", sites: enriched };
  }
  const glBody = { MemberAutoID: auth.memberAutoId, inputValue: "" }; glBody.sign = makeSign(glBody);
  const groups = await midnitePost("/Senergytec/web/v2/Inverterapi/GroupList", glBody, auth.token);
  const sites = [];
  for (const g of (groups?.AllGroupList || [])) {
    const ilBody = { MemberAutoID: auth.memberAutoId, GroupAutoID: g.AutoID }; ilBody.sign = makeSign(ilBody);
    const result = await midnitePost("/Senergytec/web/v2/Inverterapi/InverterList", ilBody, auth.token);
    const list = result?.AllInverterList || []; const status = g.InverterStatus || {};
    sites.push({ MemberID: auth.username, MemberAutoID: auth.memberAutoId, GoodsID: list.map(d => ({ GoodsID: d.GoodsID, AutoID: d.AutoID ?? d.InverterAutoID ?? d.auto_id ?? d.id ?? null })), MemberStateCount: [status.Green || 0, status.yellow || 0, status.red || 0, status.gray || 0] });
  }
  return { accountType: "enduser", sites };
}
const _sitesCache = new Map(); // accountId → { data, ts } (3-min TTL; shared between owner + shared viewers)
async function loadSitesCached(auth, accountId) {
  const k = accountId || auth.username;
  const hit = _sitesCache.get(k);
  if (hit && Date.now() - hit.ts < 3 * 60 * 1000) return hit.data;
  const data = await loadSites(auth);
  _sitesCache.set(k, { data, ts: Date.now() });
  return data;
}

// ── Share resolution: a request's accountId is either the user's OWN account, or one shared TO them. ─
// Returns { acct, owned, sharedSites:string[]|null }. Shared access is VIEW-ONLY and scoped to the
// shared site_names; credentials stay server-side (we use the owner's stored creds).
async function resolveAccount(userId, accountId) {
  const sb = supabaseAdmin();
  let q = sb.from("midnite_accounts").select("*").eq("user_id", userId);
  if (accountId) q = q.eq("id", accountId);
  const { data: owned } = await q.order("created_at").limit(1);
  if (owned && owned[0]) return { acct: owned[0], owned: true, sharedSites: null };
  if (accountId) {
    try {
      const { data: shares } = await sb.from("site_shares").select("site_name").eq("owner_account_id", accountId).eq("shared_with_user_id", userId).eq("status", "active");
      if (shares && shares.length) {
        const { data: oacct } = await sb.from("midnite_accounts").select("*").eq("id", accountId).maybeSingle();
        if (oacct) return { acct: oacct, owned: false, sharedSites: shares.map(s => s.site_name) };
      }
    } catch (e) { /* site_shares table may not exist yet → fall through */ }
  }
  const e = new Error("No linked Midnite account"); e.code = 409; throw e;
}
// Data actions a shared (view-only) viewer may call.
// "diagnostics" is read-only and admin-only (checked in its case); it is allowed here so an admin can capture
// raw data for a site someone shared with them.
// Generator registers the app may write: GEN_WRITABLE, shared with writeShadow() in lib/midniteServer.js.
const SHARED_ALLOWED = new Set(["sites", "status", "flow", "flowrt", "day", "dayexcel", "month", "year", "logsearch", "logview", "diagnostics", "sitemode"]);
// Reject requests for serials/sites outside what's actually shared with the viewer.
async function assertSharedScope(auth, accountId, sharedSites, action, body) {
  if (action === "sites") return;
  if (action === "logview") { if (body?.site && !sharedSites.includes(body.site)) { const e = new Error("forbidden"); e.code = 403; throw e; } return; }
  const reqSerials = [];
  if (Array.isArray(body?.serials)) reqSerials.push(...body.serials);
  if (body?.sn) reqSerials.push(body.sn);
  if (body?.serial) reqSerials.push(body.serial);
  if (!reqSerials.length) return;
  const { sites } = await loadSitesCached(auth, accountId);
  const allowed = new Set();
  for (const s of sites) if (sharedSites.includes(s.MemberID)) for (const g of (s.GoodsID || [])) allowed.add(typeof g === "string" ? g : g.GoodsID);
  for (const sn of reqSerials) if (!allowed.has(sn)) { const e = new Error("That inverter isn't part of a site shared with you."); e.code = 403; throw e; }
}

// ── Diagnostics capture (admin-only, read-only) ─────────────────────────────────────────────────────
// Collects the RAW vendor responses for every inverter at a site, next to what our normalizers make of
// them, so data problems (3-phase, AC-coupled PV, export sign, multi-system sites) can be diagnosed
// without the site's Midnite login. Nothing is written to the inverter or the vendor.
const DIAG_REDACT = /^(token|accesstoken|access_token|password|pwd|passwd|sign|secret|authorization)$/i;
function diagRedact(v, depth = 0) {
  if (depth > 12 || v == null) return v;
  if (Array.isArray(v)) return v.map((x) => diagRedact(x, depth + 1));
  if (typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = DIAG_REDACT.test(k) ? "[redacted]" : diagRedact(x, depth + 1);
    return o;
  }
  return v;
}
async function diagTry(fn) {
  const t0 = Date.now();
  try { return { ok: true, ms: Date.now() - t0, data: diagRedact(await fn()) }; }
  catch (e) { return { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 500) }; }
}
async function diagExcelCsv(memberId, sn, date) {
  const sign = makeSign({ MemberID: memberId, inDate: date, GoodsID: sn });
  const enc = encodeURIComponent;
  const url = `${BASE}/Eagle/v1//Excel/hybridStatusExcelMidNite?MemberID=${enc(memberId)}&inDate=${enc(date)}&GoodsID=${enc(sn)}&sign=${enc(sign)}`;
  const resp = await fetch(url, { headers: {
    "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
    "Referer": "https://service.midnitepower.com/",
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
    "Cookie": "timezone=America%2FNew_York",
  }});
  const text = await resp.text();
  if (!resp.ok) throw new Error(`excel ${resp.status}: ${text.slice(0, 200)}`);
  return { lines: text.split(/\r?\n/).filter((l) => l.trim().length) };
}
async function collectInverterDiagnostics(auth, { sn, autoId, memberAutoId, memberId, dates, month, year }) {
  const memberAuto = memberAutoId || auth.memberAutoId;
  const sign = (b) => { b.sign = makeSign(b); return b; };
  const out = { sn, autoId: autoId ?? null };
  const tasks = {
    rich: () => (autoId && memberAuto)
      ? midnitePost("/Eagle/v1/Inverterapi/getInverterStatus", sign({ AutoId: String(autoId), memberAutoID: String(memberAuto) }), auth.token)
      : Promise.reject(new Error("no autoId/memberAutoId")),
    detail: () => midnitePost("/Senergytec/web/v2/Inverterapi/InverterDetailInfoNewone", sign({ GoodsID: sn, MemberAutoID: auth.memberAutoId }), auth.senToken || auth.token),
    flowrt: () => midnitePost("/Eagle/v1/Inverterapi/getHybridFlowgraphRealTimeData", sign({ GoodsID: sn }), auth.token),
    month: () => midnitePost("/Senergytec/web/v2/Inverterapi/monthProductionAndConsumptionArea", sign({ GoodsID: sn, date: month }), auth.token),
    year: () => midnitePost("/Senergytec/web/v2/Inverterapi/yearProductionAndConsumptionArea", sign({ GoodsID: sn, date: year }), auth.token),
  };
  for (const d of dates) {
    tasks[`day_${d}`] = () => midnitePost("/Senergytec/web/v2/Inverterapi/dayProductionAndConsumptionAreaTime", sign({ GoodsID: sn, date: d }), auth.token);
    tasks[`csv_${d}`] = () => diagExcelCsv(memberId, sn, d);
  }
  const keys = Object.keys(tasks);
  const results = await Promise.all(keys.map((k) => diagTry(tasks[k])));
  keys.forEach((k, i) => { out[k] = results[i]; });
  // What our normalizers make of the same raw data (so raw vs. app view can be compared side by side).
  out.normalized = {
    rich: out.rich.ok && out.rich.data?.data ? normalizeRich(out.rich.data) : null,
    detail: out.detail.ok ? normalizeDetail(out.detail.data, sn) : null,
    flowrt: out.flowrt.ok ? {
      pv: parseFloat(out.flowrt.data?.TotalDCpower || 0), grid: parseFloat(out.flowrt.data?.gridCurrpac || 0),
      load: parseFloat(out.flowrt.data?.loadCurrpac || 0), eps: parseFloat(out.flowrt.data?.epsCurrpac || 0),
      gen: parseFloat(out.flowrt.data?.genCurrpac || 0), battery: parseFloat(out.flowrt.data?.Pbat || 0),
    } : null,
  };
  return out;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.status(200).end();

  const action = req.query.action;
  try {
    // ── SaaS authentication (Supabase) ──────────────────────────────────────
    const { user, role } = await getSaasUser(req);

    // Account-management actions — no linked Midnite account required.
    if (action === "accounts") {
      const sb = supabaseAdmin();
      const [{ data }, { data: prof }, { data: photos }] = await Promise.all([
        sb.from("midnite_accounts").select("id,label,midnite_username,account_type,created_at").eq("user_id", user.id).order("created_at"),
        sb.from("profiles").select("display_name,avatar_url").eq("id", user.id).maybeSingle(),
        sb.from("site_photos").select("site_name,url").eq("user_id", user.id),
      ]);
      const sitePhotos = Object.fromEntries((photos || []).map(p => [p.site_name, p.url]));
      // Incoming shares: claim any pending invites for this email, then surface shared accounts (read-only).
      let sharedAccounts = [];
      try {
        await sb.from("site_shares").update({ shared_with_user_id: user.id, status: "active", accepted_at: new Date().toISOString() })
          .eq("shared_with_email", (user.email || "").toLowerCase()).is("shared_with_user_id", null).eq("status", "pending");
        const { data: shares } = await sb.from("site_shares").select("owner_account_id,site_name").eq("shared_with_user_id", user.id).eq("status", "active");
        if (shares?.length) {
          const ownerAcctIds = [...new Set(shares.map(s => s.owner_account_id))];
          const { data: oaccts } = await sb.from("midnite_accounts").select("id,label,midnite_username,account_type,user_id").in("id", ownerAcctIds);
          const ownerUserIds = [...new Set((oaccts || []).map(a => a.user_id))];
          const { data: ownerProfs } = await sb.from("profiles").select("id,display_name,email").in("id", ownerUserIds);
          const profById = Object.fromEntries((ownerProfs || []).map(p => [p.id, p]));
          sharedAccounts = (oaccts || []).map(a => { const op = profById[a.user_id]; return { id: a.id, label: a.label || a.midnite_username, account_type: a.account_type, shared: true, ownerName: op?.display_name || op?.email || "a Sentinel user", sites: shares.filter(s => s.owner_account_id === a.id).map(s => s.site_name) }; });
          // Surface the OWNER's site photos for shared sites (view-only) so the viewer sees the same image.
          const acctOwner = Object.fromEntries((oaccts || []).map(a => [a.id, a.user_id]));
          const ownerKeys = shares.map(s => ({ uid: acctOwner[s.owner_account_id], site: s.site_name })).filter(k => k.uid);
          if (ownerKeys.length) {
            const { data: ownerPhotos } = await sb.from("site_photos").select("user_id,site_name,url")
              .in("user_id", [...new Set(ownerKeys.map(k => k.uid))]).in("site_name", [...new Set(ownerKeys.map(k => k.site))]);
            const wanted = new Set(ownerKeys.map(k => `${k.uid}|${k.site}`));
            for (const p of (ownerPhotos || [])) if (wanted.has(`${p.user_id}|${p.site_name}`)) sitePhotos[p.site_name] = p.url;
          }
        }
      } catch (e) { /* site_shares not set up yet → no shared accounts */ }
      return res.json({ role, email: user.email, accounts: data || [], sharedAccounts, profile: prof || {}, sitePhotos });
    }
    // ── Site sharing (owner-side management; DB + email only) ──────────────────
    if (action === "share_create") {
      const sb = supabaseAdmin();
      const { accountId, site, email } = req.body || {};
      const em = String(email || "").trim().toLowerCase();
      if (!accountId || !site || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return res.status(400).json({ error: "A valid account, site, and recipient email are required." });
      if (em === (user.email || "").toLowerCase()) return res.status(400).json({ error: "You can't share a site with yourself." });
      const { data: own } = await sb.from("midnite_accounts").select("id").eq("id", accountId).eq("user_id", user.id).maybeSingle();
      if (!own) return res.status(403).json({ error: "That account isn't yours." });
      const { data: prof } = await sb.from("profiles").select("id").eq("email", em).maybeSingle();
      const row = { owner_user_id: user.id, owner_account_id: accountId, site_name: site, shared_with_email: em, shared_with_user_id: prof?.id || null, role: "viewer", status: prof ? "active" : "pending", accepted_at: prof ? new Date().toISOString() : null, revoked_at: null };
      const { data: ins, error } = await sb.from("site_shares").upsert(row, { onConflict: "owner_account_id,site_name,shared_with_email" }).select("id,site_name,shared_with_email,status").single();
      if (error) return res.status(500).json({ error: schemaMissing(error) ? "Sharing isn't set up yet — run supabase/schema.sql in Supabase." : error.message });
      const ownerName = (await sb.from("profiles").select("display_name").eq("id", user.id).maybeSingle()).data?.display_name || user.email;
      // Report the REAL send outcome (not just "a transport is configured") so a rejected email is visible.
      let sent;
      try { sent = await send({ channel: "email", to: em, message: prof ? buildShareMessage({ ownerName, siteName: site }) : buildShareInviteMessage({ ownerName, siteName: site, email: em }) }); }
      catch (e) { sent = { ok: false, reason: e.message || String(e) }; }
      if (!sent?.ok) console.error("[share_create] email to", em, "failed:", sent?.reason);
      return res.json({ share: ins, emailed: !!sent?.ok, emailError: sent?.ok ? null : (sent?.reason || "unknown error"), emailConfigured: channelConfigured("email"), pending: !prof });
    }
    if (action === "share_list") {
      const sb = supabaseAdmin();
      const accountId = req.body?.accountId || null;
      let oq = sb.from("site_shares").select("id,owner_account_id,site_name,shared_with_email,status,created_at").eq("owner_user_id", user.id).neq("status", "revoked").order("created_at", { ascending: false });
      if (accountId) oq = oq.eq("owner_account_id", accountId);
      const { data: outgoing, error } = await oq;
      if (error) return res.json({ outgoing: [], incoming: [], unconfigured: schemaMissing(error) });
      const { data: incoming } = await sb.from("site_shares").select("id,owner_account_id,site_name,status,created_at").eq("shared_with_user_id", user.id).eq("status", "active").order("created_at", { ascending: false });
      return res.json({ outgoing: outgoing || [], incoming: incoming || [] });
    }
    if (action === "share_revoke") {
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ error: "id required" });
      await supabaseAdmin().from("site_shares").update({ status: "revoked", revoked_at: new Date().toISOString() }).eq("id", id).eq("owner_user_id", user.id);
      return res.json({ ok: true });
    }
    if (action === "updateprofile") {
      const { display_name, avatar_url } = req.body || {};
      const patch = {};
      if (display_name !== undefined) patch.display_name = display_name;
      if (avatar_url !== undefined) patch.avatar_url = avatar_url;
      if (Object.keys(patch).length) await supabaseAdmin().from("profiles").update(patch).eq("id", user.id);
      return res.json({ ok: true });
    }
    if (action === "setsitephoto") {
      const { site, url } = req.body || {};
      if (!site) return res.status(400).json({ error: "site required" });
      const sb = supabaseAdmin();
      // A site shared TO this user is view-only — only the owner may set its photo.
      try {
        const { data: sh } = await sb.from("site_shares").select("id").eq("shared_with_user_id", user.id).eq("status", "active").eq("site_name", site).limit(1);
        if (sh && sh.length) return res.status(403).json({ error: "This site is shared with you view-only — only the owner can change its photo." });
      } catch (e) { /* site_shares table missing → nothing to block */ }
      if (url) await sb.from("site_photos").upsert({ user_id: user.id, site_name: site, url, updated_at: new Date().toISOString() });
      else await sb.from("site_photos").delete().eq("user_id", user.id).eq("site_name", site);
      return res.json({ ok: true });
    }
    if (action === "linkaccount") {
      const { username, password, label } = req.body || {};
      if (!username || !password) return res.status(400).json({ error: "Midnite username and password required" });
      let v; try { v = await login(username, password); } catch (e) { return res.status(400).json({ error: "Those Midnite credentials didn't work." }); }
      const sb = supabaseAdmin();
      const { data: mine } = await sb.from("midnite_accounts").select("id").eq("user_id", user.id);
      if (role !== "admin" && (mine || []).length >= 1)
        return res.status(403).json({ error: "Your plan allows one linked Midnite account. Relink it from Settings." });
      const { data: ins, error } = await sb.from("midnite_accounts")
        .insert({ user_id: user.id, label: label || username, midnite_username: username, enc_password: encryptCred(password), account_type: v.accountType })
        .select("id,label,midnite_username,account_type,created_at").single();
      if (error) return res.status(error.code === "23505" ? 409 : 500)
        .json({ error: error.code === "23505" ? "This Midnite account is already linked to another login." : error.message });
      await logAccess({ type: "link", user: user.email, account: username });
      return res.json({ account: ins });
    }
    if (action === "unlinkaccount") {
      const { id } = req.body || {};
      const sb = supabaseAdmin();
      await sb.from("midnite_accounts").delete().eq("id", id).eq("user_id", user.id);
      return res.json({ ok: true });
    }

    // ── Notifications / alerts (DB + email only — no Midnite login needed) ─────
    if (action === "alertrules") {
      const sb = supabaseAdmin();
      const deviceId = req.body?.deviceId || null;
      let q = sb.from("notification_rules").select("*").eq("user_id", user.id).order("created_at");
      if (deviceId) q = q.eq("device_id", deviceId);
      const { data: rulesList, error: lerr } = await q;
      if (lerr) return res.status(500).json({ error: schemaMissing(lerr) ? SCHEMA_HINT : lerr.message });
      const day = new Date().toISOString().slice(0, 10);
      const { data: qrow } = await sb.from("notification_quota").select("count").eq("user_id", user.id).eq("day", day).maybeSingle();
      return res.json({
        rules: rulesList || [],
        entitled: true,                       // all signed-in users (see lib/notifications/server.js isEntitled)
        emailConfigured: channelConfigured("email"),
        dailyCap: DAILY_CAP(),
        dailyUsed: qrow?.count || 0,
      });
    }
    if (action === "alertrule_save") {
      const b = req.body || {};
      const t = getTrigger(b.trigger_type);
      if (!t) return res.status(400).json({ error: "Unknown trigger type" });
      let threshold = Number(b.threshold_value);
      if (!Number.isFinite(threshold)) return res.status(400).json({ error: "A threshold value is required" });
      if (t.min != null) threshold = Math.max(t.min, threshold);
      if (t.max != null) threshold = Math.min(t.max, threshold);
      if (!b.device_id) return res.status(400).json({ error: "device_id required" });
      const sb = supabaseAdmin();
      // Device ownership: the account the rule is attached to must belong to this user.
      let accountId = b.account_id || null;
      if (accountId) {
        const { data: own } = await sb.from("midnite_accounts").select("id").eq("id", accountId).eq("user_id", user.id).maybeSingle();
        if (!own) return res.status(403).json({ error: "That account isn't yours" });
      }
      const row = {
        user_id: user.id,
        account_id: accountId,
        site_name: b.site_name || null,
        device_id: String(b.device_id),
        device_label: b.device_label || null,
        name: b.name || null,
        trigger_type: b.trigger_type,
        threshold_value: threshold,
        channel: "email",
        enabled: b.enabled === undefined ? true : !!b.enabled,
        cooldown_minutes: Number.isFinite(Number(b.cooldown_minutes)) ? Math.max(0, Math.round(Number(b.cooldown_minutes))) : 60,
        trigger_after_time: t.timeGate ? (b.trigger_after_time || t.defaultAfterTime || null) : null,
      };
      const saveErr = (error) => schemaMissing(error) ? SCHEMA_HINT : error.message;
      if (b.id) {
        const { data: upd, error } = await sb.from("notification_rules").update(row).eq("id", b.id).eq("user_id", user.id).select("*").single();
        if (error) return res.status(500).json({ error: saveErr(error) });
        return res.json({ rule: upd });
      }
      const { data: ins, error } = await sb.from("notification_rules").insert(row).select("*").single();
      if (error) return res.status(500).json({ error: saveErr(error) });
      return res.json({ rule: ins });
    }
    if (action === "alertrule_delete") {
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ error: "id required" });
      await supabaseAdmin().from("notification_rules").delete().eq("id", id).eq("user_id", user.id);
      return res.json({ ok: true });
    }
    if (action === "alertlog") {
      const { data: log } = await supabaseAdmin().from("notification_log")
        .select("*").eq("user_id", user.id).order("sent_at", { ascending: false }).limit(50);
      return res.json({ log: log || [] });
    }
    if (action === "alerttest") {
      const b = req.body || {};
      if (!channelConfigured("email"))
        return res.status(400).json({ error: "Email isn't configured yet — set RESEND_API_KEY in the environment to enable delivery." });
      const to = user.email;
      if (!to) return res.status(400).json({ error: "No email is set on your account" });
      let ruleSummary = "";
      if (b.id) {
        const { data: r } = await supabaseAdmin().from("notification_rules").select("*").eq("id", b.id).eq("user_id", user.id).maybeSingle();
        if (r) { const tt = getTrigger(r.trigger_type); ruleSummary = tt ? `${tt.label} ${r.threshold_value} ${tt.unit}` : r.trigger_type; }
      }
      const message = buildTestMessage({ siteName: b.site_name || "", deviceLabel: b.device_label || "", deviceId: b.device_id || "(test)", ruleSummary });
      const r = await send({ channel: "email", to, message });
      try {
        await supabaseAdmin().from("notification_log").insert({
          user_id: user.id, device_id: b.device_id || null, trigger_type: "test", channel: "email",
          status: r.ok ? "sent" : (r.skipped ? "skipped" : "failed"), detail: r.ok ? (r.providerId || "test") : (r.reason || ""),
        });
      } catch {}
      if (!r.ok) return res.status(502).json({ error: r.reason || "send failed", to });
      return res.json({ ok: true, to });
    }

    // ── Daily digest config (DB only) + test-send (does its own Midnite login) ──
    if (action === "digest_get") {
      const sb = supabaseAdmin();
      const { data, error } = await sb.from("notification_digests")
        .select("*").eq("user_id", user.id).eq("frequency", "daily").maybeSingle();
      if (error && !schemaMissing(error)) return res.status(500).json({ error: error.message });
      return res.json({
        digest: data || null,
        emailConfigured: channelConfigured("email"),
        schemaReady: !schemaMissing(error || {}),
      });
    }
    if (action === "digest_save") {
      const b = req.body || {};
      const sb = supabaseAdmin();
      let accountId = b.account_id || null;
      if (accountId) {
        const { data: own } = await sb.from("midnite_accounts").select("id").eq("id", accountId).eq("user_id", user.id).maybeSingle();
        if (!own) return res.status(403).json({ error: "That account isn't yours" });
      }
      const hour = Number(b.send_hour);
      const row = {
        user_id: user.id,
        account_id: accountId,
        frequency: "daily",
        channel: "email",
        enabled: b.enabled === undefined ? true : !!b.enabled,
        send_hour: Number.isFinite(hour) ? Math.max(0, Math.min(23, Math.round(hour))) : 7,
        timezone: (b.timezone || "America/New_York").slice(0, 64),
        site_name: b.site_name || null,
      };
      const { data, error } = await sb.from("notification_digests")
        .upsert(row, { onConflict: "user_id,frequency" }).select("*").single();
      if (error) return res.status(500).json({ error: schemaMissing(error) ? SCHEMA_HINT : error.message });
      return res.json({ digest: data });
    }
    if (action === "digest_test") {
      const b = req.body || {};
      if (!channelConfigured("email"))
        return res.status(400).json({ error: "Email isn't configured yet — set RESEND_API_KEY in the environment to enable delivery." });
      const to = user.email;
      if (!to) return res.status(400).json({ error: "No email is set on your account" });
      // Use the requested account (verified to be the user's) or their first one.
      const sb = supabaseAdmin();
      let acct = null;
      if (b.account_id) {
        const { data } = await sb.from("midnite_accounts").select("id,midnite_username,enc_password").eq("id", b.account_id).eq("user_id", user.id).maybeSingle();
        acct = data || null;
      }
      if (!acct) {
        const { data } = await sb.from("midnite_accounts").select("id,midnite_username,enc_password").eq("user_id", user.id).order("created_at").limit(1);
        acct = data?.[0] || null;
      }
      if (!acct) return res.status(400).json({ error: "Link a Midnite account first." });
      const r = await buildAndSendDigest({ acct, to, tz: b.timezone || "America/New_York", siteFilter: b.site_name || null, force: true });
      if (!r.ok && !r.empty) return res.status(502).json({ error: r.reason || "send failed", to });
      return res.json({ ok: true, to, empty: !!r.empty, sites: r.sites || 0 });
    }

    if (action === "admin_users") {
      if (role !== "admin") return res.status(403).json({ error: "forbidden" });
      const sb = supabaseAdmin();
      const { data: authData, error } = await sb.auth.admin.listUsers({ perPage: 1000 });
      if (error) return res.status(500).json({ error: error.message });
      const [{ data: profiles }, { data: accounts }] = await Promise.all([
        sb.from("profiles").select("id,display_name,role"),
        sb.from("midnite_accounts").select("user_id,midnite_username,label,account_type"),
      ]);
      const profMap = Object.fromEntries((profiles || []).map(p => [p.id, p]));
      const acctMap = {};
      for (const a of (accounts || [])) {
        if (!acctMap[a.user_id]) acctMap[a.user_id] = [];
        acctMap[a.user_id].push(a);
      }
      const users = (authData?.users || []).map(u => ({
        id: u.id,
        email: u.email,
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at,
        profile: profMap[u.id] || {},
        accounts: acctMap[u.id] || [],
      }));
      return res.json({ users });
    }
    if (action === "admin_reset_password") {
      if (role !== "admin") return res.status(403).json({ error: "forbidden" });
      const { email: targetEmail } = req.body || {};
      if (!targetEmail) return res.status(400).json({ error: "email required" });
      const sb = supabaseAdmin();
      const { error } = await sb.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: (process.env.NEXT_PUBLIC_APP_URL || "https://midnite-rose.vercel.app") + "/",
      });
      if (error) return res.status(500).json({ error: error.message });
      return res.json({ ok: true });
    }
    if (action === "admin_link_account") {
      if (role !== "admin") return res.status(403).json({ error: "forbidden" });
      const { targetEmail, username, password: targetPw, label } = req.body || {};
      if (!targetEmail || !username || !targetPw) return res.status(400).json({ error: "targetEmail, username, and password required" });
      const sb = supabaseAdmin();
      // Find the target Supabase user by email.
      const { data: authData, error: listErr } = await sb.auth.admin.listUsers({ perPage: 1000 });
      if (listErr) return res.status(500).json({ error: listErr.message });
      const targetUser = (authData?.users || []).find(u => (u.email || "").toLowerCase() === targetEmail.toLowerCase());
      if (!targetUser) return res.status(404).json({ error: `No Sentinel account found for ${targetEmail}` });
      // Enforce one-linked-account limit for non-admin target users.
      const { data: prof } = await sb.from("profiles").select("role").eq("id", targetUser.id).maybeSingle();
      const targetRole = prof?.role || "user";
      const { data: existing } = await sb.from("midnite_accounts").select("id").eq("user_id", targetUser.id);
      if (targetRole !== "admin" && (existing || []).length >= 1)
        return res.status(409).json({ error: "That user already has a linked Midnite account. Unlink it first via Settings." });
      // Validate the Midnite credentials.
      let v; try { v = await login(username, targetPw); } catch (e) { return res.status(400).json({ error: "Midnite login failed — check the username and password." }); }
      const { data: ins, error: insErr } = await sb.from("midnite_accounts")
        .insert({ user_id: targetUser.id, label: label || username, midnite_username: username, enc_password: encryptCred(targetPw), account_type: v.accountType })
        .select("id,label,midnite_username,account_type,created_at").single();
      if (insErr) return res.status(insErr.code === "23505" ? 409 : 500)
        .json({ error: insErr.code === "23505" ? "That Midnite account is already linked to another login." : insErr.message });
      await logAccess({ type: "link", user: targetEmail, account: username });
      return res.json({ ok: true, account: ins });
    }

    if (action === "admin_unlink_account") {
      if (role !== "admin") return res.status(403).json({ error: "forbidden" });
      const { targetEmail } = req.body || {};
      if (!targetEmail) return res.status(400).json({ error: "targetEmail required" });
      const sb = supabaseAdmin();
      const { data: authData, error: listErr } = await sb.auth.admin.listUsers({ perPage: 1000 });
      if (listErr) return res.status(500).json({ error: listErr.message });
      const targetUser = (authData?.users || []).find(u => (u.email || "").toLowerCase() === targetEmail.toLowerCase());
      if (!targetUser) return res.status(404).json({ error: `No Sentinel account found for ${targetEmail}` });
      const { data: accts } = await sb.from("midnite_accounts").select("id,midnite_username").eq("user_id", targetUser.id);
      if (!accts || accts.length === 0) return res.status(404).json({ error: "No linked Midnite account found for that user" });
      await sb.from("midnite_accounts").delete().eq("user_id", targetUser.id);
      await logAccess({ type: "unlink", user: targetEmail, account: (accts[0]?.midnite_username || "?") });
      return res.json({ ok: true, removed: accts.map(a => a.midnite_username) });
    }

    if (action === "admin_fleet") {
      // Returns live + daily metrics for every site visible to the admin. By default, only the admin's
      // own linked Midnite accounts are queried (typically FLOSOL2 = the full installer fleet).
      // Pass allUsers:true to also pull in every other user's linked accounts (e.g. site-owner logins).
      if (role !== "admin") return res.status(403).json({ error: "forbidden" });
      const { allUsers = false } = req.body || {};
      const sb = supabaseAdmin();

      const { data: myAccts } = await sb.from("midnite_accounts")
        .select("id,user_id,midnite_username,enc_password,account_type").eq("user_id", user.id);
      const acctSets = (myAccts || []).map(a => ({ ...a, ownerEmail: null }));

      if (allUsers) {
        const { data: otherAccts } = await sb.from("midnite_accounts")
          .select("id,user_id,midnite_username,enc_password,account_type").neq("user_id", user.id);
        const otherIds = [...new Set((otherAccts || []).map(a => a.user_id))];
        const { data: profs } = otherIds.length
          ? await sb.from("profiles").select("id,email").in("id", otherIds)
          : { data: [] };
        const emailById = Object.fromEntries((profs || []).map(p => [p.id, p.email]));
        for (const a of (otherAccts || [])) acctSets.push({ ...a, ownerEmail: emailById[a.user_id] || "unknown" });
      }

      const allSiteRows = [];
      for (const acct of acctSets) {
        try {
          const pw = decryptCred(acct.enc_password);
          const acctAuth = await loginCached(acct.midnite_username, pw);
          const { sites } = await loadSites(acctAuth);
          const siteMetrics = await Promise.all(sites.map(async s => {
            const serials = (s.GoodsID || []).map(g => (typeof g === "string" ? g : g.GoodsID)).filter(Boolean);
            const autoIds  = (s.GoodsID || []).map(g => (typeof g === "object" ? g.AutoID : null));
            const memberAutoId = s.MemberAutoID || "";
            const [flowRes, statusRes] = await Promise.all([
              fetchFlowForSerials(serials, acctAuth).catch(() => []),
              fetchStatusForSerials(serials, autoIds, memberAutoId, acctAuth).catch(() => []),
            ]);
            const inv = statusRes.filter(r => r?.ok && r?.data);
            const fl  = flowRes.filter(f => f?.ok !== false);
            const flOnline = fl.filter(f => f.online);
            const total = serials.length;
            const onlineN = fl.length ? flOnline.length : inv.length;
            const statusLabel = total === 0 ? "offline" : onlineN === 0 ? "offline" : onlineN < total ? "partial" : "online";
            let pv = null, load = null, gridNet = null, batNet = null, liveSoc = null;
            if (flOnline.length) {
              pv = flOnline.reduce((a, f) => a + (f.pv || 0), 0);
              load = flOnline.reduce((a, f) => a + (f.load > 0 ? f.load : (f.eps || 0)), 0);
              gridNet = flOnline.reduce((a, f) => a + (f.grid || 0), 0);
              batNet = pv + gridNet + flOnline.reduce((a, f) => a + (f.gen || 0), 0) - load;
              const ss = flOnline.map(f => f.soc).filter(v => v > 0);
              liveSoc = ss.length ? ss.reduce((a, b) => a + b, 0) / ss.length : null;
            } else if (inv.length) {
              pv      = inv.reduce((a, i) => a + (i.data.photovoltaic?.power?.totalDc || 0), 0);
              gridNet = inv.reduce((a, i) => a + (i.data.grid?.netW || 0), 0);
            }
            let soc = null, pvToday = null, expToday = null, impToday = null, updated = null;
            if (inv.length) {
              const socA = inv.filter(i => (i.data.battery?.soc || 0) > 0);
              soc = liveSoc ?? (socA.length ? socA.reduce((a, i) => a + i.data.battery.soc, 0) / socA.length : null);
              pvToday  = inv.reduce((a, i) => a + (i.data.photovoltaic?.production?.today || 0), 0);
              expToday = inv.reduce((a, i) => a + (i.data.grid?.sold?.today || 0), 0);
              impToday = inv.reduce((a, i) => a + (i.data.grid?.consumption?.today || 0), 0);
              updated  = inv.map(i => i.data.inverter?.lastUpdateTime).filter(Boolean).sort().slice(-1)[0] || null;
            } else { soc = liveSoc; }
            // Consumed today ≈ PV + imported − exported (energy balance; excludes intra-day battery cycling)
            const consumedToday = (pvToday != null && expToday != null && impToday != null)
              ? pvToday - expToday + impToday : null;
            return { name: s.MemberID, ownerEmail: acct.ownerEmail, total, status: statusLabel, invOnline: onlineN,
              pv, load, gridNet, batNet, soc, pvToday, expToday, impToday, consumedToday, updated };
          }));
          allSiteRows.push(...siteMetrics);
        } catch (e) {
          allSiteRows.push({ name: acct.midnite_username, ownerEmail: acct.ownerEmail, status: "error", error: e.message });
        }
      }
      return res.json({ ok: true, sites: allSiteRows });
    }

    // ── Data actions: resolve the account (own OR shared-to-me), authenticate to Midnite ──
    const resolved = await resolveAccount(user.id, req.body?.accountId);
    const acct = resolved.acct;
    // Shared (view-only) access: restrict to the allowed read actions.
    if (!resolved.owned && !SHARED_ALLOWED.has(action))
      return res.status(403).json({ error: "This site is shared with you for viewing only." });
    let midPw;
    try { midPw = decryptCred(acct.enc_password); }
    catch (e) { const er = new Error("Stored Midnite credentials couldn't be read — please relink your account in Settings."); er.code = 409; throw er; }
    const auth = await loginCached(acct.midnite_username, midPw);
    // Shared access: reject serials/sites outside what's actually shared with this viewer.
    if (!resolved.owned) await assertSharedScope(auth, acct.id, resolved.sharedSites, action, req.body || {});

    switch (action) {
      case "diagnostics": {
        // Admin-only, read-only raw capture for one site (works on sites shared with the admin).
        if (role !== "admin") return res.status(403).json({ error: "forbidden" });
        const { serials, autoIds = [], memberAutoId, siteName, memberId, dates: reqDates, appView } = req.body || {};
        if (!Array.isArray(serials) || !serials.length) return res.status(400).json({ error: "serials required" });
        if (serials.length > 12) return res.status(400).json({ error: "at most 12 inverters per capture" });
        const ymd = (d) => d.toISOString().slice(0, 10);
        const now = new Date();
        const dates = (Array.isArray(reqDates) && reqDates.length ? reqDates : [ymd(now), ymd(new Date(now.getTime() - 86400000))])
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 3);
        const month = dates[0].slice(0, 7), year = dates[0].slice(0, 4);
        const inverters = [];
        // Three inverters at a time keeps the vendor API from being flooded on 6-inverter sites.
        for (let i = 0; i < serials.length; i += 3) {
          const batch = serials.slice(i, i + 3).map((sn, j) => collectInverterDiagnostics(auth, {
            sn, autoId: autoIds[i + j], memberAutoId, memberId: memberId || siteName || auth.username, dates, month, year,
          }));
          inverters.push(...(await Promise.all(batch)));
        }
        const payload = {
          kind: "midnite-sentinel-diagnostics", version: 1,
          capturedAt: now.toISOString(), capturedBy: user.email,
          site: siteName || null, shared: !resolved.owned, accountType: auth.accountType || null,
          dates, month, year, inverters,
          appView: appView ? diagRedact(appView) : null,
        };
        let id = null, saved = false, saveError = null;
        try {
          const { data, error } = await supabaseAdmin().from("diagnostics")
            .insert({ created_by: user.id, site_name: siteName || null, account_id: acct.id, payload })
            .select("id").single();
          if (error) throw error;
          id = data.id; saved = true;
        } catch (e) { saveError = schemaMissing(e) ? "diagnostics table missing (run supabase/schema.sql)" : String(e.message || e); }
        await logAccess({ type: "diagnostics", user: user.email, account: acct.midnite_username, site: (siteName || "").slice(0, 80) });
        return res.json({ ok: true, id, saved, saveError, payload });
      }
      case "logview": {
        await logAccess({ type: "view", user: user.email, account: acct.midnite_username, site: (req.body?.site || "").slice(0, 80) });
        return res.json({ ok: true });
      }
      case "adminlog": {
        if (role !== "admin") return res.status(403).json({ error: "forbidden" });
        return res.json({ log: await readAccessLog(), persistent: !!kvEnv().url });
      }
      case "sites": {
        const { accountType, sites } = await loadSitesCached(auth, acct.id);
        // Shared (view-only) accounts only see the sites actually shared with them.
        const out = resolved.sharedSites ? sites.filter(s => resolved.sharedSites.includes(s.MemberID)) : sites;
        return res.json({ accountType, sites: out });
      }
      case "status": {
        const {serials, autoIds, memberAutoId:endUserMemberId}=req.body||{};
        if(!serials?.length) return res.status(400).json({error:"serials required"});
        const results = await Promise.all(serials.map(async (sn,idx)=>{
          const autoId = autoIds?.[idx];
          const memberId = endUserMemberId || auth.memberAutoId;
          // Try Eagle getInverterStatus (MPPT, smart ports, self-sufficiency)
          if(autoId && memberId) {
            try {
              const richBody={AutoId:String(autoId), memberAutoID:String(memberId)};
              richBody.sign=makeSign(richBody);
              const rich=await midnitePost("/Eagle/v1/Inverterapi/getInverterStatus",richBody,auth.token);
              console.log(`[getInverterStatus ${sn}] ok=${rich?.status} hasMppts=${!!rich?.data?.photovoltaic?.mppts}`);
              if(rich?.data?.photovoltaic?.mppts) {
                const data=normalizeRich(rich);
                return {sn,ok:!!data,data,source:"rich",error:data?null:"No data"};
              }
            } catch(e) { console.log(`[getInverterStatus ${sn}] err: ${e.message}`); }
          }
          // Fallback: InverterDetailInfoNewone — always use Senergytec token
          const senTok2 = auth.senToken || auth.token;
          const body={GoodsID:sn,MemberAutoID:auth.memberAutoId};
          body.sign=makeSign(body);
          try {
            const raw=await midnitePost("/Senergytec/web/v2/Inverterapi/InverterDetailInfoNewone",body,senTok2);
            const data=normalizeDetail(raw,sn);
            return {sn,ok:!!data,data,error:data?null:"No data returned"};
          }
          catch(e){return {sn,ok:false,data:null,error:e.message};}
        }));
        return res.json({results});
      }
      case "flow": {
        // Real-time power-flow snapshot per inverter — the endpoint the consumer site uses for
        // its animated flow graphic. Returns PV / grid / battery / load instantaneous power.
        const { serials } = req.body || {};
        if(!serials?.length) return res.status(400).json({error:"serials required"});
        const results = await Promise.all(serials.map(async sn=>{
          const body = { GoodsID: sn }; body.sign = makeSign(body);
          try {
            const r = await midnitePost("/Eagle/v1/Inverterapi/getHybridFlowgraphRealTimeData", body, auth.token);
            return {
              sn, ok: true, online: r?.online ?? false,
              pv: parseFloat(r?.TotalDCpower || 0),
              grid: parseFloat(r?.gridCurrpac || 0),   // + import, − export
              load: parseFloat(r?.loadCurrpac || 0),
              eps: parseFloat(r?.epsCurrpac || 0),
              gen: parseFloat(r?.genCurrpac || 0),
              battery: parseFloat(r?.Pbat || 0),         // + charge, − discharge
              soc: parseFloat(r?.SOC || 0),
              time: r?.SystemTime || "",
            };
          } catch(e){ return { sn, ok:false, error:e.message }; }
        }));
        return res.json({ results });
      }
      case "flowrt": {
        // Freshness test for getHybridFlowgraphRealTimeData (the vendor's "real-time" flow endpoint).
        // Returns the FULL raw response so every timestamp/field can be inspected, plus extracted
        // power/SOC and a best-effort timestamp. Poll repeatedly to see if it beats the 5-min cache.
        const { serial } = req.body || {};
        if(!serial) return res.status(400).json({error:"serial required"});
        const body = { GoodsID: serial }; body.sign = makeSign(body);
        try {
          const r = await midnitePost("/Eagle/v1/Inverterapi/getHybridFlowgraphRealTimeData", body, auth.token);
          return res.json({
            ok: true, serial,
            time: r?.SystemTime || r?.DataTime || r?.lastUpdateTime || r?.Time || "",
            pv: parseFloat(r?.TotalDCpower || 0),
            grid: parseFloat(r?.gridCurrpac || 0),
            load: parseFloat(r?.loadCurrpac || 0),
            eps: parseFloat(r?.epsCurrpac || 0),
            gen: parseFloat(r?.genCurrpac || 0),
            battery: parseFloat(r?.Pbat || 0),
            soc: parseFloat(r?.SOC || 0),
            raw: r,
          });
        } catch(e){ return res.json({ ok:false, serial, error:e.message }); }
      }
      case "day": {
        const { sn, date } = req.body || {};
        if (!sn || !date) return res.status(400).json({ error: "sn and date required" });
        const body = { GoodsID: sn, date };
        body.sign = makeSign(body);
        return res.json(await midnitePost("/Senergytec/web/v2/Inverterapi/dayProductionAndConsumptionAreaTime", body, auth.token));
      }
      case "dayexcel": {
        // Per-MPPT intraday data, parsed from the installer site's day-chart CSV export.
        // GET /Eagle/v1//Excel/hybridStatusExcelMidNite?MemberID&inDate&GoodsID&sign (sign-authorized).
        const { sn, date, memberId } = req.body || {};
        if (!sn || !date) return res.status(400).json({ error: "sn and date required" });
        const MemberID = memberId || auth.username;
        const sign = makeSign({ MemberID, inDate: date, GoodsID: sn });
        const enc = encodeURIComponent;
        const url = `${BASE}/Eagle/v1//Excel/hybridStatusExcelMidNite?MemberID=${enc(MemberID)}&inDate=${enc(date)}&GoodsID=${enc(sn)}&sign=${enc(sign)}`;
        const resp = await fetch(url, { headers: {
          "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
          "Referer": "https://service.midnitepower.com/",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
          "Cookie": "timezone=America%2FNew_York",
        }});
        const text = await resp.text();
        if (!resp.ok) return res.status(502).json({ error: `excel ${resp.status}`, sample: text.slice(0,200) });
        // Parse the quoted CSV. Header row begins with "Time". Most cells are "V/A/W" (parse first
        // field for volts, middle for amps, last for watts); scalar columns (Temperature, SOC, …) are
        // a single number. Returns the legacy mppt/gridV/gridHz fields (used by the Day chart) PLUS a
        // flat per-row metric map and a catalog of the metrics that actually carry data — the source
        // for the Explorer per-parameter time-series charts (every column at 5-min resolution).
        const seg   = (cell) => String(cell||"").split("/");
        const fnum  = (s) => parseFloat(String(s).replace(/[^0-9.\-]/g,"")) || 0;
        const vOf   = (cell) => fnum(seg(cell)[0]);
        const wOf   = (cell) => { const p = seg(cell); return fnum(p[p.length-1]); };
        const aOf   = (cell) => { const p = seg(cell); return p.length>=3 ? fnum(p[1]) : fnum(p[p.length-1]); };
        const numOf = (cell) => fnum(cell);
        // Catalog of chartable parameters. The AC ports are "V/A/W" cells, so each is broken out into
        // three metrics (volts / amps / watts). The whole catalog is returned regardless of whether a
        // column reads zero (gen, smart loads, unused MPPT/legs stay selectable) — the Explorer tab
        // groups them and the user picks what to chart.
        const PORTS = [
          ["mppt1","MPPT1"],["mppt2","MPPT2"],["mppt3","MPPT3"],
          ["gridL1","Grid L1"],["gridL2","Grid L2"],
          ["loadL1","Load L1"],["loadL2","Load L2"],
          ["acOut1","AC Out L1"],["acOut2","AC Out L2"],
          ["smartB1","Smart Load B L1"],["smartB2","Smart Load B L2"],
          ["smartC1","Smart Load C L1"],["smartC2","Smart Load C L2"],
          ["genL1","Gen L1"],["genL2","Gen L2"],
          ["bat","Battery"],
        ];
        const METRIC_DEFS = [
          {key:"pvW", label:"PV Power", unit:"W", group:"Power"},
          ...PORTS.map(([k,l])=>({key:k+"W", label:l, unit:"W", group:"Power"})),
          ...PORTS.map(([k,l])=>({key:k+"V", label:l, unit:"V", group:"Voltage"})),
          ...PORTS.map(([k,l])=>({key:k+"A", label:l, unit:"A", group:"Current"})),
          {key:"gridHz", label:"Grid Frequency", unit:"Hz", group:"Frequency"},
          {key:"loadHz", label:"Load Frequency", unit:"Hz", group:"Frequency"},
          {key:"genHz",  label:"Gen Frequency",  unit:"Hz", group:"Frequency"},
          {key:"soc",      label:"Battery SOC",      unit:"%",  group:"Battery"},
          {key:"soh",      label:"Battery SOH",      unit:"%",  group:"Battery"},
          {key:"capacity", label:"Battery Capacity", unit:"Ah", group:"Battery"},
          {key:"temp",    label:"Inverter Temp", unit:"°C", group:"Temperature"},
          {key:"batTemp", label:"Battery Temp",  unit:"°C", group:"Temperature"},
          // Cumulative day counters (ramp from 0 over the day)
          {key:"eToday",           label:"PV Energy",          unit:"kWh", group:"Energy (today)"},
          {key:"consumptionToday", label:"Consumption",        unit:"kWh", group:"Energy (today)"},
          {key:"feedInToday",      label:"Feed-In",            unit:"kWh", group:"Energy (today)"},
          {key:"purchasedToday",   label:"Purchased",          unit:"kWh", group:"Energy (today)"},
          {key:"chargeToday",      label:"Battery Charged",    unit:"kWh", group:"Energy (today)"},
          {key:"dischargeToday",   label:"Battery Discharged", unit:"kWh", group:"Energy (today)"},
          {key:"outputToday",      label:"Output",             unit:"kWh", group:"Energy (today)"},
          {key:"smartLoadToday",   label:"Smart Load",         unit:"kWh", group:"Energy (today)"},
          // Lifetime counters
          {key:"eTotal",          label:"PV Energy",          unit:"kWh", group:"Energy (lifetime)"},
          {key:"totalConsumption",label:"Consumption",        unit:"kWh", group:"Energy (lifetime)"},
          {key:"totalFeedIn",     label:"Feed-In",            unit:"kWh", group:"Energy (lifetime)"},
          {key:"totalPurchased",  label:"Purchased",          unit:"kWh", group:"Energy (lifetime)"},
          {key:"totalCharge",     label:"Battery Charged",    unit:"kWh", group:"Energy (lifetime)"},
          {key:"totalDischarge",  label:"Battery Discharged", unit:"kWh", group:"Energy (lifetime)"},
          {key:"outputTotal",     label:"Output",             unit:"kWh", group:"Energy (lifetime)"},
          {key:"smartLoadTotal",  label:"Smart Load",         unit:"kWh", group:"Energy (lifetime)"},
          {key:"hTotal",          label:"Run Hours",          unit:"h",   group:"Energy (lifetime)"},
        ];
        const rows = []; let started = false; let header = []; let col = {};
        const ix = (name, fb) => { const i = col[name]; return i != null ? i : fb; }; // header index, or fallback
        for (const line of text.split(/\r?\n/)) {
          const f = [...line.matchAll(/"([^"]*)"/g)].map(m=>m[1]);
          if (!f.length) continue;
          if (f[0] === "Time") {
            header = f; started = true; col = {};
            f.forEach((h,i)=>{ if (col[h] === undefined) col[h] = i; });
            continue;
          }
          if (!started || !/^\d{4}-\d{2}-\d{2}[ T]/.test(f[0])) continue;
          // Each AC port is a "V/A/W" cell → break it into k+V / k+A / k+W. Battery V/A/W are scalar
          // columns parsed separately. The "PV" column is in kW (e.g. "8.31KW"), so PV power is taken
          // from the per-MPPT watt sum (true watts), scaling the PV column only as a fallback.
          const cells = {
            mppt1: f[ix("MPPT1",1)], mppt2: f[ix("MPPT2",2)], mppt3: f[ix("MPPT3",3)],
            gridL1: f[ix("Grid1",9)], gridL2: f[ix("Grid2",15)],
            loadL1: f[ix("Normal Load1",10)], loadL2: f[ix("Normal Load2",16)],
            acOut1: f[ix("AC OUT(100A)1",12)], acOut2: f[ix("AC OUT(100A)2",18)],
            smartB1: f[ix("Smart LoadB(50A)1",13)], smartB2: f[ix("Smart LoadB(50A)2",19)],
            smartC1: f[ix("Smart LoadC(30A)1",14)], smartC2: f[ix("Smart LoadC(30A)2",20)],
            genL1: f[ix("Gen Port1",11)], genL2: f[ix("Gen Port2",17)],
          };
          const flat = {};
          for (const [k, c] of Object.entries(cells)) { flat[k+"V"] = vOf(c); flat[k+"A"] = aOf(c); flat[k+"W"] = wOf(c); }
          rows.push({
            time: f[0].split(/[ T]/)[1],
            // legacy fields consumed by the Day chart (MPPT split + power-quality voltage plot)
            mppt: [flat.mppt1W, flat.mppt2W, flat.mppt3W],
            gridV: [flat.gridL1V, flat.gridL2V], // [L1-N, L2-N]
            gridHz: numOf(f[ix("GridFac",21)]),
            // flat metric map (Explorer charts) — every parameter at this 5-min interval
            pvW: (flat.mppt1W + flat.mppt2W + flat.mppt3W) || Math.round(numOf(f[ix("PV",4)])*1000),
            ...flat,
            batV: numOf(f[ix("Battery Voltage",36)]), batA: numOf(f[ix("Battery Current",35)]), batW: numOf(f[ix("Battery Power",37)]),
            loadHz: numOf(f[ix("LoadFac",22)]), genHz: numOf(f[ix("GenFac",23)]),
            soc: numOf(f[ix("SOC",32)]), soh: numOf(f[ix("SOH",33)]), capacity: numOf(f[ix("Capacity",30)]),
            temp: numOf(f[ix("Temperature",5)]), batTemp: numOf(f[ix("BatteryTemp",34)]),
            // cumulative day counters (kWh)
            eToday: numOf(f[ix("E-Today",6)]), consumptionToday: numOf(f[ix("Consumption Today",26)]),
            feedInToday: numOf(f[ix("Feed-In Energy Today",24)]), purchasedToday: numOf(f[ix("Purchased Energy Today",25)]),
            chargeToday: numOf(f[ix("Daily charge energy",38)]), dischargeToday: numOf(f[ix("Daily discharge energy",39)]),
            outputToday: numOf(f[ix("Outputs Energy Today",44)]), smartLoadToday: numOf(f[ix("smartLoadDay",42)]),
            // lifetime counters (kWh / hours)
            eTotal: numOf(f[ix("E-Total",7)]), hTotal: numOf(f[ix("H-Total",8)]),
            totalConsumption: numOf(f[ix("Total Consumption",29)]), totalFeedIn: numOf(f[ix("Total Feed-In Energy",27)]),
            totalPurchased: numOf(f[ix("Total Purchased Energy",28)]),
            totalCharge: numOf(f[ix("Total charge energy",40)]), totalDischarge: numOf(f[ix("Total discharge energy",41)]),
            outputTotal: numOf(f[ix("Outputs Energy Total",45)]), smartLoadTotal: numOf(f[ix("smartLoadTotal",43)]),
          });
        }
        const activeMppts = [0,1,2].filter(i => rows.some(r => Math.abs(r.mppt[i]) > 1));
        // Return the full catalog so every parameter stays selectable (gen, smart loads, unused legs
        // included), but drop any metric whose column is entirely absent from this CSV variant.
        const present = (key) => rows.some(r => r[key] !== undefined && !Number.isNaN(r[key]));
        const metrics = METRIC_DEFS.filter(md => present(md.key));
        return res.json({ rows, activeMppts, metrics, count: rows.length, header });
      }
      case "month": {
        const { sn, date } = req.body || {};
        if (!sn || !date) return res.status(400).json({ error: "sn and date required" });
        const body = { GoodsID: sn, date };
        body.sign = makeSign(body);
        return res.json(await midnitePost("/Senergytec/web/v2/Inverterapi/monthProductionAndConsumptionArea", body, auth.token));
      }
      case "year": {
        const { sn, date } = req.body || {};
        if (!sn) return res.status(400).json({ error: "sn required" });
        const body = { GoodsID: sn, date: date || new Date().getFullYear().toString() };
        body.sign = makeSign(body);
        return res.json(await midnitePost("/Senergytec/web/v2/Inverterapi/yearProductionAndConsumptionArea", body, auth.token));
      }
      case "probemonth": {
        // TEMPORARY endpoint-discovery probe — tries candidate month/year endpoints +
        // param/token variants and reports what each returns, so we can find the source
        // that yields a day-8 production near the true ~51 kWh/inverter. Remove after fix.
        const { sn, date } = req.body || {};
        if (!sn) return res.status(400).json({ error: "sn required" });
        const ym = date || "2026-06";
        const yr = ym.split("-")[0];
        const eagle = auth.token;
        const sen = auth.senToken || auth.token;
        const SEN = "/Senergytec/web/v2/Inverterapi/";
        const EAG = "/Eagle/v1/Inverterapi/";
        const candidates = [
          ["monthArea (current)",        SEN+"monthProductionAndConsumptionArea",     {GoodsID:sn,date:ym},        eagle],
          ["monthAreaTime",              SEN+"monthProductionAndConsumptionAreaTime", {GoodsID:sn,date:ym},        eagle],
          ["monthArea senToken",         SEN+"monthProductionAndConsumptionArea",     {GoodsID:sn,date:ym},        sen],
          ["monthArea date=YYYY-MM-01",  SEN+"monthProductionAndConsumptionArea",     {GoodsID:sn,date:ym+"-01"}, eagle],
          ["monthArea +MemberAutoID",    SEN+"monthProductionAndConsumptionArea",     {GoodsID:sn,date:ym,MemberAutoID:auth.memberAutoId}, eagle],
          ["monthEnergy",                SEN+"monthEnergy",                            {GoodsID:sn,date:ym},        eagle],
          ["getMonthProduction",         SEN+"getMonthProduction",                     {GoodsID:sn,date:ym},        eagle],
          ["Eagle monthArea",            EAG+"monthProductionAndConsumptionArea",     {GoodsID:sn,date:ym},        eagle],
          ["Eagle monthAreaTime",        EAG+"monthProductionAndConsumptionAreaTime", {GoodsID:sn,date:ym},        eagle],
          ["yearArea (current)",         SEN+"yearProductionAndConsumptionArea",      {GoodsID:sn,date:yr},        eagle],
          ["yearAreaTime",               SEN+"yearProductionAndConsumptionAreaTime",  {GoodsID:sn,date:yr},        eagle],
        ];
        const out = [];
        for (const [label, path, body, tok] of candidates) {
          const b = { ...body }; b.sign = makeSign(b);
          try {
            const r = await midnitePost(path, b, tok);
            const data = Array.isArray(r?.Data) ? r.Data : (Array.isArray(r?.data) ? r.data : null);
            if (data) {
              const d8 = data.find(x => String(x.day) === "8");
              out.push({ label, ok: true, count: data.length, keys: data[0] ? Object.keys(data[0]) : [], day8: d8 || data[0] || null });
            } else {
              out.push({ label, ok: true, count: 0, note: "no Data[] array", body: JSON.stringify(r).slice(0, 300) });
            }
          } catch (e) { out.push({ label, ok: false, err: e.message.slice(0, 160) }); }
        }
        return res.json({ probe: out });
      }
      case "vendorsrc": {
        // TEMPORARY — fetch the vendor's own web dashboard and its JS bundles, then extract
        // every API path / method name they reference. Reveals which month/year endpoint the
        // manufacturer's site actually calls. Remove after the correct source is found.
        const ROOT = (req.body && req.body.url) || "https://view.midnitepower.com/";
        const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148.0 Safari/537.36" };
        const grab = async (u) => { const r = await fetch(u, { headers: UA }); return { status: r.status, text: await r.text() }; };
        const out = { root: ROOT };
        try {
          const origin = new URL(ROOT).origin;
          const abs = (s, baseDir) => {
            if (s.startsWith("http")) return s;
            s = s.replace(/^\.\//, "");
            if (s.startsWith("/")) return origin + s;
            return (baseDir || origin + "/") + s;
          };
          const home = await grab(ROOT);
          out.rootStatus = home.status; out.rootLen = home.text.length;
          out.rootHtml = home.text.slice(0, 1500);
          const srcs = [...home.text.matchAll(/(?:src|href)=["']([^"']+\.js[^"']*)["']/gi)].map(m => m[1]);

          // Resolve relative asset refs against the app's real base dir. umi/webpack builds are often
          // served under /dist/ even though the index uses "./" paths (e.g. favicon at /dist/img/...),
          // so "./umi.x.js" must resolve to /dist/umi.x.js, not a 404 at the origin root.
          const rootDir = new URL(ROOT).pathname.replace(/[^/]*$/, "") || "/";
          const rootBase = origin + ((/\/dist\//.test(home.text) && !rootDir.includes("/dist/")) ? "/dist/" : rootDir);

          // BFS-crawl same-origin .js chunks (follow the webpack/umi chunk graph)
          const seen = new Set();
          const queue = [...new Set(srcs)].map(s => abs(s, rootBase)).filter(u => u.startsWith(origin));
          const results = [];
          let totalBytes = 0;
          while (queue.length && seen.size < 50 && totalBytes < 30_000_000) {
            const batch = queue.splice(0, 8).filter(u => !seen.has(u));
            batch.forEach(u => seen.add(u));
            const rs = await Promise.all(batch.map(async (u) => {
              try { const r = await grab(u); return { u, text: r.text }; }
              catch (e) { return { u, err: e.message }; }
            }));
            for (const r of rs) {
              if (!r.text) { results.push({ u: r.u, err: r.err }); continue; }
              results.push({ u: r.u, len: r.text.length, js: r.text });
              totalBytes += r.text.length;
              const baseDir = r.u.slice(0, r.u.lastIndexOf("/") + 1);
              // discover more .js filenames referenced inside this file
              for (const m of r.text.matchAll(/["'`]([A-Za-z0-9_\-./]{2,80}?\.(?:async\.)?js)["'`]/g)) {
                const u = abs(m[1], baseDir);
                if (u.startsWith(origin) && !seen.has(u) && !queue.includes(u)) queue.push(u);
              }
            }
          }
          out.fetched = results.map(r => ({ u: r.u, len: r.len, err: r.err }));
          // dump tiny runtime/manifest files raw so we can see the chunk-URL pattern
          out.smallFiles = results.filter(r => r.js && r.js.length < 4000).map(r => ({ u: r.u, raw: r.js }));
          const big = results.map(r => r.js || "").join("\n");

          // 1) full API paths (broad: any /Word/(web/)?vN/Word/Word)
          const pathSet = new Set();
          for (const m of big.matchAll(/\/[A-Za-z]+\/(?:web\/)?v[0-9]+\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+/g)) pathSet.add(m[0]);

          // 2) quoted string literals that look like API method names / chart keys
          const KW = /(Production|Consumption|Area|Energy|Chart|Statistic|Histor|Kpi|Report|Overview|Generation|PowerCurve|Electric|Income|Revenue)/;
          const litSet = new Set();
          for (const m of big.matchAll(/["'`]([A-Za-z][A-Za-z0-9_]{4,60})["'`]/g)) {
            if (KW.test(m[1])) litSet.add(m[1]);
          }
          // 3) period-prefixed identifiers (monthXxx / yearXxx / dayXxx)
          const periodSet = new Set();
          for (const m of big.matchAll(/["'`]((?:month|year|day|week)[A-Z][A-Za-z0-9_]{2,50})["'`]/g)) periodSet.add(m[1]);

          // 4) base-URL / host clues
          const baseSet = new Set();
          for (const m of big.matchAll(/["'`]([^"'`]*(?:CodeIgniter|index\.php|appsrv|midnite[a-z]*\.com|\/API\/)[^"'`]*)["'`]/gi)) baseSet.add(m[1].slice(0, 120));

          // 5) context around the first few "AndConsumption" / "Area(" occurrences
          const ctx = [];
          for (const key of ["AndConsumption", "ProductionAnd", "ConsumptionArea", "AreaTime", "dayLoadConsumption", "EnergyFlow", "getChart", "Statistic"]) {
            let i = big.indexOf(key);
            if (i >= 0) ctx.push(`[${key}] …${big.slice(Math.max(0, i - 70), i + 90).replace(/\s+/g, " ")}…`);
          }

          out.apiPaths = [...pathSet].sort();
          out.methodLiterals = [...litSet].sort();
          out.periodIdentifiers = [...periodSet].sort();
          out.baseClues = [...baseSet].sort().slice(0, 40);
          out.context = ctx;

          // ── Real-time transport hunt: does the live view use a PUSH stream (WebSocket / SSE /
          // socket.io / signalr / mqtt), or just poll an endpoint — and at what interval? ─────────
          const streamSet = new Set();
          const STREAM_RE = [
            /new\s+WebSocket\s*\([^)]{0,80}/gi,
            /\bwss?:\/\/[^"'`\s]{4,120}/gi,
            /new\s+EventSource\s*\([^)]{0,80}/gi,
            /text\/event-stream/gi,
            /socket\.io|io\(\s*["'`][^"'`]{0,60}/gi,
            /signalr|@microsoft\/signalr|HubConnection/gi,
            /mqtt:\/\/|mqttws|\bpaho\b|MqttClient/gi,
            /\.(?:subscribe|on)\(\s*["'`](?:message|data|flow|realtime|realTime)["'`]/gi,
          ];
          for (const re of STREAM_RE) for (const m of big.matchAll(re)) streamSet.add(m[0].replace(/\s+/g, " ").slice(0, 120));
          out.streaming = [...streamSet].slice(0, 60);
          // Context around real-time / flowgraph / polling keywords (how the flow graphic is fed + cadence)
          const rtCtx = [];
          for (const key of ["getHybridFlowgraphRealTimeData", "RealTimeData", "RealtimeData", "flowgraph", "Flowgraph", "EventSource", "WebSocket", "setInterval", "setTimeout"]) {
            let i = 0, n = 0;
            while ((i = big.indexOf(key, i)) >= 0 && n < 3) {
              rtCtx.push(`[${key}] …${big.slice(Math.max(0, i - 60), i + 100).replace(/\s+/g, " ")}…`);
              i += key.length; n++;
            }
          }
          out.realtimeContext = rtCtx;
        } catch (e) { out.error = e.message; }
        return res.json(out);
      }
      case "rtsweep": {
        // READ-ONLY discovery: probe candidate "real-time" endpoint names for the given serial, to find
        // anything that beats getHybridFlowgraphRealTimeData (the ~5s flowrt path). Reports which return
        // power-ish data. Run after vendorsrc shows what the vendor's own live view actually calls.
        const { serial } = req.body || {};
        if (!serial) return res.status(400).json({ error: "serial required" });
        const EAG = "/Eagle/v1/Inverterapi/";
        const SEN = "/Senergytec/web/v2/Inverterapi/";
        const names = [
          "getHybridFlowgraphRealTimeData",  // known ~5s baseline (for comparison)
          "getRealTimeData", "getRealtimeData", "getLiveData", "getCurrentData", "getCurrentPower",
          "getInverterRealTimeData", "getInverterRealtimeData", "getInverterRealTime", "realTimeData",
          "getFlowgraphData", "getFlowgraphRealTimeData", "getHybridFlowgraphData", "getPowerFlowRealTime",
          "getRealTimePower", "getLivePower", "getNowData", "getInstantData", "getRealtimePower",
          "getInverterLiveData", "getRealTimeFlow", "getRealTimeStatus", "getInverterRealTimeStatus",
        ];
        const out = [];
        for (const ns of [EAG, SEN]) {
          for (const m of names) {
            const body = { GoodsID: serial }; body.sign = makeSign(body);
            try {
              const r = await midnitePost(ns + m, body, auth.token);
              const txt = JSON.stringify(r);
              const interesting = /Currpac|TotalDCpower|Pbat|SystemTime|SOC|power/i.test(txt) && !/no params|"status":\s*false|not found/i.test(txt);
              out.push({ ep: ns.split("/")[1] + ":" + m, ok: true, interesting, keys: (r && typeof r === "object" ? Object.keys(r) : []).slice(0, 20), sample: txt.slice(0, 220) });
            } catch (e) { out.push({ ep: ns.split("/")[1] + ":" + m, ok: false, err: e.message.slice(0, 80) }); }
          }
        }
        out.sort((a, b) => (b.interesting ? 1 : 0) - (a.interesting ? 1 : 0)); // surface hits first
        return res.json({ serial, probe: out });
      }
      case "viewtest": {
        // TEMPORARY — prove the consumer "view" host returns correct month data by logging
        // into BOTH hosts as the same end-user and pulling month for the SAME inverter.
        const sn = (req.body && req.body.sn) || "2426-90190114PH"; // Wise Naples INV-1
        const date = (req.body && req.body.date) || "2026-06";
        const u = process.env.MIDNITE_USERNAME || "Wise Naples";
        const p = process.env.MIDNITE_PASSWORD || "921551";
        const VIEW = "https://view.midnitepower.com/dist/server/api/CodeIgniter/index.php";
        const SVC = BASE;
        const out = { sn, date, account: u };
        const doHost = async (label, base, origin, referer) => {
          const lb = { MemberID: u, Password: p, type: "1" }; lb.sign = makeSign(lb);
          const lr = await hostPost(base + "/Senergytec/web/v2/Inverterapi/UserLogin", { ...lb, remember: false }, null, origin, referer);
          const tok = lr.token;
          out[label + "Login"] = { status: lr.status, tokenPresent: !!tok, memberAutoId: lr.MemberAutoID };
          if (!tok) return;
          const mb = { GoodsID: sn, date }; mb.sign = makeSign(mb);
          const mr = await hostPost(base + "/Senergytec/web/v2/Inverterapi/monthProductionAndConsumptionArea", mb, tok, origin, referer);
          out[label + "Month"] = (mr.Data || []).slice(0, 9).map(d => ({ day: d.day, Production: d.Production, Consumption: d.Consumption, toGrid: d.powerToGrid, fromGrid: d.powerFromGrid, ConsumedDirectly: d.ConsumedDirectly }));
        };
        try { await doHost("service", SVC, "https://service.midnitepower.com", "https://service.midnitepower.com/"); }
        catch (e) { out.serviceErr = e.message; }
        try { await doHost("view", VIEW, "https://view.midnitepower.com", "https://view.midnitepower.com/dist/"); }
        catch (e) { out.viewErr = e.message; }
        return res.json(out);
      }
      case "installertest": {
        // TEMPORARY — using the CURRENT login (installer Eagle token for a managed site),
        // try to make month return correct/balanced data by passing the end-user MemberAutoID.
        // "balance" = ConsumedDirectly + powerToBattery + powerToGrid; correct when ≈ Production.
        const { sn, memberAutoId, date } = req.body || {};
        if (!sn) return res.status(400).json({ error: "sn required" });
        const d = date || "2026-06";
        const out = { sn, memberAutoId, accountType: auth.accountType, tokenMemberAutoId: auth.memberAutoId };
        const variants = [
          ["A: eagleTok, no MemberAutoID", auth.token, { GoodsID: sn, date: d }],
          ["B: eagleTok + MemberAutoID", auth.token, { GoodsID: sn, date: d, MemberAutoID: memberAutoId }],
          ["C: eagleTok + MemberAutoID lower", auth.token, { GoodsID: sn, date: d, MemberAutoId: memberAutoId }],
          ["D: senTok + MemberAutoID", auth.senToken || auth.token, { GoodsID: sn, date: d, MemberAutoID: memberAutoId }],
        ];
        for (const [label, tok, body] of variants) {
          const b = { ...body }; b.sign = makeSign(b);
          try {
            const r = await midnitePost("/Senergytec/web/v2/Inverterapi/monthProductionAndConsumptionArea", b, tok);
            const x = (r.Data || []).find(o => String(o.day) === "8");
            out[label] = x
              ? { Prod: x.Production, Cons: x.Consumption, CD: x.ConsumedDirectly, toBat: x.powerToBattery, toGrid: x.powerToGrid, balance: (x.ConsumedDirectly || 0) + (x.powerToBattery || 0) + (x.powerToGrid || 0) }
              : "no day-8";
          } catch (e) { out[label] = "ERR " + e.message.slice(0, 90); }
        }
        return res.json(out);
      }
      case "sitemode": {
        // Read-only: is this site off-grid (2100 Work Mode = 3), and where does the generator connect
        // (213F = 1 grid terminals; 2122 = 1 gen port set to Generator)? Off-grid = every "grid" reading is the
        // generator. The AutoId is resolved from the serial on the server (never trusted from the client).
        const { sn } = req.body || {};
        if (!sn) return res.status(400).json({ error: "sn required" });
        const { sites } = await loadSitesCached(auth, acct.id);
        let aid = null;
        for (const s of sites) for (const g of (s.GoodsID || [])) if (g && typeof g === "object" && g.GoodsID === sn && g.AutoID) aid = String(g.AutoID);
        if (!aid) return res.json({ sn, known: false });
        const rb = { AutoId: aid, ModbusArr: JSON.stringify(["2100", "213F", "2122"]), Force: 1 }; rb.sign = makeSign(rb);
        let r;
        try { r = await midnitePost("/Eagle/v1/Inverterapi/readDeviceShadow_RA_New_AutoID", rb, auth.token); }
        catch (e) { return res.json({ sn, known: false, err: e.message }); }
        const d = r?.data?.data || {};
        const num = (v) => (v == null || v === "" ? null : Number(v));
        const mode = num(d["2100"]), loc = num(d["213F"]), port = num(d["2122"]);
        return res.json({ sn, known: mode != null, offGrid: mode == null ? null : mode === 3, workMode: mode,
          genOnGridTerminals: loc == null ? null : loc === 1, genPort: port });
      }
      case "readsettings": {
        // Full inverter settings read: trigger readDeviceShadow_RA_New_AutoID over the Modbus
        // register set (Power Control + Grid tabs), then poll getDeviceShadowStatus_RA for values.
        const { autoId, sn, memberAutoId, codes } = req.body || {};
        if (!autoId) return res.status(400).json({ error: "autoId required" });
        const REG = (codes && codes.length) ? codes : [...new Set([
          "1A18","5101","5000","5001","5019","5029","5002","5003","5004","5005","5006","5007","5008","5009","500A","500B","500C","500D","500E","500F","5010","5011","501A","5021","507F","5017","511D","2125","501F","5020","5025","5026","506C","506D","5033","5030","5031","5121","5059","5034","5035","5036","5037","5038","5039","503A","503B","503C","503D","503E","503F","5040","5041","5042","5043","505A","505B","505C","505D","505E","505F","5060","5061","5027","5028","5012","5013","507A","507B","5078","5079",
          "30B0","30B1","30B2","30B3","30B4","30B5","30B9","30BA","308E","3089","2100","2141","215B","214C","1A48","1A5A","2124","2110","2101","2102","2103","2104","2105","2106","2107","2108","2109","210A","210B","210C","210D","210E","210F","2168","2169","216C","216D","2170","2171","2174","2175","2178","2179","217C","217D","216A","216B","216E","216F","2172","2173","2176","2177","217A","217B","217E","217F","2122","2520","2540","256E","256F","2570","2571","2568","2569","256A","256B","2138","2139","213A","213B","213C","212A","2129","2134","2135","2127","2126","2136","2137","2151","2156","2152","2153","2154","2155","212C","212D","2130","2131","213F","219B",
        ])];
        const aid = String(autoId);
        // readDeviceShadow_RA_New_AutoID with Force:1 returns the register values synchronously,
        // in r.data.data ({code: value}), with reachability flags in r.data.status.
        const rb = { AutoId: aid, ModbusArr: JSON.stringify(REG), Force: 1 }; rb.sign = makeSign(rb);
        let r;
        try { r = await midnitePost("/Eagle/v1/Inverterapi/readDeviceShadow_RA_New_AutoID", rb, auth.token); }
        catch (e) { return res.json({ autoId: aid, err: e.message }); }
        const data = r?.data?.data || {};
        return res.json({ autoId: aid, ok: r?.status ?? null, requested: REG.length, count: Object.keys(data).length, data, statusFlags: r?.data?.status || {} });
      }
      case "genwrite": {
        // ADMIN-ONLY generator register WRITE (Phase 0 of generator control). The ONLY write path
        // in the app. Mirrors the installer portal's Remote-Setting save (umi bundle, module 26404):
        //   setDeviceShadow_WA_New_AutoID {AutoId, ModbusArr: JSON {code: rawString}} -> {RequestId}
        //   getDeviceShadowResult {RequestId: JSON [id]} -> data[id].status===true when applied
        // Raw values: voltages x10, times HH*256+MM. Allow-listed codes + ranges only, and the
        // target must be the serial the caller names as the site's generator master.
        if (role !== "admin") return res.status(403).json({ error: "forbidden" });
        const { autoId, serial, masterSerial, writes = {}, dry = false } = req.body || {};
        if (!autoId || !serial) return res.status(400).json({ error: "autoId and serial required" });
        if (!masterSerial || serial !== masterSerial) return res.status(400).json({ error: `Refused: ${serial} is not the named generator master (${masterSerial || "none given"}).` });
        const bad = [];
        const ModbusArr = {};
        for (const [code, v] of Object.entries(writes)) {
          const rule = GEN_WRITABLE[code];
          const n = Number(v);
          if (!rule) { bad.push(`${code}: not an allowed generator register`); continue; }
          if (!Number.isInteger(n) || !rule.ok(n)) { bad.push(`${code}: ${v} out of range (${rule.range})`); continue; }
          ModbusArr[code] = String(n);
        }
        if (!dry && (bad.length || !Object.keys(ModbusArr).length)) return res.status(400).json({ error: bad.length ? bad.join("; ") : "no writes given" });
        // Resolve the AutoId from the serial on the server. A client AutoId alone once pointed at the
        // wrong inverter (OffTheHook master 2452-40920023PH is 51400, not INV-1's 51398).
        let realAid = null, out_siteKey = null;
        try {
          const { sites } = await loadSitesCached(auth, acct.id);
          for (const st of sites) for (const g of (st.GoodsID || [])) if (g.GoodsID === serial) { realAid = g.AutoID ? String(g.AutoID) : null; out_siteKey = siteKeyOf(st.GoodsID); }
        } catch (e) { return res.json({ err: "could not load the inverter list: " + e.message }); }
        if (!realAid) return res.status(400).json({ error: `Refused: ${serial} not found on this account.` });
        if (String(autoId) !== realAid) return res.status(400).json({ error: `Refused: AutoId ${autoId} does not belong to ${serial} (it is ${realAid}).` });
        const aid = realAid;
        // Dry run: read every writable generator register plus Gen Port (2122) and Capacity Mode (2124).
        const codes = dry ? [...Object.keys(GEN_WRITABLE), "2122", "2124", "219B"] : Object.keys(ModbusArr);
        const readNow = async () => {
          const rb = { AutoId: aid, ModbusArr: JSON.stringify(codes), Force: 1 }; rb.sign = makeSign(rb);
          const r = await midnitePost("/Eagle/v1/Inverterapi/readDeviceShadow_RA_New_AutoID", rb, auth.token);
          return r?.data?.data || {};
        };
        const out = { autoId: aid, serial, requested: ModbusArr, dry: !!dry };
        try { out.before = await readNow(); } catch (e) { return res.json({ ...out, err: "read-before failed: " + e.message }); }
        if (dry) return res.json(out);
        const wb = { AutoId: aid, ModbusArr: JSON.stringify(ModbusArr) }; wb.sign = makeSign(wb);
        try { out.write = await midnitePost("/Eagle/v1/Inverterapi/setDeviceShadow_WA_New_AutoID", wb, auth.token); }
        catch (e) { return res.json({ ...out, err: "write failed: " + e.message }); }
        const reqId = out.write?.RequestId;
        out.result = null;
        if (reqId) {
          for (let i = 0; i < 10 && !out.result; i++) {
            await new Promise(r => setTimeout(r, 2000));
            const pb = { RequestId: JSON.stringify([reqId]) }; pb.sign = makeSign(pb);
            try { const p = await midnitePost("/Eagle/v1/Inverterapi/getDeviceShadowResult", pb, auth.token); if (p?.data?.[reqId]?.status === true) out.result = p.data[reqId]; else out.lastPoll = p; }
            catch (e) { out.lastPoll = { error: e.message }; }
          }
        }
        try { out.after = await readNow(); } catch (e) { out.after = { error: e.message }; }
        out.verified = codes.every(c => String(out.after?.[c]) === ModbusArr[c]);
        console.log("[genwrite]", JSON.stringify({ user: user.email, serial, ModbusArr, verified: out.verified }));
        // Site activity log: a direct register write is a state change like any other (who, what, before/after).
        if (out_siteKey) {
          try {
            const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || null;
            const { data: prof } = await supabaseAdmin().from("profiles").select("display_name").eq("id", user.id).maybeSingle();
            await supabaseAdmin().from("gen_events").insert({
              site_key: out_siteKey, actor_id: user.id, actor_email: user.email || null, actor_name: prof?.display_name || user.email || null,
              actor_role: "admin", action: "admin_register_write", source: "user",
              before: out.before || null,
              after: { serial, requested: ModbusArr, inverter_after: out.after || null, client: { ip, device: String(req.headers["user-agent"] || "").slice(0, 200) || null } },
              success: !!out.verified, error: out.verified ? null : (out.err || "not confirmed by the inverter"),
            });
          } catch (e) { console.error("[genwrite] event log failed", e.message); }
        }
        return res.json(out);
      }
      case "shadowsweep": {
        // READ-ONLY discovery probe: sweep a hex range of device-shadow attribute codes via
        // readDeviceShadow_RA_New_AutoID with Force:1 (an on-demand live read of the inverter through
        // its dongle — same mechanism the Remote-Setting dialog uses to "Read"). Returns every code
        // that resolved to a value. Used to find which attribute IDs carry real-time measurements
        // (power / voltage / current / frequency / SOC) for a live data stream. Never writes.
        const { autoId, from, to, chunk } = req.body || {};
        if (!autoId) return res.status(400).json({ error: "autoId required" });
        const lo = parseInt(String(from||"2000"),16), hi = parseInt(String(to||"20FF"),16);
        if (!(Number.isFinite(lo) && Number.isFinite(hi) && hi>=lo)) return res.status(400).json({ error: "bad range (hex from/to)" });
        if (hi-lo+1 > 2048) return res.status(400).json({ error: "range too large (max 2048 codes per call)" });
        const size = Math.min(Math.max(parseInt(chunk||256,10)||256, 16), 512);
        const aid = String(autoId);
        const hex = (n)=> n.toString(16).toUpperCase().padStart(4,"0");
        const all = {}; const reach = {}; let requested = 0;
        for (let start=lo; start<=hi; start+=size) {
          const codes = [];
          for (let c=start; c<=Math.min(start+size-1,hi); c++) codes.push(hex(c));
          requested += codes.length;
          const rb = { AutoId: aid, ModbusArr: JSON.stringify(codes), Force: 1 }; rb.sign = makeSign(rb);
          try {
            const r = await midnitePost("/Eagle/v1/Inverterapi/readDeviceShadow_RA_New_AutoID", rb, auth.token);
            Object.assign(all, r?.data?.data || {});
            Object.assign(reach, r?.data?.status || {});
          } catch (e) { /* keep sweeping the remaining chunks */ }
        }
        const data = {};
        for (const [k,v] of Object.entries(all)) { if (v !== null && v !== "" && v !== undefined) data[k] = v; }
        return res.json({ autoId: aid, from: hex(lo), to: hex(hi), requested, found: Object.keys(data).length, data, reach });
      }
      case "shadow": {
        // Read the inverter's cached device-shadow (settings) — hex attribute codes → values.
        // Populate the full set first by opening the inverter's Settings page in the installer app,
        // then read it here. Returns the complete data object so it can be diffed across inverters.
        const { sn, autoId, memberAutoId } = req.body || {};
        const mid = String(memberAutoId || auth.memberAutoId || "");
        const aid = String(autoId || "");
        const body = { AutoId: aid, GoodsID: sn, memberAutoID: mid }; body.sign = makeSign(body);
        try {
          const r = await midnitePost("/Senergytec/v2/Inverterapi/getDeviceShadowStatus_RA", body, auth.token);
          const data = r?.data || {};
          return res.json({ ok: true, sn, busy: r?.busy ?? null, count: Object.keys(data).length, data });
        } catch (e) { return res.json({ ok: false, sn, err: e.message }); }
      }
      case "iotshadow": {
        // Aliyun IoT device-shadow command channel (salvaged from a parallel experiment).
        // setShadowCommand writes a Command into the unit's Aliyun IoT shadow; receiveShadowCommand
        // reads back whatever the device replied. Hypothesis: poking the shadow forces a fresh
        // telemetry sample / faster reporting — a possible alternate path to real-time data.
        // NOTE: poke=true performs a WRITE (Command); default command "0" — effect unverified.
        const { serial, command = "0", poke = true, receive = true } = req.body || {};
        if (!serial) return res.status(400).json({ error: "serial required" });
        const out = { serial, command };
        if (poke) {
          const setBody = { GoodsID: serial, Command: String(command) }; setBody.sign = makeSign(setBody);
          try { out.set = await midnitePost("/Aliyuniotapi/iot/setShadowCommand", setBody, auth.token); }
          catch (e) { out.set = { error: e.message }; }
        }
        if (receive) {
          const recvBody = { GoodsID: serial }; recvBody.sign = makeSign(recvBody);
          try { out.receive = await midnitePost("/Aliyuniotapi/iot/receiveShadowCommand", recvBody, auth.token); }
          catch (e) { out.receive = { error: e.message }; }
        }
        return res.json(out);
      }
      case "codelookup": {
        // Search the installer app's JS bundle for device-shadow attribute codes to recover their
        // human-readable labels and value meanings (so we can name the differing settings).
        const codes = (req.body && req.body.codes) || ["1A18","1A44","1A45","1A46","1A4E"];
        const ROOT = "https://service.midnitepower.com/";
        const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148.0 Safari/537.36" };
        const grab = async (u) => (await fetch(u, { headers: UA })).text();
        const home = await grab(ROOT);
        const srcs = [...home.matchAll(/(?:src|href)=["']([^"']+\.js[^"']*)["']/gi)].map(m=>m[1]);
        const abs = (s)=> s.startsWith("http")?s:ROOT.replace(/\/$/,"")+(s.startsWith("/")?s:"/"+s);
        let js = "";
        for (const s of srcs.slice(0,6)) { try { js += "\n" + await grab(abs(s)); } catch(e){} }
        const out = {};
        for (const code of codes) {
          const hits = [];
          const re = new RegExp(code.replace(/[^A-Za-z0-9]/g,""), "gi");
          let m, n=0;
          while ((m = re.exec(js)) && n < 6) { hits.push(js.slice(Math.max(0,m.index-140), m.index+160).replace(/\s+/g," ")); n++; }
          out[code] = hits;
        }
        return res.json({ bundleLen: js.length, found: out });
      }
      case "probemppt": {
        // TEMPORARY — hunt for a per-MPPT/PV-string intraday history endpoint for the day chart.
        const { sn, date } = req.body || {};
        if (!sn) return res.status(400).json({ error: "sn required" });
        const d = date || new Date().toISOString().split("T")[0];
        const SEN = "/Senergytec/web/v2/Inverterapi/";
        const cand = [
          "getInverterHistoryData","getInverterHistory","getHistoryData","historyData",
          "dayHistoryData","getDayHistory","getDayDetailData","getDayDetail","dayDetailData",
          "dayDetailAreaTime","getInverterDayDetail","inverterDayHistory","historyDayData",
          "exportDayData","downloadDayData","dayDataExport","exportInverterData","getDayData",
          "getInverterRunData","InverterRunData","getRunData","dayRunDataAreaTime","getDayRunData",
        ];
        const out = [];
        for (const m of cand) {
          const body = { GoodsID: sn, date: d }; body.sign = makeSign(body);
          try {
            const r = await midnitePost(SEN + m, body, auth.token);
            const data = Array.isArray(r?.Data) ? r.Data : (Array.isArray(r?.data) ? r.data : null);
            if (data) out.push({ m, ok: true, count: data.length, keys: data[0] ? Object.keys(data[0]) : [], sample: data[Math.floor(data.length/2)] || data[0] });
            else out.push({ m, ok: true, count: 0, note: JSON.stringify(r).slice(0, 160) });
          } catch (e) { out.push({ m, ok: false, err: e.message.slice(0, 80) }); }
        }
        // Also try the Eagle namespace for a couple of the likeliest export names
        for (const [ns,m] of [["/Eagle/v1/Inverterapi/","getInverterHistoryData"],["/Eagle/v1/Inverterapi/","exportDayData"]]) {
          const body = { GoodsID: sn, date: d }; body.sign = makeSign(body);
          try { const r = await midnitePost(ns + m, body, auth.token); const data=Array.isArray(r?.Data)?r.Data:(Array.isArray(r?.data)?r.data:null);
            out.push({ m:"Eagle:"+m, ok:true, count:data?data.length:0, keys:data&&data[0]?Object.keys(data[0]):[], note:data?"":JSON.stringify(r).slice(0,120) });
          } catch(e){ out.push({ m:"Eagle:"+m, ok:false, err:e.message.slice(0,80) }); }
        }
        return res.json({ probe: out });
      }
      case "logsearch": {
        const {serials:ls,startDate,endDate}=req.body||{};
        if(!ls?.length) return res.status(400).json({error:"serials required"});
        const now=new Date();
        const eDate=endDate||now.toISOString().split('T')[0];
        const sDate=startDate||new Date(Date.now()-30*24*60*60*1000).toISOString().split('T')[0];
        const results=await Promise.all(ls.map(async sn=>{
          const body={GoodsID:sn,MemberID:auth.username,selectType:2,SDate:sDate,EDate:eDate};
          body.sign=makeSign(body);
          try {
            const data=await midnitePost("/Senergytec/web/v2/Inverterapi/logsearch",body,auth.token);
            return {sn,ok:true,...data};
          } catch(e){return {sn,ok:false,error:e.message};}
        }));
        // Merge all inverter fault events, newest first
        const events=results.filter(r=>r.ok).flatMap(r=>(r.infoerror||[]).map(e=>({...e,sn:r.sn})));
        events.sort((a,b)=>new Date(b.Time)-new Date(a.Time));
        const totalErrors=results.reduce((s,r)=>s+(r.total_error_num||0),0);
        return res.json({events,totalErrors});
      }
      case "debug": {
        // Diagnostic endpoint — call from browser console to expose auth, site IDs, InverterList fields,
        // and a live getInverterStatus attempt. Remove this case before production.
        const {serials:ds}=req.body||{};
        const out = {
          auth: { accountType: auth.accountType, memberAutoId: auth.memberAutoId, username: auth.username },
        };

        out.senToken_present = !!auth.senToken;

        // --- installer path: show raw terminaluserinfo + probe Eagle endpoints for MemberAutoID ---
        if (auth.accountType === "installer") {
          try {
            const now=new Date();
            const tb={MemberID:auth.username,Page:1,EndUserName:"",OperationName:"",GoodsID:"",
              inDate:now.toISOString().split("T")[0],inTime:now.toTimeString().split(" ")[0],status:0};
            tb.sign=makeSign(tb);
            const sites=await midnitePost("/Eagle/v1/Operation/terminaluserinfo",tb,auth.token);
            const first=Array.isArray(sites)?sites[0]:null;
            out.terminaluserinfo_first_site_keys = first ? Object.keys(first) : [];
            out.terminaluserinfo_first_site = first;

            // Probe Eagle endpoints that might give us end-user MemberAutoID or rich status
            const endUserMemberID = first?.MemberID; // e.g. "Wise Naples"
            const firstSerial = first?.GoodsID?.[0]?.GoodsID || ds?.[0];
            out.installer_probe = { endUserMemberID, firstSerial };

            // Probe 1: getUserInfo or similar
            for (const ep of [
              "/Eagle/v1/Operation/getUserInfo",
              "/Eagle/v1/Operation/getEndUserInfo",
              "/Eagle/v1/Operation/getMemberInfo",
            ]) {
              try {
                const pb={MemberID:endUserMemberID}; pb.sign=makeSign(pb);
                const r=await midnitePost(ep,pb,auth.token);
                out.installer_probe[ep]={ok:true,keys:Object.keys(r||{}),sample:r};
                break;
              } catch(e){ out.installer_probe[ep]={ok:false,err:e.message}; }
            }

            // Probe 2: Eagle InverterList variants
            for (const ep of [
              "/Eagle/v1/Inverterapi/InverterList",
              "/Eagle/v1/Inverterapi/getInverterList",
            ]) {
              try {
                const pb={MemberID:endUserMemberID,GoodsID:firstSerial||""}; pb.sign=makeSign(pb);
                const r=await midnitePost(ep,pb,auth.token);
                out.installer_probe[ep]={ok:true,keys:Object.keys(r||{}),sample:r};
              } catch(e){ out.installer_probe[ep]={ok:false,err:e.message}; }
            }

            // Probe 3: getInverterStatus with MemberID instead of memberAutoID
            if(firstSerial) {
              try {
                const pb={GoodsID:firstSerial,MemberID:endUserMemberID}; pb.sign=makeSign(pb);
                const r=await midnitePost("/Eagle/v1/Inverterapi/getInverterStatus",pb,auth.token);
                out.installer_probe["getInverterStatus_with_MemberID"]={ok:true,hasMppts:!!r?.data?.photovoltaic?.mppts,status:r?.status};
              } catch(e){ out.installer_probe["getInverterStatus_with_MemberID"]={ok:false,err:e.message}; }
            }
          } catch(e){ out.terminaluserinfo_err=e.message; }
        }

        // --- InverterList: show raw first inverter object to find AutoID field ---
        if (auth.memberAutoId) {
          try {
            const glb={MemberAutoID:auth.memberAutoId,inputValue:""};
            glb.sign=makeSign(glb);
            const groups=await midnitePost("/Senergytec/web/v2/Inverterapi/GroupList",glb,auth.token);
            out.groups=(groups?.AllGroupList||[]).map(g=>({AutoID:g.AutoID,name:g.GroupName}));
            const firstGroup=(groups?.AllGroupList||[])[0];
            if(firstGroup) {
              const ilb={MemberAutoID:auth.memberAutoId,GroupAutoID:firstGroup.AutoID};
              ilb.sign=makeSign(ilb);
              const inv=await midnitePost("/Senergytec/web/v2/Inverterapi/InverterList",ilb,auth.token);
              const first=(inv?.AllInverterList||[])[0];
              out.inverterlist_first_keys = first ? Object.keys(first) : [];
              out.inverterlist_first = first;
            }
          } catch(e){ out.inverterlist_err=e.message; }
        }

        // --- Try getInverterStatus with first provided serial ---
        const testSn = ds?.[0];
        if (testSn) {
          // Try with GoodsID as AutoId fallback
          const autoIdGuesses = [
            out.inverterlist_first?.AutoID, out.inverterlist_first?.InverterAutoID,
            out.inverterlist_first?.auto_id, out.inverterlist_first?.id,
          ].filter(Boolean);
          out.autoId_candidates = autoIdGuesses;
          for (const aid of autoIdGuesses) {
            try {
              const rb2={AutoId:String(aid),memberAutoID:String(auth.memberAutoId)};
              rb2.sign=makeSign(rb2);
              const r=await midnitePost("/Eagle/v1/Inverterapi/getInverterStatus",rb2,auth.token);
              out.getInverterStatus_result={autoIdUsed:aid,status:r?.status,hasMppts:!!r?.data?.photovoltaic?.mppts,dataKeys:r?.data?Object.keys(r.data):[]};
              break;
            } catch(e){ out.getInverterStatus_err=e.message; }
          }
        }

        return res.json(out);
      }
      case "rawstatus": {
        // Debug endpoint — returns the full unprocessed InverterDetailInfoNewone response
        // Use this to discover MPPT/fault/mode field names
        const {serials:rs}=req.body||{};
        const sn=rs?.[0]; if(!sn) return res.status(400).json({error:"serials required"});
        const rb={GoodsID:sn,MemberAutoID:auth.memberAutoId}; rb.sign=makeSign(rb);
        const raw=await midnitePost("/Senergytec/web/v2/Inverterapi/InverterDetailInfoNewone",rb,auth.token);
        console.log("[rawstatus fields]", Object.keys(raw).join(", "));
        return res.json(raw);
      }
      default:
        return res.status(400).json({ error: `Unknown action: ${action}` });
    }
  } catch (err) {
    console.error("[midnite proxy]", err.message);
    return res.status(err.code || 500).json({ error: err.message });
  }
}
