// Client side install and push helpers for Noah (hosted under /noah). Everything guards for SSR and blocked storage.
export const SW_URL = "/noah-sw.js";
export const SW_SCOPE = "/noah";

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const isStandalone = () => { try { return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true; } catch { return false; } };
export const isIos = () => { try { const u = navigator.userAgent || ""; return /iPad|iPhone|iPod/.test(u) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); } catch { return false; } };

// Captured at module load so the event is not missed before the hint mounts.
let deferredPrompt = null;
const promptListeners = new Set();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredPrompt = e; promptListeners.forEach((f) => f(true)); });
  window.addEventListener("appinstalled", () => { deferredPrompt = null; promptListeners.forEach((f) => f(false)); });
}
export const canPromptInstall = () => Boolean(deferredPrompt);
export const onInstallPromptChange = (f) => { promptListeners.add(f); return () => promptListeners.delete(f); };
export async function promptInstall() {
  if (!deferredPrompt) return false;
  const p = deferredPrompt; deferredPrompt = null;
  try { await p.prompt(); const r = await p.userChoice; return r && r.outcome === "accepted"; } catch { return false; }
}

// Register the Noah worker with scope /noah (never touches another app's worker). Production only, resolves null elsewhere.
export async function registerNoahSw({ force = false } = {}) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  if (!force && (process.env.NODE_ENV !== "production" || !/^\/noah(\/|$)/.test(location.pathname))) return null; // /noah only
  try { return await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE }); } catch { return null; }
}

async function noahRegistration() {
  const existing = await navigator.serviceWorker.getRegistration(SW_SCOPE);
  const reg = existing || (await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE }));
  await navigator.serviceWorker.ready.catch(() => null);
  return reg;
}
export async function getSubscription() {
  if (!pushSupported()) return null;
  try { const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE); return reg ? await reg.pushManager.getSubscription() : null; } catch { return null; }
}
const b64ToBytes = (b64) => { const pad = "=".repeat((4 - (b64.length % 4)) % 4); const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
// Asks permission and subscribes. Throws an Error with a plain message on denial.
export async function subscribePush(publicKey) {
  if (!pushSupported()) throw new Error("This browser does not support push notifications.");
  if (!publicKey) throw new Error("Push is not set up on the server yet.");
  const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications are blocked. Allow them in your browser or phone settings, then try again.");
  const reg = await noahRegistration();
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
  return sub.toJSON();
}
export async function unsubscribePush() {
  const sub = await getSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  try { await sub.unsubscribe(); } catch { /* already gone */ }
  return endpoint;
}
