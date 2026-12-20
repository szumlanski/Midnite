import { useState } from "react";
import { useApi } from "@/lib/noah/hooks";
import { isNum } from "@/lib/noah/format";
import { VERDICT_TEXT } from "@/lib/noah/bankbalance";
import { Tabs, Skel } from "./ui";

// Bank balance (linked plants): the bank's real net power from the slope of the Comm Hub remaining Ah (BMS coulomb counting) against what the
// Sol-Ark inverters explain. + = charging the bank, - = discharging. Plain text, no alarm colors.
const WINDOWS = [{ id: "60", label: "1 h" }, { id: "180", label: "3 h" }, { id: "720", label: "12 h" }];
const kwhSigned = (v) => (isNum(v) ? `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(1)} kWh` : "n/a");
export const kwSigned = (w) => (isNum(w) ? `${w > 0 ? "+" : w < 0 ? "-" : ""}${(Math.abs(w) / 1000).toFixed(1)} kW` : "n/a");

export function BankBalance({ plantId, enabled = true }) {
  const [win, setWin] = useState("180");
  const api = useApi("bankbalance", { plantId, windowMin: Number(win) }, { pollMs: 60000, enabled: Boolean(plantId) && enabled });
  const b = api.data && api.data.linked ? api.data : null;
  const known = b && isNum(b.bankNetW) && isNum(b.inverterNetW) && isNum(b.unaccountedW);
  const low = b && typeof b.confidence === "string" && b.confidence !== "ok";
  return (
    <section className="nz-bank" aria-label="Bank balance">
      <h4 className="nz-section nz-bank__h">Bank balance</h4>
      <Tabs className="nz-tabs--block" label="Bank balance window" value={win} onChange={setWin} tabs={WINDOWS} />
      {api.loading ? <Skel h={92} /> : api.error && !b ? (
        <p className="nz-caption nz-muted" role="status">The bank balance could not be read right now.</p>
      ) : !b ? null : !known ? (
        <p className="nz-caption nz-muted" role="status">{String(b.confidence || "").replace(/^none: /, "") || "Not enough data in this window."}</p>
      ) : (
        <>
          <ul className="nz-group" aria-label={`Bank ${kwSigned(b.bankNetW)}, inverters ${kwSigned(b.inverterNetW)}, unaccounted ${kwSigned(b.unaccountedW)}`}>
            <li className="nz-row"><span className="nz-row__label">Bank (from SOC)</span><span className="nz-row__value nz-row__value--strong nz-num">{kwSigned(b.bankNetW)}</span></li>
            <li className="nz-row"><span className="nz-row__label">Inverters</span><span className="nz-row__value nz-row__value--strong nz-num">{kwSigned(b.inverterNetW)}</span></li>
            <li className="nz-row"><span className="nz-row__label">Unaccounted</span><span className="nz-row__value nz-row__value--strong nz-num">{kwSigned(b.unaccountedW)}</span></li>
          </ul>
          <p className="nz-bank__verdict">{VERDICT_TEXT[b.verdict] || ""}</p>
          <p className="nz-caption nz-muted nz-hubnote">
            Plus is charging, minus is discharging. Over {b.windowMin >= 60 ? `${b.windowMin / 60} h` : `${b.windowMin} min`} the bank moved {b.dAh > 0 ? "+" : ""}{Math.round(b.dAh)} Ah ({kwhSigned(b.bankKwh)}){isNum(b.bankSeW) ? `, give or take ${(b.bankSeW / 1000).toFixed(1)} kW` : ""}.
          </p>
          {low ? <p className="nz-caption nz-muted nz-hubnote" role="status">Rough estimate: {String(b.confidence).replace(/^low: /, "")}. Try a longer window.</p> : null}
        </>
      )}
    </section>
  );
}
