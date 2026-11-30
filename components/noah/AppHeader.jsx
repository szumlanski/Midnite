import { NoahLogo } from "./Logo";
import { Icon } from "./Icon";
import { Tabs } from "./ui";
import { SITE_TABS } from "./SiteView";

export function AppHeader({ plant, tab, onTab, onFleet, onSettings, accountLabel, multiAccount }) {
  return (
    <header className="nz-header">
      <div className="nz-header__in">
        {plant ? (
          <button type="button" className="nz-btn nz-btn--ghost nz-back" onClick={onFleet} aria-label="Back to all plants"><Icon name="back" size={18} /><span className="nz-hide-phone">Plants</span></button>
        ) : null}
        <button type="button" className="nz-brand" onClick={onFleet} aria-label="Noah Monitoring home"><NoahLogo size={32} wordmark={!plant || undefined} /></button>
        {plant ? <h1 className="nz-header__title nz-ellipsis">{plant.name}</h1> : <span style={{ flex: 1 }} />}
        {plant ? <Tabs tabs={SITE_TABS} value={tab} onChange={onTab} label="Plant sections" className="nz-hide-phone nz-header__tabs" /> : null}
        {multiAccount && accountLabel ? <span className="nz-badge nz-hide-phone" title="Active Sol-Ark account">{accountLabel}</span> : null}
        <button type="button" className="nz-iconbtn" onClick={onSettings} aria-label="Settings"><Icon name="gear" /></button>
      </div>
    </header>
  );
}

const TAB_ICON = { live: "bolt", day: "sun", month: "chart", year: "signal", inverters: "inverter" };

export function TabBar({ tab, onTab }) {
  return (
    <nav className="nz-tabbar nz-hide-desktop" aria-label="Plant sections">
      <div role="tablist" aria-label="Plant sections" className="nz-tabbar__in">
        {SITE_TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} id={`mtab-${t.id}`} className="nz-tabbar__btn" onClick={() => onTab(t.id)}>
            <Icon name={TAB_ICON[t.id]} size={22} /><span>{t.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
