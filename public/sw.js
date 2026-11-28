// M06 Phase C: installable-app support. The service worker caches ONLY static, same-origin assets so the app shell opens when the connection drops.
// It never caches or replays API requests (no offline writes, no stale business data) and it does no push or background location work.
const CACHE = "findfix-shell-v1";
const SHELL = ["/", "/styles.css", "/assets/findfix-logo.jpeg"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return; // the network decides for everything dynamic
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("/"))));
});
