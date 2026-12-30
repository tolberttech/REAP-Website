/* Keeps the portal's screens on the phone so it opens without internet. Records are never stored here. */
const CACHE = "reap-portal-v4", SHELL = ["./", "portal.css", "core.js", "views.js", "app.js", "manifest.webmanifest", "icon-192.png", "guide.html", "forms.html"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url); if (e.request.method !== "GET" || u.origin !== location.origin || !u.pathname.startsWith("/portal/") || u.pathname.startsWith("/portal/api")) return;
  // Newest version when online; the saved copy when the connection is missing or very slow.
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), key = e.request.mode === "navigate" && !/\.html$/.test(u.pathname) ? "./" : e.request, saved = await cache.match(key, { ignoreSearch: true });
    const fresh = fetch(e.request).then((r) => { if (r.ok) cache.put(key, r.clone()); return r; });
    if (!saved) return fresh; fresh.catch(() => {});
    return Promise.race([fresh, new Promise((_, no) => setTimeout(no, 3000))]).catch(() => saved);
  })());
});
