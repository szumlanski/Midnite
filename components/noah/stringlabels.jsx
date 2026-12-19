import { createContext, useContext, useMemo } from "react";
import { useApi } from "@/lib/noah/hooks";
import { STRING_IDS, mpptOfId } from "@/lib/noah/stringenergy";

// Names per PV string, keyed by inverter serial + MPPT number. nameOf(sn, n) falls back to "PV n".
const Ctx = createContext({ nameOf: (_sn, n) => `PV${n}`, sizeOf: () => null, data: null, refresh: () => {}, canEdit: false, canBackfill: false, loading: false });

export function StringLabelsProvider({ plantId, children }) {
  const api = useApi("strings_get", { plantId }, { enabled: Boolean(plantId) });
  const value = useMemo(() => {
    const by = new Map(((api.data && api.data.labels) || []).map((l) => [`${l.sn}:${l.mppt}`, l]));
    return {
      nameOf: (sn, n) => { const l = by.get(`${sn}:${n}`); return (l && l.label) || `PV${n}`; },
      sizeOf: (sn, n) => { const l = by.get(`${sn}:${n}`); return l && Number(l.kw_dc) > 0 ? Number(l.kw_dc) : null; },
      data: api.data, refresh: api.refresh, loading: api.loading, error: api.error,
      canEdit: Boolean(api.data && api.data.canEdit), canBackfill: Boolean(api.data && api.data.canBackfill),
    };
  }, [api.data, api.refresh, api.loading, api.error]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useStringLabels = () => useContext(Ctx);

// MPPT number of a day-series string (family id 600..602, else the number in "PV2"), else index + 1.
export const mpptOfString = (s, i) => (STRING_IDS.includes(Number(s.id)) ? mpptOfId(s.id) : Number((/(\d+)/.exec(s.label || "") || [])[1]) || i + 1);
