import { Power, Skel } from "./ui";

// INV-N by position in the plant's inverter list (stable, never by sort order).
export const invLabelMap = (inverters) => Object.fromEntries((inverters || []).map((i, n) => [i.sn, `INV-${n + 1}`]));
export const last8 = (sn) => String(sn || "").slice(-8);

// Horizontal-scroll pills: "All" + one per inverter (label, power, last 8 of the serial).
// Multi mode: focus-then-subset (see useInverterSelection). single mode (Explorer): one at a time, no "All".
export function InverterSelector({ inverters, selected = [], isAll = true, onToggle, onAll, single = false, value, onPick, loading = false }) {
  if (loading && !(inverters && inverters.length)) return <div className="nz-invsel"><Skel w={92} h={48} /><Skel w={92} h={48} /></div>;
  if (!inverters || inverters.length < 2) return null;
  const pill = (key, active, onClick, title, sub, power, mono = true) => (
    <button key={key} type="button" className="nz-invpill" aria-pressed={active} onClick={onClick}>
      <span className="nz-invpill__t">{title}{power}</span>
      <span className={`nz-invpill__s${mono ? " nz-mono" : ""}`}>{sub}</span>
    </button>
  );
  return (
    <div className="nz-invsel" role="group" aria-label="Inverters">
      {!single ? pill("all", isAll, onAll, "All", `${inverters.length} inverters`, null, false) : null}
      {inverters.map((inv, n) => {
        const active = single ? value === inv.sn : !isAll && selected.includes(inv.sn);
        const pw = Number.isFinite(inv.pac) ? <span className="nz-invpill__w">{" "}<Power w={inv.pac} digits={1} /></span> : null;
        return pill(inv.sn, active, () => (single ? onPick(inv.sn) : onToggle(inv.sn)), `INV-${n + 1}`, last8(inv.sn), pw);
      })}
    </div>
  );
}
