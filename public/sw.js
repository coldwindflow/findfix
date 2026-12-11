// Only the server's public static responses are eligible for the offline shell.
const PREFIX = "findfix-shell-";
const BUILD = "__FINDFIX_ASSET_PREFIX__";
const CACHE = PREFIX + BUILD.split("/").pop();
const SHELL = ["/index.html", "/styles.css", "/assets/findfix-logo.jpeg"].map(url => BUILD + url);
// Address pickers handle a failed geographical master explicitly; keep those reads on the normal request path.
const STATIC = /^\/(?:[\w.-]+\.(?:js|css|webmanifest)|assets\/[\w.-]+\.(?:jpeg|jpg|png|webp|svg))$/;
let generation = 0;
let pending = Promise.resolve();
function mutate(work) {
  pending = pending.catch(() => {}).then(work);
  return pending;
}
async function clearShell(keep) {
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== keep).map(key => caches.delete(key)));
}
function cacheable(response) {
  return response.ok && !response.redirected && response.type === "basic" &&
    response.headers.get("X-FindFix-Static") === "1" &&
    !/private|no-store/i.test(response.headers.get("Cache-Control") || "");
}
self.addEventListener("install", event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  for (const url of SHELL) {
    const response = await fetch(url, { credentials: "omit" });
    if (!cacheable(response)) throw new Error("Unavailable public shell asset");
    await cache.put(url, response);
  }
  await self.skipWaiting();
})()));
self.addEventListener("activate", event => event.waitUntil(clearShell(CACHE).then(() => self.clients.claim())));
self.addEventListener("message", event => {
  if (event.data === "activate-shell") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event.data !== "clear-caches") return;
  generation++;
  event.waitUntil(mutate(() => clearShell()));
});
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.search ||
      request.headers.has("Authorization")) return;
  if (request.mode === "navigate" && ["/", "/index.html"].includes(url.pathname)) {
    // Revalidate the shell on navigation. Only the matching immutable offline index can be used as fallback.
    event.respondWith(fetch(request, { cache: "reload" }).catch(async () =>
      (await caches.match(SHELL[0], { cacheName: CACHE })) || Response.error()));
    return;
  }
  if (!url.pathname.startsWith(BUILD + "/") || !STATIC.test(url.pathname.slice(BUILD.length))) return;
  const started = generation;
  const network = fetch(request);
  event.waitUntil(network.then(response => {
    if (!cacheable(response)) return;
    const copy = response.clone();
    return mutate(async () => {
      if (started === generation) await (await caches.open(CACHE)).put(request, copy);
    });
  }).catch(() => {}));
  event.respondWith(network.catch(async () => {
    const hit = await caches.match(request, { cacheName: CACHE });
    return hit || Response.error();
  }));
});
