// Micro inverter (AC-coupled solar) floor, in ONE place. VERIFIED 2026-12: the meter behind `minPower` (id 78 / 622 P-micro, "MI Power")
// reads 35 to 53 W all night while DC PV is 1 to 4 W per inverter. That is a meter artifact, not solar, so anything under the floor is 0.
export const MICRO_FLOOR_W = 100;

// Watts in, watts out: finite values under the floor (and negatives) become 0; null/NaN stay as they are (0 for non-numbers).
export function floorMicro(w) {
  const n = typeof w === "number" ? w : Number(w);
  if (!Number.isFinite(n)) return 0;
  return n < MICRO_FLOOR_W ? 0 : n;
}
