// Candidate Sol-Ark cloud paths. ALL UNVERIFIED: tried in order, first usable response wins (see client.firstOk).
// Correct the order or paths from a real diagnostics capture, then update docs/noah-api-notes.md.

const page = (o = {}) => ({ page: o.page || 1, limit: o.limit || 50 });
const range = (o = {}) => ({ startTime: o.from, endTime: o.to, sdate: o.from, edate: o.to });
const st = (o = {}) => ({ state: o.state, status: o.state === "active" ? 0 : o.state === "history" ? 1 : undefined });
const q = (o) => ({ ...page(o), ...range(o), ...st(o) });

// opts: {state:'active'|'history', from, to, page, limit}
export const plantAlarms = (id, o = {}) => [
  { path: `/api/v1/plant/${id}/alarms`, query: q(o) },
  { path: `/api/v1/plant/${id}/alarm`, query: q(o) },
  // HTTP 400 in the real capture (exists, needs params): the sweep action finds which. Token scopes: event.view, event.list.view.
  { path: `/api/v1/plant/${id}/events`, query: q(o) },
  { path: `/api/v1/alarm/plant/${id}`, query: q(o) },
  { path: `/api/v1/alarms`, query: { ...q(o), plantId: id } },
  { path: `/api/v1/alarm/list`, query: { ...q(o), plantId: id } },
];
export const inverterAlarms = (sn, o = {}) => [
  { path: `/api/v1/inverter/${sn}/alarms`, query: q(o) },
  { path: `/api/v1/inverter/${sn}/alarm`, query: q(o) },
  { path: `/api/v1/inverter/${sn}/events`, query: q(o) },
  { path: `/api/v1/inverter/${sn}/faults`, query: q(o) },
  { path: `/api/v1/inverter/alarm/${sn}/list`, query: q(o) },
];

export const bms = (sn) => [
  { path: `/api/v1/inverter/battery/${sn}/bms`, query: { sn, lan: "en" } },
  { path: `/api/v1/inverter/${sn}/realtime/bms`, query: { sn, lan: "en" } },
  { path: `/api/v1/inverter/battery/${sn}/realtime/bms`, query: { sn, lan: "en" } },
  { path: `/api/v1/inverter/battery/${sn}/cells`, query: { sn, lan: "en" } },
  { path: `/api/v1/inverter/${sn}/battery/cells`, query: { sn, lan: "en" } },
  { path: `/api/v1/inverter/battery/${sn}/detail`, query: { sn, lan: "en" } },
];

// Realtime sections for inverterdata. The first candidate of each core section is the path the app already uses.
export const realtimeSections = (sn) => ({
  realtime: [{ path: `/api/v1/inverter/${sn}/realtime`, query: { sn, lan: "en" } }],
  input: [{ path: `/api/v1/inverter/${sn}/realtime/input` }],
  grid: [{ path: `/api/v1/inverter/grid/${sn}/realtime`, query: { sn } }],
  load: [{ path: `/api/v1/inverter/load/${sn}/realtime`, query: { sn } }],
  output: [{ path: `/api/v1/inverter/${sn}/realtime/output` }],
  battery: [{ path: `/api/v1/inverter/battery/${sn}/realtime`, query: { sn, lan: "en" } }],
  bms: bms(sn),
  gen: [
    { path: `/api/v1/inverter/gen/${sn}/realtime`, query: { sn } },
    { path: `/api/v1/inverter/${sn}/realtime/gen` },
  ],
  info: [{ path: `/api/v1/inverter/${sn}` }],
});

export const ENERGY_SEGMENTS = { pv: ["input", "pv"], grid: ["grid"], load: ["load"], battery: ["battery"], output: ["output"] };
// kind: day|month|year|total. NO WORKING PATH YET. Real sweep 2026-11-30 (plant 123673, sweep:inverter, 108 probes, 0 hits):
// /inverter/{sn}/input|output/day and /inverter/{grid|load|battery}/{sn}/day answer a bare Spring HTTP 400 "Bad Request" for EVERY
// variant tried (date+sn, date+id, +lan, +plantId, +type; 18 per path); every other form answers "No Permissions". So the UI falls back
// to the plant series (EnergyPanel) and says so. Variants mirror the plant energy call ({lan, date, id}) plus sn / plantId / type, and
// one UNVERIFIED hypothesis: `column` (the web app may need a series name, as the sibling Sunsynk API does). Re-run the sweep to test it.
export const energyQueryVariants = (sn, kind, date, plantId) => {
  const d = kind === "total" ? undefined : date;
  const v = [
    { lan: "en", sn, date: d },
    { lan: "en", date: d, id: sn },
    { lan: "en", sn, date: d, plantId },
    { lan: "en", sn, date: d, type: 1 },
    { lan: "en", sn, date: d, column: "pac" }, // UNVERIFIED hypothesis
  ];
  return v.filter((q) => Object.values(q).some((x) => x != null)).map((q) => Object.fromEntries(Object.entries(q).filter(([, x]) => x != null)));
};
export const inverterEnergySections = (sn, kind, date, plantId) => {
  const out = {};
  for (const [name, segs] of Object.entries(ENERGY_SEGMENTS)) {
    out[name] = [];
    for (const query of energyQueryVariants(sn, kind, date, plantId)) {
      for (const seg of segs) {
        out[name].push({ path: `/api/v1/inverter/${sn}/${seg}/${kind}`, query });
        out[name].push({ path: `/api/v1/inverter/${seg}/${sn}/${kind}`, query });
      }
    }
  }
  return out;
};

// For docs generation: name -> {actions, build(sample args)}
export const CANDIDATE_SETS = [
  { name: "plantAlarms (active/history)", actions: ["faults", "plants (count, first path only)", "diagnostics"], list: () => plantAlarms("{plantId}", { state: "active|history" }) },
  { name: "inverterAlarms (active/history)", actions: ["faults (sn given, or plant paths all failed)", "diagnostics"], list: () => inverterAlarms("{sn}", { state: "active|history" }) },
  { name: "bms / cell level", actions: ["inverterdata", "diagnostics"], list: () => bms("{sn}") },
  { name: "realtime sections", actions: ["inverterdata", "plant (existing paths)", "diagnostics"], list: () => Object.entries(realtimeSections("{sn}")).filter(([k]) => !["bms"].includes(k)).flatMap(([k, v]) => v.map((c) => ({ ...c, section: k }))) },
  { name: "per-inverter energy (kind=day|month|year|total)", actions: ["inverterenergy", "diagnostics (day)"], list: () => Object.entries(inverterEnergySections("{sn}", "{kind}", "{date}")).flatMap(([k, v]) => v.map((c) => ({ ...c, section: k }))) },
];
