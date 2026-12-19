import { useState } from "react";
import { NoahLogo } from "./Logo";
import { Icon } from "./Icon";
import { Menu } from "./Menu";
import { Sheet } from "./Sheet";
import { Tabs } from "./ui";
import { SITE_TABS, ENERGY_TABS } from "./SiteView";

export function AppHeader({ plant, tab, onTab, onFleet, onSettings, accountLabel, multiAccount, faultCount = 0, menuItems, viewOnly = false }) {
  const tabs = SITE_TABS.map((t) => (t.id === "faults" && faultCount > 0 ? { ...t, badge: faultCount } : t));
  return (
    <header className="nz-header">
      <div className="nz-header__in">
        {plant ? (
          <button type="button" className="nz-btn nz-btn--ghost nz-back" onClick={onFleet} aria-label="Back to all plants"><Icon name="back" size={18} />Plants</button>
        ) : (
          <button type="button" className="nz-brand" onClick={onFleet} aria-label="Noah Monitoring home"><NoahLogo size={32} /></button>
        )}
        {plant ? <h1 className="nz-header__title nz-ellipsis nz-hide-phone">{plant.name}</h1> : null}
        <span className="nz-header__spacer" />
        {plant ? <Tabs tabs={tabs} value={tab} onChange={onTab} label="Plant sections" className="nz-hide-phone nz-header__tabs" /> : null}
        {viewOnly ? <span className="nz-badge nz-badge--tag nz-hide-phone" title="You can look but not change anything">Shared, view only</span> : null}
        {multiAccount && accountLabel && !viewOnly ? <span className="nz-badge nz-badge--tag nz-hide-phone" title="Active Sol-Ark account">{accountLabel}</span> : null}
        {plant ? <Menu label="Plant actions" items={menuItems} /> : null}
        <button type="button" className="nz-iconbtn" onClick={onSettings} aria-label="Settings"><Icon name="gear" /></button>
      </div>
    </header>
  );
}

const TAB_ICON = { live: "bolt", energy: "chart", inverters: "inverter", faults: "alert", more: "more" };
const MORE = ["compare", "explorer"];

// Phone bar: five sections. Day/Month/Year share "Energy" (a segmented control picks the period);
// Compare and Explorer live behind "More".
export function TabBar({ tab, onTab, faultCount = 0 }) {
  const [more, setMore] = useState(false);
  const current = ENERGY_TABS.includes(tab) ? "energy" : MORE.includes(tab) ? "more" : tab;
  const items = [
    { id: "live", label: "Live", go: () => onTab("live") },
    { id: "energy", label: "Energy", go: () => onTab(ENERGY_TABS.includes(tab) ? tab : "day") },
    { id: "inverters", label: "Inverters", go: () => onTab("inverters") },
    { id: "faults", label: "Faults", go: () => onTab("faults"), badge: faultCount },
    { id: "more", label: "More", go: () => setMore(true) },
  ];
  return (
    <>
      <nav className="nz-tabbar nz-hide-desktop" aria-label="Plant sections">
        <div role="tablist" aria-label="Plant sections" className="nz-tabbar__in">
          {items.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={current === t.id} id={`mtab-${t.id}`} className="nz-tabbar__btn" onClick={t.go}>
              <span className="nz-tabbar__icon"><Icon name={TAB_ICON[t.id]} size={24} />{t.badge ? <span className="nz-tabbar__badge" aria-label={`${t.badge} active`}>{t.badge}</span> : null}</span>
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </nav>
      {more ? (
        <Sheet title="More" onClose={() => setMore(false)}>
          <div className="nz-group">
            <button type="button" className="nz-row nz-row--link" onClick={() => { setMore(false); onTab("compare"); }}><span className="nz-row__label">Compare settings<span className="nz-row__sub">Inverter settings side by side</span></span></button>
            <button type="button" className="nz-row nz-row--link" onClick={() => { setMore(false); onTab("explorer"); }}><span className="nz-row__label">Explorer<span className="nz-row__sub">Chart any field for one inverter</span></span></button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
