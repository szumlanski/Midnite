// Bounded endpoint sweep (admin only). Finds which paths and query params a MySolArk endpoint accepts.
// Phase 1 asks every path bare on every host; phase 2 expands query variants only for paths that EXIST
// (anything but 404 and "No Permissions"). Concurrency and wall-clock are capped. Never stores the bearer token.

const nowYmd = (ms) => new Date(ms).toISOString().slice(0, 10);

export function sweepPaths({ plantId, sn, group }) {
  const p = plantId, s = sn;
  if (group === "plant") return [`/api/v1/plant/${p}`, `/api/v1/plant/${p}/info`, `/api/v1/plant/${p}/detail`, `/api/v1/plant/${p}/base`]; // UNVERIFIED: look for a timezone field
  if (group === "inverterday") {
    // The four paths that answered HTTP 400 in the real sweep (they exist, a param is missing or wrong).
    if (!s) return [];
    return [`/api/v1/inverter/${s}/input/day`, `/api/v1/inverter/${s}/output/day`, `/api/v1/inverter/grid/${s}/day`, `/api/v1/inverter/load/${s}/day`];
  }
  if (group === "inverter") {
    if (!s) return [];
    const segs = ["input", "pv", "grid", "load", "output", "battery"];
    return segs.flatMap((g) => [`/api/v1/inverter/${s}/${g}/day`, `/api/v1/inverter/${g}/${s}/day`]);
  }
  // faults: the real web-app path FIRST
  const plant = ["events", "event", "alarms", "alarm", "warnings", "warning", "faults", "fault", "errors", "inverter/events", "inverter/alarms", "maintenance/events", "maintenance/alarms"].map((x) => `/api/v1/plant/${p}/${x}`);
  const root = ["events", "event", "alarm", "alarms", "warning", "warnings", "fault", "faults", "error", "errors", "maintenance/events", "maintenance/alarms", "maintenance/fault"].map((x) => `/api/v1/${x}`);
  const inv = s ? ["events", "event", "alarm", "alarms", "warning", "warnings", "fault", "faults", "error"].map((x) => `/api/v1/inverter/${s}/${x}`).concat([`/api/v1/inverter/event/${s}`, `/api/v1/inverter/alarm/${s}`, `/api/v1/inverter/warning/${s}`]) : [];
  return [...plant, ...root, ...inv];
}

// Query variants for an existing path. The verified events query is always first.
export function queryVariants({ plantId, sn, group }, now = Date.now()) {
  const from = nowYmd(now - 6 * 86400000), to = nowYmd(now);
  const hms = (d, end) => `${d} ${end ? "23:59:59" : "00:00:00"}`;
  const out = [];
  if (group === "plant") return [{ lan: "en" }, { lan: "en", id: plantId }, {}];
  if (group === "inverterday") {
    // UNVERIFIED hypothesis: the web app sends `column` (the series name) next to lan and date. The 400 replies teach the valid names.
    const cols = ["dc_pac", "pac", "power", "vpv1", "ipv1", "ppv1", "vac1", "iac1", "pf", "fac", "battery_power", "soc", "temp",
      "dc_pac,pac", "vpv1,ipv1,ppv1", "vac1,iac1,pac", "pac,fac,pf"];
    return [...cols.map((column) => ({ lan: "en", date: to, column })), { lan: "en", sn, date: to, column: "dc_pac" }, { lan: "en", sn, date: to, column: "pac" }];
  }
  if (group === "inverter") {
    const date = to;
    return [
      { lan: "en", sn, date }, { lan: "en", id: sn, date }, { lan: "en", sn, date, plantId }, { lan: "en", sn, date, type: 1 },
      { sn, date }, { date, id: sn }, { lan: "en", sn, date, plantId, type: 1 }, { lan: "en", sn, date: `${date} 00:00:00` },
      { lan: "en", sn, date, column: "pac" }, { lan: "en", sn, date, column: "dc_pac" }, // UNVERIFIED hypotheses (series name)
    ];
  }
  for (const type of [3, 1, 2]) for (const useSn of sn ? [false, true] : [false]) {
    out.push({ lan: "en", id: plantId, page: 1, limit: 50, sdate: from, edate: to, order: 2, type, sn: useSn ? sn : "", eventCode: "" });
  }
  out.push({ lan: "en", id: plantId, page: 1, limit: 50, sdate: from, edate: to, order: 2 });
  out.push({ lan: "en", page: 1, limit: 50, plantId, status: -1 });
  for (const status of [0, 1, -1]) out.push({ page: 1, limit: 50, status, plantId, lan: "en" });
  for (const [a, b] of [["startTime", "endTime"], ["beginTime", "endTime"], ["begin", "end"], ["sdate", "edate"]]) {
    out.push({ lan: "en", page: 1, limit: 50, [a]: from, [b]: to });
    out.push({ lan: "en", page: 1, limit: 50, [a]: hms(from), [b]: hms(to, true) });
  }
  out.push({ lan: "en", page: 1, limit: 50, type: 1, level: 1 }, { lan: "en", page: 1, limit: 50, date: to }, { lan: "en", plantId, sn: sn || "", page: 1, limit: 50 });
  return out.map((q) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)));
}

const dataKeysOf = (d) => (d && typeof d === "object" ? (Array.isArray(d) ? [`[array:${d.length}]`] : Object.keys(d).slice(0, 20)) : []);

// One probe -> {path, query, base, httpStatus, code, msg, dataKeys, preview, hit}
export async function probeOne(client, path, query, base) {
  try {
    const r = await client.rawGet(path, query, base ? { base } : undefined);
    const j = r.json;
    const hasData = Boolean(j && j.data != null);
    const hit = r.status === 200 && !r.failure && hasData;
    const text = j ? JSON.stringify(j) : "";
    // 400s keep a longer preview (the error text names valid params); a hit keeps up to 6000 chars in `full` (runSweep keeps only the first).
    return { path, query, base, httpStatus: r.status, code: j && j.code != null ? j.code : null, msg: (j && (j.msg || j.message || j.error)) || null,
      dataKeys: dataKeysOf(j && j.data), preview: text.slice(0, r.status === 400 ? 700 : 300), hit, ...(hit ? { full: text.slice(0, 6000) } : {}) };
  } catch (e) {
    return { path, query, base, httpStatus: null, code: null, msg: String(e.message || e).slice(0, 120), dataKeys: [], preview: "", hit: false };
  }
}

// Run tasks with a concurrency cap; stops starting new ones at the deadline.
export async function pool(tasks, concurrency, deadline) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (i < tasks.length && Date.now() < deadline) {
      const t = tasks[i++];
      out.push(await t());
    }
  }));
  return { out, skipped: tasks.length - i };
}

// Real hits (HTTP 200 with data) first, then other responses that prove the path exists (400, 403, 200 no data), then 404s.
const rank = (r) => (r.hit ? 0 : r.httpStatus === 400 ? 1 : r.httpStatus && r.httpStatus !== 404 && r.httpStatus !== 401 ? 2 : 3);
export const sortSweep = (rows) => [...rows].sort((a, b) => rank(a) - rank(b));

export async function runSweep(client, { plantId, sn, group }, { bases, budgetMs = 45000, concurrency = 5, now = Date.now } = {}) {
  const deadline = now() + budgetMs;
  const hosts = bases && bases.length ? bases : [undefined];
  const paths = sweepPaths({ plantId, sn, group });
  const phase1 = paths.flatMap((p) => hosts.map((b) => () => probeOne(client, p, undefined, b)));
  const p1 = await pool(phase1, concurrency, deadline);
  // Exists = answered and not 404/401 and not "No Permissions" (code 2). 400 is the interesting one.
  const exists = p1.out.filter((r) => r.httpStatus != null && r.httpStatus !== 404 && r.httpStatus !== 401 && r.code !== 2);
  const variants = queryVariants({ plantId, sn, group }, now());
  const phase2 = exists.flatMap((r) => variants.map((q) => () => probeOne(client, r.path, q, r.base)));
  const p2 = await pool(phase2, concurrency, deadline);
  const rows = sortSweep([...p1.out, ...p2.out]);
  const firstHit = rows.find((r) => r.hit) || null;
  for (const r of rows) if (r !== firstHit) delete r.full;
  // Distinct 400 replies (timestamps removed) with one example each, so the next pass can read the valid names.
  const seen = new Map();
  for (const r of rows) if (r.httpStatus === 400) {
    const key = String(r.msg || "") + String(r.preview).replace(/"timestamp":"[^"]*",?/, "").replace(/"path":"[^"]*"/, "");
    if (!seen.has(key)) seen.set(key, { msg: r.msg, preview: r.preview, path: r.path, query: r.query, count: 0 });
    seen.get(key).count++;
  }
  return { firstHit: firstHit && { path: firstHit.path, query: firstHit.query, base: firstHit.base, preview: firstHit.full || firstHit.preview },
    badRequests: [...seen.values()].slice(0, 20), group, plantId, sn: sn || null, hosts: hosts.map((h) => h || "default"), probed: rows.length, skipped: p1.skipped + p2.skipped,
    hitCount: rows.filter((r) => r.hit).length, results: rows };
}
