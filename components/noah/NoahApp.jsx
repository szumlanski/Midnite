import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase } from "@/lib/noah/supabaseClient";
import { noahApi, getActiveAccountId, setActiveAccountId, clearApiCache } from "@/lib/noah/api";
import { AuthScreen } from "./AuthScreen";
import { LinkAccount } from "./LinkAccount";
import { FleetView } from "./FleetView";
import { SiteView, SITE_TABS } from "./SiteView";
import { AppHeader, TabBar } from "./AppHeader";
import { SettingsModal } from "./SettingsModal";
import { AlertHost } from "./Alerts";
import { ErrorNote, Skel } from "./ui";
import { downloadAllData } from "./AdminTools";
import { openRecon } from "./ReconPanel";
import { InstallHint } from "./InstallHint";
import { ShareSheet } from "./Sharing";
import { StringLabelsProvider } from "./stringlabels";
import { isShareId } from "@/lib/noah/share-client";

const TAB_KEY = "noah_tab";
const PLANT_KEY = "noah_plant";
const readJson = (k) => { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } };

// Whole app. Self-contained so it can be dropped into another Next project under /noah.
export function NoahApp() {
  const [session, setSession] = useState(undefined); // undefined = checking, null = signed out
  const [ctx, setCtx] = useState(null);
  const [ctxError, setCtxError] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [plant, setPlant] = useState(null);
  const [tab, setTab] = useState("live");
  const [settings, setSettings] = useState(false);
  const [faultCount, setFaultCount] = useState(0);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    const sb = getSupabase();
    if (!sb) { setSession(null); return undefined; }
    sb.auth.getSession().then(({ data }) => setSession(data.session || null));
    const { data: sub } = sb.auth.onAuthStateChange((_e, s) => setSession(s || null));
    return () => sub.subscription.unsubscribe();
  }, []);

  const userId = session ? session.user.id : null;

  const loadContext = useCallback(async (preferNew) => {
    setCtxError(null);
    try {
      const c = await noahApi("accounts", { accountId: null });
      setCtx(c);
      const ids = [...(c.accounts || []), ...(c.sharedAccounts || [])].map((a) => a.id);
      const saved = getActiveAccountId();
      const next = preferNew && saved && ids.includes(saved) ? saved : ids.includes(saved) ? saved : ids[0] || null;
      setActiveAccountId(next);
      setActiveId(next);
    } catch (e) {
      if (e.status === 401) getSupabase()?.auth.signOut();
      setCtxError(e);
    }
  }, []);

  useEffect(() => {
    if (!userId) { setCtx(null); return; }
    loadContext();
  }, [userId, loadContext]);

  useEffect(() => {
    try { const t = localStorage.getItem(TAB_KEY); if (t && SITE_TABS.some((x) => x.id === t)) setTab(t); } catch { /* ignore */ }
    const p = readJson(PLANT_KEY);
    if (p && p.id) setPlant(p);
  }, []);

  const pickTab = (t) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* ignore */ } };
  const openPlant = (p) => {
    const slim = { id: p.id, name: p.name, status: p._status || "unknown" };
    setFaultCount(0);
    setPlant(slim);
    try { sessionStorage.setItem(PLANT_KEY, JSON.stringify(slim)); } catch { /* ignore */ }
    window.scrollTo(0, 0);
  };
  const toFleet = () => { setPlant(null); try { sessionStorage.removeItem(PLANT_KEY); } catch { /* ignore */ } };
  const switchAccount = (id) => {
    setActiveAccountId(id); setActiveId(id); clearApiCache(); toFleet();
  };
  const signOut = async () => {
    setSettings(false); clearApiCache(); setActiveAccountId(null); toFleet(); setCtx(null);
    await getSupabase()?.auth.signOut();
  };

  const viewer = isShareId(activeId);
  const isAdmin = Boolean(ctx && ctx.role === "admin") && !viewer;
  const menuItems = useMemo(
    () => (plant ? [...(viewer ? [] : [{ label: "Share this plant", onSelect: () => setSharing(true) }]), ...(isAdmin ? [{ label: "Raw reconciliation", onSelect: () => { pickTab("live"); openRecon(); } }, { label: "Download all data", onSelect: () => downloadAllData(plant) }] : [])] : []),
    [isAdmin, viewer, plant],
  );

  let body;
  if (session === undefined) {
    body = <div className="nz-main"><Skel h={40} w={220} /></div>;
  } else if (!session) {
    body = <AuthScreen />;
  } else if (ctxError && !ctx) {
    body = <div className="nz-main"><ErrorNote error={ctxError} onRetry={() => loadContext()} /><p style={{ marginTop: 12 }}><button type="button" className="nz-btn nz-btn--secondary" onClick={signOut}>Sign out</button></p></div>;
  } else if (!ctx) {
    body = <div className="nz-main"><div className="nz-stack"><Skel h={36} w={260} /><Skel h={120} /><Skel h={240} /></div></div>;
  } else if (!(ctx.accounts || []).length && !(ctx.sharedAccounts || []).length) {
    body = <LinkAccount onLinked={() => loadContext(true)} onSignOut={signOut} />;
  } else {
    const everyAcct = [...(ctx.accounts || []), ...(ctx.sharedAccounts || [])];
    const acct = everyAcct.find((a) => a.id === activeId) || everyAcct[0];
    body = (
      <StringLabelsProvider key={`${activeId}:${plant ? plant.id : ""}`} plantId={plant ? plant.id : null}>
        <AppHeader
          plant={plant} tab={tab} onTab={pickTab} onFleet={toFleet} onSettings={() => setSettings(true)}
          accountLabel={acct && (acct.shared ? acct.plantName : acct.label || acct.sa_username)} multiAccount={everyAcct.length > 1} viewOnly={viewer}
          faultCount={faultCount} menuItems={menuItems}
        />
        <main className={`nz-main${plant ? " has-tabbar" : ""}`} id="main">
          {plant ? <SiteView key={`${activeId}:${plant.id}`} plant={plant} tab={tab} onTab={pickTab} onFaultCount={setFaultCount} isAdmin={isAdmin} viewer={viewer} /> : <FleetView key={activeId} onOpen={openPlant} />}
        </main>
        {sharing && plant ? <ShareSheet plant={plant} onClose={() => setSharing(false)} /> : null}
        {plant ? <TabBar tab={tab} onTab={pickTab} faultCount={faultCount} /> : null}
        {settings ? (
          <SettingsModal
            ctx={ctx} activeId={activeId} plant={plant} viewer={viewer} onClose={() => setSettings(false)}
            onSwitch={(id) => { switchAccount(id); }} onSignOut={signOut}
            onChanged={async (isNew) => { await loadContext(isNew); }}
          />
        ) : null}
      </StringLabelsProvider>
    );
  }

  // When hosted inside another Next app (Midnite) its global body styles leak in. Take over the body
  // while Noah is mounted so portaled sheets and dark mode keep Noah's colors, and restore on unmount.
  useEffect(() => {
    const b = document.body, prev = [b.style.background, b.style.color, b.style.fontFamily];
    b.style.background = "var(--nz-bg)"; b.style.color = "var(--nz-text)"; b.style.fontFamily = "var(--nz-font)";
    return () => { [b.style.background, b.style.color, b.style.fontFamily] = prev; };
  }, []);

  return (
    <div className="nz-app">
      <a className="nz-skip" href="#main">Skip to content</a>
      {body}
      <AlertHost />
      {session && ctx ? <InstallHint /> : null}
    </div>
  );
}
