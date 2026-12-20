import { encryptCred } from "@/lib/noah/crypto";
import { login, BASES, normalizePlants, normalizeInverters, normalizeFlow, normalizeEnergy, normalizeBattery, normalizeRealtimeBlock, balanceLoad, SolArkError } from "@/lib/noah/solark";
import { supabaseAdmin, getNoahUser, listAccounts, getAccount, withClient, dropSession } from "@/lib/noah/server";
import { captureDiagnostics, captureLiveCheck } from "@/lib/noah/diag";
import { fetchEvents, buildEvents } from "@/lib/noah/events";
import { siteDay } from "@/lib/noah/sitetime";
import { resolveSite } from "@/lib/noah/siteclock";
import { runSweep } from "@/lib/noah/sweep";
import { buildCatalog } from "@/lib/noah/invday";
import { loadCatalogRows, inverterEnergyFromDay, inverterParams, runParamScan, daysBetween, ymdAdd } from "@/lib/noah/invserver";
import { loadHubState, loadHubRecon, loadHubSeries, loadHubDay, loadHubSocs, listHubSites, setHubLink, ownsPlant, loadBankBalance, loadBankHourly } from "@/lib/noah/hub";
import { localParts } from "@/lib/noah/hubmath";
import { NOTIFY_ACTIONS, handleNotify } from "@/lib/noah/notify/actions";
import { isShareId, enforceShareScope, claimShares, sharedAccounts, getShareContext, plantSerials, validEmail, normEmail, MAX_SHARES, VIEWER_ACTIONS } from "@/lib/noah/share";
import { sendEmail, buildShareMessage } from "@/lib/noah/notify/deliver";
import { STRINGS_ACTIONS, handleStrings } from "@/lib/noah/strings";
import { buildFaults, countFromList, normalizeFaultList, buildCompare, buildInverterData, sumEnergy, sumFlow, selectInverters, flattenSections, listFrom } from "@/lib/noah/extra";

export const config = { maxDuration: 60 };

const ymd = (d = new Date()) => d.toISOString().slice(0, 10);

// One coherent live capture: the hub state, hub rows and every Sol-Ark request are started together. Day date = the plant's local date when the hub knows its zone.
async function liveCaptureWith(c, sb, plantId) {
  const hubP = loadHubState(sb, plantId), reconP = loadHubRecon(sb, plantId);
  const dateP = hubP.then((h) => { try { return h && h.timezone ? localParts(Date.now(), h.timezone).date : ymd(); } catch { return ymd(); } });
  return captureLiveCheck(c, plantId, hubP, { hubRecon: reconP, dateYmd: dateP });
}
const liveCapture = (acct, sb, plantId) => withClient(acct, (c) => liveCaptureWith(c, sb, plantId));
// Keep a raw answer small enough for the diagnostics row (never holds tokens: it is the API body only).
const clipJson = (o, max = 12000) => { if (o == null) return null; const t = JSON.stringify(o); return t.length <= max ? o : { truncated: t.slice(0, max - 1000) }; };
const settle = async (fn) => { try { return await fn(); } catch { return null; } };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const action = String(req.query.action || "");
  const body = req.body || {};
  try {
    const { user, role, profile } = await getNoahUser(req);
    const sb = supabaseAdmin();
    // A share viewer's active account id is "share:<id>": requests run on the OWNER's linked account, scoped to the one shared plant.
    const shareMode = isShareId(body.accountId);
    const isAdmin = role === "admin" && !shareMode;

    if (action === "accounts") {
      await claimShares(sb, user);
      return res.json({ role, email: user.email, profile, accounts: await listAccounts(user.id), sharedAccounts: await sharedAccounts(sb, user.id) });
    }
    // share_list -> {outgoing:[share rows], incoming:[sharedAccounts], ownPlants:[{id,name}]}
    if (action === "share_list") {
      const { data } = await sb.from("noah_shares").select("id,plant_id,plant_name,shared_with_email,status,created_at").eq("owner_user_id", user.id).neq("status", "revoked").order("created_at", { ascending: false });
      let ownPlants = [];
      if (!shareMode) { try { const a = await getAccount(user.id, body.accountId); ownPlants = (await withClient(a, async (c) => normalizePlants(await c.plants()))).map((p) => ({ id: String(p.id), name: p.name })); } catch { /* no account or Sol-Ark down */ } }
      return res.json({ outgoing: data || [], incoming: await sharedAccounts(sb, user.id), ownPlants });
    }
    // share_create {plantId, email} -> {share, already?, emailed, emailNote?}
    if (action === "share_create") {
      if (shareMode) return res.status(403).json({ error: "This is view-only access." });
      const plantId = String(body.plantId || ""), email = normEmail(body.email);
      if (!plantId) return res.status(400).json({ error: "plantId required" });
      if (!validEmail(email)) return res.status(400).json({ error: "Enter a valid email address." });
      if (email === normEmail(user.email)) return res.status(400).json({ error: "That is your own email address." });
      const a = await getAccount(user.id, body.accountId);
      const plant = (await withClient(a, async (c) => normalizePlants(await c.plants()))).find((p) => String(p.id) === plantId);
      if (!plant) return res.status(403).json({ error: "Not your plant" });
      const { data: mine } = await sb.from("noah_shares").select("id,plant_id,shared_with_email,status").eq("owner_user_id", user.id).neq("status", "revoked");
      const dup = (mine || []).find((r) => String(r.plant_id) === plantId && normEmail(r.shared_with_email) === email);
      if (dup) return res.json({ share: dup, already: true, emailed: false });
      if ((mine || []).length >= MAX_SHARES) return res.status(400).json({ error: `You can have up to ${MAX_SHARES} active shares.` });
      const { data: rec } = await sb.from("noah_profiles").select("user_id").ilike("email", email.replace(/[%_]/g, (c) => `\\${c}`)).limit(1);
      const rid = rec && rec[0] ? rec[0].user_id : null;
      const { data: share, error } = await sb.from("noah_shares").insert({ owner_user_id: user.id, owner_account_id: a.id, plant_id: plantId, plant_name: plant.name || null, shared_with_email: email, shared_with_user_id: rid, status: rid ? "active" : "pending" }).select("id,plant_id,plant_name,shared_with_email,status,created_at").single();
      if (error) return res.status(500).json({ error: error.message });
      const msg = buildShareMessage({ ownerName: (profile && profile.display_name) || user.email, plantName: plant.name, invited: !rid });
      const sent = await sendEmail({ to: email, ...msg });
      return res.json({ share, emailed: Boolean(sent.ok), emailNote: sent.ok ? null : sent.skipped ? "Email is not set up on the server, so no invitation was sent. They can still sign in with that address." : "The invitation email could not be sent." });
    }
    if (action === "share_revoke") {
      if (shareMode) return res.status(403).json({ error: "This is view-only access." });
      await sb.from("noah_shares").update({ status: "revoked" }).eq("id", String(body.id || "")).eq("owner_user_id", user.id);
      return res.json({ ok: true });
    }
    if (action === "linkaccount") {
      const { username, password, label } = body;
      if (!username || !password) return res.status(400).json({ error: "Username and password are required" });
      const existing = await listAccounts(user.id);
      if (!isAdmin && existing.length >= 1) return res.status(403).json({ error: "Your plan allows one linked Sol-Ark account. Unlink it first." });
      try { await login(username, password); } catch (e) { return res.status(401).json({ error: "Sol-Ark rejected those credentials" }); }
      const { data, error } = await sb.from("noah_accounts").insert({ user_id: user.id, label: label || username, sa_username: username, enc_password: encryptCred(password) }).select("id,label,sa_username").single();
      if (error) return res.status(error.code === "23505" ? 409 : 500).json({ error: error.code === "23505" ? "That Sol-Ark account is already linked to another login" : error.message });
      return res.json({ account: data });
    }
    if (action === "unlinkaccount") {
      await sb.from("noah_accounts").delete().eq("id", body.accountId).eq("user_id", user.id);
      try { await sb.from("noah_shares").update({ status: "revoked" }).eq("owner_account_id", body.accountId).eq("owner_user_id", user.id); } catch { /* shares stay */ }
      dropSession(body.accountId);
      return res.json({ ok: true });
    }
    if (action === "updateprofile") {
      await sb.from("noah_profiles").update({ display_name: String(body.display_name || "").slice(0, 80) }).eq("user_id", user.id);
      return res.json({ ok: true });
    }

    // Comm Hub linking (admin only, no Sol-Ark account needed). hublinks {plantId?} -> {sites:[{id,name,timezone,lastReadingAt,ageSec}], link:hubstate|null}
    if (action === "hublinks") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const sites = await listHubSites(sb);
      return res.json({ sites, link: body.plantId ? await loadHubState(sb, String(body.plantId)) : null });
    }
    // hublink_set {plantId, hubSiteId|null} -> {linked, hubSiteId, hubName}; null removes the link.
    if (action === "hublink_set") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      if (!body.plantId) return res.status(400).json({ error: "plantId required" });
      return res.json(await setHubLink(sb, { plantId: body.plantId, hubSiteId: body.hubSiteId || null, userId: user.id }));
    }

    if (NOTIFY_ACTIONS.has(action)) return res.json(await handleNotify(action, { user, body: shareMode ? { ...body, accountId: null } : body })); // notifications: lib/noah/notify/actions.js

    // Viewer: the owner's account, and only the allowed actions on the one shared plant (serial checks for any sn/sns).
    let acct, share = null;
    if (shareMode) {
      if (!VIEWER_ACTIONS.has(action)) return res.status(403).json({ error: "This is view-only access. That action is not available." });
      ({ acct, share } = await getShareContext(sb, user, body.accountId));
      await enforceShareScope(action, body, share, () => plantSerials(acct, share.plantId));
    } else acct = await getAccount(user.id, body.accountId);

    // Strings: names and daily energy per PV string (lib/noah/strings.js). Own accounts must list the plant.
    if (STRINGS_ACTIONS.has(action)) {
      if (!shareMode && !(await ownsPlant(acct, String(body.plantId || ""), (a) => withClient(a, async (c) => normalizePlants(await c.plants()))))) return res.status(403).json({ error: "Not your plant" });
      return res.json(await handleStrings(action, { sb, acct, user, isAdmin, viewer: shareMode, body }));
    }

    // Comm Hub reads. Allowed only when the caller's own linked Sol-Ark account lists the plant.
    //   hubstate {plantId} -> {linked, siteName, soc, socMin, socMax, volts, amps, powerW(+charging), remainingAh, totalAh, kwhRemaining, cellMinV, cellMaxV, cellDeltaMv, tempC, warnings, recordedAt, ageSec, stale}
    //   hubseries {plantId, date | from,to} -> {linked, tz, from, to, series:[{t, soc, volts, amps, powerW, n}]} (5 minute buckets, site time, max 7 days)
    //   hubday {plantId, date} -> {linked, date, rows:[{t, hubSoc, hubChargeW(diagnostic), inverterBatteryW}], totals:{hubChargedKwh, hubDischargedKwh}}
    //   bankbalance {plantId, windowMin: 30|60|180|720 (default 180)} -> {linked, windowMin, bankNetW, bankSeW, inverterNetW, unaccountedW (all + charging), dAh, bankKwh, inverterKwh,
    //     unaccountedKwh, confidence:"ok"|"low: ..."|"none: ...", verdict:"balanced"|"charge"|"drain", hubCurrent:{meanW, meanBankBA, meanBankAA, packsFound, partialPct}}
    //     Bank power = slope of the hub remaining Ah x pack V (the hub CURRENT undercounts); inverters = Sol-Ark plant Day Battery series (5 min, site clock).
    //   bankbalance_hourly {plantId, date?} -> {linked, date, rows:[{hour, label, bankKwh, dAh, inverterKwh, unaccountedKwh, hubCurrentKwh, readings}], totals, note}
    if (action === "hubstate" || action === "hubseries" || action === "hubday" || action === "bankbalance" || action === "bankbalance_hourly") {
      const plantId = String(body.plantId || "");
      if (!plantId) return res.status(400).json({ error: "plantId required" });
      if (!(await ownsPlant(acct, plantId, (a) => withClient(a, async (c) => normalizePlants(await c.plants()))))) return res.status(403).json({ error: "Not your plant" });
      if (action === "hubstate") return res.json(await loadHubState(sb, plantId));
      if (action === "hubseries") return res.json(await loadHubSeries(sb, plantId, { date: body.date, from: body.from, to: body.to }));
      if (action === "bankbalance" || action === "bankbalance_hourly") {
        const fetchDay = (d) => withClient(acct, async (c) => normalizeEnergy(await c.energy(plantId, "day", d), "day").series);
        return res.json(action === "bankbalance" ? await loadBankBalance(sb, plantId, body.windowMin, fetchDay) : await loadBankHourly(sb, plantId, body.date, fetchDay));
      }
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? String(body.date) : ymd();
      const plan = await settle(() => withClient(acct, async (c) => normalizeEnergy(await c.energy(plantId, "day", date), "day")));
      return res.json(await loadHubDay(sb, plantId, date, plan && plan.series));
    }

    if (action === "plants") {
      const plants = await withClient(acct, async (c) => {
        const list = normalizePlants(await c.plants()).filter((p) => !share || String(p.id) === share.plantId);
        // Live flow per plant, in parallel; a failure leaves live=null rather than failing the fleet.
        return Promise.all(list.map(async (p) => {
          const [f, cnt] = await Promise.all([settle(() => c.flow(p.id)), settle(() => c.inverterCount(p.id))]);
          const flow = f ? normalizeFlow(f) : null;
          // inverterCount (VERIFIED): alarms = warning + fault; null when unavailable.
          return { ...p, live: flow ? { ...flow, load: balanceLoad(flow) } : null, alarms: cnt ? cnt.alarms : null,
            warning: cnt ? cnt.warning : null, fault: cnt ? cnt.fault : null, inverterCount: cnt ? { total: cnt.total, normal: cnt.normal, offline: cnt.offline } : null };
        }));
      });
      const socs = await loadHubSocs(sb, plants.map((p) => p.id)); // one batched query, {} when nothing is linked
      return res.json({ plants: plants.map((p) => ({ ...p, hubSoc: socs[p.id] ?? null })) });
    }
    // plant {plantId, full?, sns?} -> {flow, inverters:[{...light fields, all?}], selection?, allInverters, fetchedAt}
    //   full:true adds `all` (flattened rows {section,key,label,value,unit} of battery/grid/input/load/output) per inverter.
    //   sns (strict subset) filters inverters and sets flow = sum of the selected inverters' realtime, selection:{sns,count}.
    if (action === "plant") {
      const id = String(body.plantId || "");
      if (!id) return res.status(400).json({ error: "plantId required" });
      const data = await withClient(acct, async (c) => {
        const allInvs = normalizeInverters(await c.plantInverters(id));
        const sel = selectInverters(allInvs, body.sns);
        const invs = sel || allInvs;
        const [f, ...per] = await Promise.all([
          sel ? Promise.resolve(null) : settle(() => c.flow(id)),
          ...invs.map(async (i) => {
            const [bat, grid, input, load, out] = await Promise.all([
              settle(() => c.inverterBattery(i.sn)), settle(() => c.inverterGrid(i.sn)),
              settle(() => c.inverterInput(i.sn)), settle(() => c.inverterLoad(i.sn)), settle(() => c.inverterOutput(i.sn)),
            ]);
            const o = { ...i, battery: bat ? normalizeBattery(bat) : null, grid: grid ? normalizeRealtimeBlock(grid) : null,
              pvInput: input ? normalizeRealtimeBlock(input) : null, load: load ? normalizeRealtimeBlock(load) : null, output: out ? normalizeRealtimeBlock(out) : null };
            if (body.full) o.all = flattenSections({ battery: bat, grid, input, load, output: out });
            return o;
          }),
        ]);
        let flow;
        if (sel) flow = sumFlow(per);
        else { const n = f ? normalizeFlow(f) : null; flow = n ? { ...n, load: balanceLoad(n) } : null; }
        const out = { flow, inverters: per, allInverters: allInvs.map((i) => ({ sn: i.sn, alias: i.alias })), fetchedAt: Date.now() };
        if (sel) out.selection = { sns: sel.map((i) => i.sn), count: sel.length, of: allInvs.length };
        return out;
      });
      // Comm Hub (null fields when unlinked): SOC, remaining Ah and cells only. Power always stays the Sol-Ark inverter-side number.
      data.hub = await loadHubState(sb, id);
      return res.json(data);
    }
    // faults {plantId, sn?, from?, to?, tzOffsetMin?} -> {site:{offsetMinutes,label,tz?,source:"iana"|"derived"|"fallback"}, now, active:[{id,sn,code:"F41",name,message,startedAt,time(local string),timeLocal,at(UTC ms),status,eventType,eventTypes,extra}],
    //   history:[...], source:{path, range, errors}, counts:{active,history,openEvents,warning,fault,total,normal,offline}}
    //   Source = GET /api/v1/plant/{id}/events (request and response VERIFIED, items in data.record), types 1,2,3 merged, newest first,
    //   default last 7 days. Events have no end time: active = inverterCount warning+fault > 0 AND the inverter's latest event is
    //   at most 60 min old (see buildEvents); everything else is history. counts.active = inverterCount warning+fault when Sol-Ark
    //   answers (can exceed active.length when no recent event matches), else the active events found.
    if (action === "faults") {
      const plantId = String(body.plantId || ""), sn = body.sn ? String(body.sn) : "";
      if (!plantId) return res.status(400).json({ error: "plantId required" });
      const out = await withClient(acct, async (c) => {
        const fb = Number.isFinite(Number(body.tzOffsetMin)) && body.tzOffsetMin !== null ? Number(body.tzOffsetMin) : null; // browser offset, east of UTC, used only when the site clock cannot be derived
        const site = await resolveSite(c, plantId, { fallbackMin: fb });
        const [ev, cnt] = await Promise.all([fetchEvents(c.get, plantId, { sn, from: body.from, to: body.to, site }), settle(() => c.inverterCount(plantId))]);
        const alarms = cnt && cnt.alarms != null ? cnt.alarms : null;
        const built = buildEvents(ev.items, { alarms, site });
        // from/to are site-local calendar days: drop anything the UTC-based request range let in outside them.
        const inDays = (f) => !f.at || ((!body.from || siteDay(f.at, site) >= body.from) && (!body.to || siteDay(f.at, site) <= body.to));
        const active = built.active, history = built.history.filter(inDays);
        const asked = ev.answered > 0;
        return { active, history, site, now: Date.now(),
          source: { scope: sn ? "inverter" : "plant", path: asked ? ev.path : null, range: ev.range, errors: ev.errors.slice(0, 6),
            active: { path: asked ? ev.path : null, errors: ev.errors.slice(0, 6) }, history: { path: asked ? ev.path : null, errors: [] } },
          counts: { active: alarms != null ? alarms : active.length, history: history.length, openEvents: active.length,
            warning: cnt ? cnt.warning : null, fault: cnt ? cnt.fault : null, total: cnt ? cnt.total : null, normal: cnt ? cnt.normal : null, offline: cnt ? cnt.offline : null } };
      });
      return res.json(out);
    }
    // compare {plantId} -> {inverters:[{sn,alias}], rows:[{key,label,group,values:{sn:value},differs}], unreadable:[sn], differing:n}
    if (action === "compare") {
      const id = String(body.plantId || "");
      if (!id) return res.status(400).json({ error: "plantId required" });
      const out = await withClient(acct, async (c) => {
        const invs = normalizeInverters(await c.plantInverters(id));
        const sets = await Promise.all(invs.map((i) => settle(() => c.inverterSettings(i.sn))));
        return buildCompare(invs, Object.fromEntries(invs.map((i, n) => [i.sn, sets[n]])));
      });
      return res.json(out);
    }
    // inverterdata {sn} -> {sn, rows:[{section,key,label,value,unit}], raw:{section:obj}, sections:{name:{path,ok,errors}},
    //   battery:{voltages,cellVoltages,moduleVoltages,cellMin,cellMax}, bms:{soc,soh,temp,tempMax,tempMin,cycles,chargeLimitA,dischargeLimitA,chargeVoltLimit,flags}}
    if (action === "inverterdata") {
      const sn = String(body.sn || "");
      if (!sn) return res.status(400).json({ error: "sn required" });
      const secs = await withClient(acct, (c) => c.inverterSections(sn));
      return res.json(buildInverterData(sn, secs));
    }
    // inverterenergy {sn | sns[], kind: day|month|year|total, date, plantId?} -> {sn, kind, unit, series:[{t,pv,pvDc,load,grid,battery,soc}],
    //   totals, labels, strings:[{label,unit,series:[{t,value}],total}], source:"inverterday", used:{pv,load,grid,battery,soc,strings}, params, sources}
    //   With sns: {results:[that shape per sn], sum:{kind,unit,series,totals,sns}}.
    //   day: GET /inverter/{sn}/day with the catalog-driven ids (see lib/noah/invday.js). month: the same endpoint over the month, summed to kWh per day.
    //   year/total: not derived (a year of 5-minute data is not cheap): empty series, the UI falls back to the plant series with a note.
    //   Series are empty when Sol-Ark answers nothing; sources.inverterday.errors says why.
    if (action === "inverterenergy") {
      const kind = ["day", "month", "year", "total"].includes(body.kind) ? body.kind : "day";
      const date = String(body.date || ymd());
      const sns = Array.isArray(body.sns) && body.sns.length ? body.sns.map(String) : body.sn ? [String(body.sn)] : [];
      if (!sns.length) return res.status(400).json({ error: "sn required" });
      const catalogRows = await loadCatalogRows(sb);
      const results = await withClient(acct, async (c) => {
        const models = body.plantId ? await settle(async () => Object.fromEntries(normalizeInverters(await c.plantInverters(String(body.plantId))).map((i) => [i.sn, i.model || ""]))) : null;
        return Promise.all(sns.map((sn) => inverterEnergyFromDay(c, sn, kind, date, catalogRows, (models && models[sn]) || "")));
      });
      if (!Array.isArray(body.sns)) return res.json(results[0]);
      return res.json({ results, sum: sumEnergy(results) });
    }
    // paramcatalog {model?} -> {params:[{id,label,name,unit,sample,category,group,model,also:[ids],hasData}], groups:[{category:<explorer group>,items}], count, total}
    //   One entry per label+unit (15K family id preferred, the others in `also`), categories recomputed from the real labels. (any signed-in user with an account)
    if (action === "paramcatalog") {
      return res.json(buildCatalog(await loadCatalogRows(sb), String(body.model || "")));
    }
    // inverterparams {sn, date, edate?, ids:[catalog ids]} -> {sn, from, to, mode:"range"|"perday", series:[{key,id,label,unit,points:[{t,v}]}], errors}
    //   t is "HH:mm" for one day, "YYYY-MM-DD HH:mm" for several (max 7 days, 60 ids, requested 20 at a time).
    if (action === "inverterparams") {
      const sn = String(body.sn || "");
      const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 60);
      if (!sn || !ids.length) return res.status(400).json({ error: "sn and ids required" });
      const from = String(body.date || ymd());
      let to = String(body.edate || from);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return res.status(400).json({ error: "Bad date range" });
      if (daysBetween(from, to).length > 7) to = ymdAdd(from, 6);
      const catalogRows = await loadCatalogRows(sb);
      const out = await withClient(acct, (c) => inverterParams(c, sn, { from, to, ids, catalogRows, model: String(body.model || "") }));
      return res.json(out);
    }
    // paramscan {plantId | sn, from, to, date?} (admin) -> {done, next, from, to, params:[{id,label,unit,category,sample}], errors:[{msg,count}], saved, saveError, requests, id}
    //   Finds which numeric parameter ids the inverter day endpoint answers (batches of 20, 4 at a time, 45 s) and upserts them into
    //   noah_param_catalog. Loop with from = next until done. Saved to noah_diagnostics as "paramscan" with the first raw answer and every distinct error.
    if (action === "paramscan") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const from = Math.max(1, Math.min(5000, parseInt(body.from, 10) || 1));
      const to = Math.max(from, Math.min(5000, parseInt(body.to, 10) || 1500));
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? String(body.date) : ymdAdd(ymd(), -1);
      const out = await withClient(acct, async (c) => {
        let sn = body.sn ? String(body.sn) : "", model = "";
        const invs = body.plantId ? await settle(async () => normalizeInverters(await c.plantInverters(String(body.plantId)))) : null;
        if (invs) { const hit = invs.find((i) => i.sn === sn) || (!sn ? invs[0] : null); if (hit) { sn = hit.sn; model = hit.model || ""; } }
        if (!sn) throw Object.assign(new Error("sn or plantId required"), { code: 400 });
        const r = await runParamScan(c, sb, { sn, model, from, to, date });
        return { ...r, sn, model, date };
      });
      const payload = { from, to, date, sn: out.sn, model: out.model, next: out.next, done: out.done, requests: out.requests, shape: out.shape, saved: out.saved, saveError: out.saveError,
        errors: out.errors.slice(0, 40), found: out.params, firstRaw: clipJson(out.firstRaw) };
      const { data } = await sb.from("noah_diagnostics").insert({ user_id: user.id, site_name: "paramscan", payload }).select("id").single();
      return res.json({ id: data?.id, done: out.done, next: out.next, from, to, sn: out.sn, model: out.model, date, params: out.params, errors: out.errors.slice(0, 10), saved: out.saved, saveError: out.saveError, requests: out.requests, shape: out.shape });
    }
    if (action === "flow") {
      const f = await withClient(acct, (c) => c.flow(String(body.plantId)));
      const flow = normalizeFlow(f);
      return res.json({ flow: { ...flow, load: balanceLoad(flow) }, fetchedAt: Date.now() });
    }
    if (action === "energy") {
      const kind = ["day", "month", "year", "total"].includes(body.kind) ? body.kind : "day";
      const date = String(body.date || ymd());
      const d = await withClient(acct, (c) => c.energy(String(body.plantId), kind, date));
      return res.json(normalizeEnergy(d, kind));
    }
    if (action === "settings") {
      const d = await withClient(acct, (c) => c.inverterSettings(String(body.sn)));
      return res.json({ sn: body.sn, settings: d });
    }
    // livecheck {plantId, save?:false} (admin) -> {id, key:{homeW, solarW, inverterBatteryW, hubBankW, residualW}, payload}
    //   Plant flow raw fields, each inverter's normalized blocks, the Comm Hub reading, the balance residual and the gate result in one response.
    //   payload.recon = the raw reconciliation (lib/noah/recon.js): every raw block un-normalized from ONE coherent fetch, Day-endpoint latest samples, hub rows, R1..R7.
    //   Saved as "livecheck" unless save:false (the Live tab panel polls with save:false and writes nothing).
    if (action === "livecheck") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const plantId = String(body.plantId || "");
      if (!plantId) return res.status(400).json({ error: "plantId required" });
      const payload = await liveCapture(acct, sb, plantId);
      let id = null;
      if (body.save !== false) {
        const { data } = await sb.from("noah_diagnostics").insert({ user_id: user.id, site_name: "livecheck", payload }).select("id").single();
        id = data?.id || null;
      }
      return res.json({ id, saved: id != null, key: payload.key, payload });
    }
    if (action === "diagnostics") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const pid = String(body.plantId);
      const payload = await withClient(acct, async (c) => ({ ...(await captureDiagnostics(c, pid, ymd())), live: await liveCaptureWith(c, sb, pid) }));
      const { data } = await sb.from("noah_diagnostics").insert({ user_id: user.id, site_name: body.siteName || null, payload }).select("id").single();
      return res.json({ id: data?.id, payload });
    }
    // sweep {plantId, sn?, group:"faults"|"inverter"|"inverterday"|"plant"} (admin) -> {firstHit:{path,query,base,preview(<=6000)}, badRequests:[{msg,preview,path,query,count}], group, hosts, probed, skipped, hitCount, results:[{path,query,base,httpStatus,code,msg,dataKeys,preview,hit}], id}
    //   Bounded (5 at a time, ~45 s) matrix of paths x query variants on both hosts. Saved to noah_diagnostics as "sweep:<group>".
    if (action === "sweep") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const group = ["inverter", "inverterday", "plant"].includes(body.group) ? body.group : "faults";
      const plantId = String(body.plantId || "");
      if (!plantId) return res.status(400).json({ error: "plantId required" });
      const result = await withClient(acct, async (c) => {
        let sn = body.sn ? String(body.sn) : "";
        if (!sn) { const invs = await settle(async () => normalizeInverters(await c.plantInverters(plantId))); sn = invs && invs[0] ? invs[0].sn : ""; }
        return runSweep(c, { plantId, sn, group }, { bases: BASES, budgetMs: 45000, concurrency: 5 });
      });
      const { data } = await sb.from("noah_diagnostics").insert({ user_id: user.id, site_name: `sweep:${group}`, payload: result }).select("id").single();
      return res.json({ id: data?.id, hitCount: result.hitCount, probed: result.probed, skipped: result.skipped, firstHit: result.firstHit, badRequests: result.badRequests, top: result.results.slice(0, 5), results: result.results });
    }
    if (action === "raw") {
      if (!isAdmin) return res.status(403).json({ error: "Admin only" });
      const p = String(body.path || "");
      if (!/^\/api\/v1\/[\w/.-]+$/.test(p)) return res.status(400).json({ error: "Bad path" });
      const d = await withClient(acct, (c) => c.get(p, body.query));
      return res.json({ data: d });
    }
    return res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : e instanceof SolArkError ? e.status : 500;
    return res.status(code).json({ error: e.message || "Server error" });
  }
}
