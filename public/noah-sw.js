// Noah Monitoring service worker. Scope "/noah" only (never Midnite's own worker). Push and notification clicks only:
// nothing is cached, no fetch handler, so app and API responses are never served stale.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : "" }; }
  const title = d.title || "Noah Monitoring";
  event.waitUntil(self.registration.showNotification(title, {
    body: d.body || "", tag: d.tag || "noah", icon: "/noah-icon-192.png", badge: "/noah-icon-192.png", data: { url: d.url || "/noah" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/noah", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) { if (c.url.startsWith(self.location.origin + "/noah") && "focus" in c) return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
