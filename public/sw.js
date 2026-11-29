// Installable-app support (M06, hardened in M07). The service worker caches ONLY an allowlist of static, same-origin files so the app shell opens when the connection drops.
// It never caches or replays API requests (no private data, no offline writes: a failed request simply fails and the app says so), and it clears everything on logout. No push, no background location.
const CACHE = "findfix-shell-v2";
const SHELL = ["/", "/styles.css", "/assets/findfix-logo.jpeg"];
const STATIC = /^\/(?:$|[A-Za-z0-9._-]+\.(?:js|css|html|webmanifest)$|assets\/[A-Za-z0-9._-]+\.(?:jpeg|jpg|png|webp)$)/;
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// The page asks for a full clear when a user logs out, so nothing from one session lingers for the next person on the same device.
self.addEventListener("message", (e) => { if (e.data === "clear-caches") e.waitUntil(caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))); });
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || !STATIC.test(url.pathname)) return; // the network decides for everything dynamic
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("/"))));
});
