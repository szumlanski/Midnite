import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noahApi } from "./api";

// Load an API action; keeps the last good data during background refreshes.
// pollMs > 0 refreshes on an interval while the tab is visible.
export function useApi(action, body, { pollMs = 0, enabled = true } = {}) {
  const key = enabled ? action + JSON.stringify(body || {}) : null;
  const [st, setSt] = useState({ data: null, error: null, at: 0, key: null });
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!key) return;
    const my = ++seq.current;
    try {
      const data = await noahApi(action, bodyRef.current);
      if (my === seq.current) setSt({ data, error: null, at: Date.now(), key });
    } catch (error) {
      if (my === seq.current) setSt((s) => ({ data: s.key === key ? s.data : null, error, at: s.key === key ? s.at : 0, key }));
    }
  }, [key, action]);

  useEffect(() => {
    if (!key) return undefined;
    load();
    let id = null;
    if (pollMs > 0) id = setInterval(() => { if (document.visibilityState === "visible") load(); }, pollMs);
    return () => { if (id) clearInterval(id); seq.current++; };
  }, [key, load, pollMs]);

  const fresh = st.key === key;
  return {
    data: fresh ? st.data : null,
    error: fresh ? st.error : null,
    at: fresh ? st.at : 0,
    loading: Boolean(key) && (!fresh || (!st.data && !st.error)),
    refresh: load,
  };
}

// Ticks every `ms` so "Xs ago" chips stay honest.
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function useLocalState(key, initial) {
  const [v, setV] = useState(initial);
  useEffect(() => {
    try { const s = localStorage.getItem(key); if (s != null) setV(JSON.parse(s)); } catch { /* ignore */ }
  }, [key]);
  const set = useCallback((x) => {
    setV(x);
    try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* ignore */ }
  }, [key]);
  return [v, set];
}

// Inverter selection per plant, remembered in localStorage. Focus-then-subset (same rule as Midnite Sentinel):
// when everything is selected the first tap focuses that one; after that taps add or remove; the last one
// cannot be removed; "All" reselects. `subset` is the array to send as body.sns (null = all inverters).
const selKey = (plantId) => `noah_inv_sel:${plantId}`;
function readSel(plantId) {
  if (typeof window === "undefined") return null;
  try { const v = JSON.parse(localStorage.getItem(selKey(plantId))); return Array.isArray(v) ? v.map(String) : null; } catch { return null; }
}
export function useInverterSelection(plantId, allSns) {
  const [saved, setSaved] = useState(() => readSel(plantId));
  const snKey = allSns.join(",");
  const selected = useMemo(() => {
    const valid = saved ? allSns.filter((s) => saved.includes(s)) : [];
    return valid.length ? valid : allSns;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, snKey]);
  const isAll = selected.length === allSns.length;
  const persist = (arr) => { setSaved(arr); try { localStorage.setItem(selKey(plantId), JSON.stringify(arr)); } catch { /* ignore */ } };
  const toggle = (sn) => {
    if (isAll) { persist([sn]); return; }
    if (selected.includes(sn)) { if (selected.length > 1) persist(selected.filter((x) => x !== sn)); return; }
    const next = allSns.filter((s) => s === sn || selected.includes(s));
    persist(next);
  };
  const all = () => persist(allSns);
  return { selected, isAll, subset: !isAll && allSns.length > 1 ? selected : null, toggle, all };
}
