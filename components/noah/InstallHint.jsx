import { useEffect, useState } from "react";
import { isStandalone, isIos, canPromptInstall, onInstallPromptChange, promptInstall, registerNoahSw } from "@/lib/noah/pwa";
import { Icon } from "./Icon";

const KEY = "noah_install_hint_dismissed";

// Registers the Noah worker (/noah only) and shows a dismissible install hint: a real Install button on Chrome/Android
// (beforeinstallprompt), "Share, then Add to Home Screen" on iPhone/iPad. Hidden when already installed.
export function InstallHint() {
  const [mode, setMode] = useState(null); // "prompt" | "ios" | null
  useEffect(() => {
    registerNoahSw();
    let dismissed = false;
    try { dismissed = localStorage.getItem(KEY) === "1"; } catch { /* storage blocked */ }
    if (dismissed || isStandalone()) return undefined;
    const t = setTimeout(() => setMode(canPromptInstall() ? "prompt" : isIos() ? "ios" : null), 2500);
    const off = onInstallPromptChange((has) => setMode(has && !isStandalone() ? "prompt" : null));
    return () => { clearTimeout(t); off(); };
  }, []);
  if (!mode) return null;
  const close = () => { setMode(null); try { localStorage.setItem(KEY, "1"); } catch { /* ignore */ } };
  return (
    <div className="nz-install" role="region" aria-label="Install Noah">
      <Icon name="download" size={20} />
      {mode === "prompt" ? (
        <>
          <p><strong>Install Noah</strong>Open it like an app and get alerts on this device.</p>
          <button type="button" className="nz-btn nz-btn--primary" onClick={async () => { if (await promptInstall()) close(); }}>Install</button>
        </>
      ) : <p><strong>Install Noah</strong>Tap Share, then Add to Home Screen. Open Noah from the new icon to get alerts on this phone.</p>}
      <button type="button" className="nz-iconbtn" onClick={close} aria-label="Dismiss"><Icon name="x" /></button>
    </div>
  );
}
