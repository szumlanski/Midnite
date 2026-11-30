// Day totals integrated from the 5-minute power curve (estimates), kWh. Pure.
// Battery W sign (VERIFIED against SOC trend, 2026-11-30): + = discharging, - = charging. Charge/discharge energy are
// split by that sign. Grid W sign (+import / -export) is NOT yet verified (grid read 0 all morning in the capture).
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export function sampleHours(series) {
  const a = series.length > 1 ? toMin(series[0].t) : null, b = series.length > 1 ? toMin(series[1].t) : null;
  return a != null && b != null && b > a ? (b - a) / 60 : 5 / 60;
}

export function totalsFromDay(series, unit) {
  if (!series || !series.length || unit !== "W") return null;
  const step = sampleHours(series);
  const t = { pv: 0, pvDc: 0, micro: 0, load: 0, grid: 0, export: 0, charge: 0, discharge: 0 };
  for (const r of series) {
    const k = step / 1000;
    t.pv += (r.pv || 0) * k;
    t.pvDc += (r.pvDc != null ? r.pvDc : r.pv || 0) * k;
    t.micro += (r.micro || 0) * k;
    t.load += (r.load || 0) * k;
    t.grid += (r.grid || 0) * k;
    t.export += (r.export || 0) * k;
    if (r.battery > 0) t.discharge += r.battery * k; else if (r.battery < 0) t.charge += -r.battery * k;
  }
  return t;
}
