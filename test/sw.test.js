"use strict";
// M07 Phase D: the service worker's logic, executed in a sandbox with fake caches: allowlist-only caching, API bypass, no caching of non-GET or cross-origin requests,
// old-cache cleanup on update, full clear on logout, offline fallback to the static shell only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const build = "/build/fixture";
const path = require("node:path");

function load() {
  const stores = new Map(), listeners = {};
  const key = r => new URL(typeof r === "string" ? r : r.url, "https://app.test").href;
  const open = async (name) => { if (!stores.has(name)) stores.set(name, new Map()); const s = stores.get(name); return { addAll: async (urls) => urls.forEach((u) => s.set(new URL(u, "https://app.test").href, "shell")), put: async (req, res) => s.set(key(req), res), keys: async () => [...s.keys()], match: async (r) => s.get(typeof r === "string" ? new URL(r, "https://app.test").href : r.url) }; };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (k) => stores.delete(k), match: async (r, { cacheName } = {}) => { for (const s of cacheName ? [stores.get(cacheName)].filter(Boolean) : stores.values()) { const k = typeof r === "string" ? new URL(r, "https://app.test").href : r.url; if (s.has(k)) return s.get(k); } return undefined; } };
  let network = async (input) => ({ ok: true, redirected: false, type: "basic", headers: new Headers({ "X-FindFix-Static": "1", "Cache-Control": "public" }), clone() { return this; }, tag: typeof input === "string" ? "shell" : "network" });
  const self = { location: { origin: "https://app.test" }, addEventListener: (t, fn) => (listeners[t] = fn), skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const ctx = vm.createContext({ self, caches, URL, Response, fetch: (...a) => network(...a) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/sw.js"), "utf8").replace("__FINDFIX_ASSET_PREFIX__", build), ctx);
  const event = (extra) => { const waits = []; return { ...extra, waits, waitUntil: (p) => waits.push(p), respondWith: (p) => { event.last = p; } }; };
  return { stores, listeners, setNetwork: (fn) => (network = fn), event, caches };
}
const req = (url, method = "GET") => ({ url, method, headers: new Headers(), mode: "same-origin" });

test("install caches only the shell; update removes older cache versions", async () => {
  const sw = load();
  sw.stores.set("findfix-shell-v1", new Map([["https://app.test/old", "x"]]));
  const install = sw.event({}); sw.listeners.install(install); await Promise.all(install.waits);
  assert.deepEqual([...sw.stores.get("findfix-shell-fixture").keys()].sort(), ["https://app.test/build/fixture/assets/findfix-logo.jpeg", "https://app.test/build/fixture/index.html", "https://app.test/build/fixture/styles.css"]);
  const activate = sw.event({}); sw.listeners.activate(activate); await Promise.all(activate.waits);
  assert.deepEqual([...sw.stores.keys()], ["findfix-shell-fixture"], "the previous version's cache is deleted when the new worker activates");
});

test("private and dynamic requests are never intercepted or cached", async () => {
  const sw = load();
  let handled = 0;
  for (const r of [req("https://app.test/build/fixture/styles.css?reference=fixture"), { ...req("https://app.test/build/fixture/app.js"), headers: new Headers({ Authorization: "fixture" }) }, req("https://app.test/build/previous/app.js"), req("https://app.test/build/fixture/platform.html"), req("https://app.test/build/fixture/geo/th-areas.json"), req("https://app.test/api/jobs"), req("https://app.test/api/customers/123"), req("https://app.test/api/public/tracking"), req("https://other.test/app.js"), req("https://app.test/build/fixture/app.js", "POST"), req("https://app.test/some/deep/path"), req("https://app.test/track.html#t=SECRETTOKEN".replace("#t=SECRETTOKEN", "") + "/x")]) {
    const e = sw.event({ request: r }); delete sw.event.last; sw.listeners.fetch(e);
    if (sw.event.last) handled++;
  }
  assert.equal(handled, 0, "the worker does not touch API, cross-origin, non-GET or non-allowlisted requests");
  assert.equal(sw.stores.size, 0);
});

test("static allowlisted files are cached after a successful fetch; offline falls back to the cached copy or the shell, never to API data", async () => {
  const sw = load();
  const install = sw.event({}); sw.listeners.install(install); await Promise.all(install.waits);
  const e1 = sw.event({ request: req("https://app.test/build/fixture/app.js") }); sw.listeners.fetch(e1);
  assert.equal((await sw.event.last).tag, "network");
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(sw.stores.get("findfix-shell-fixture").has("https://app.test/build/fixture/app.js"));
  sw.setNetwork(async () => { throw new Error("offline"); });
  const e2 = sw.event({ request: req("https://app.test/build/fixture/app.js") }); sw.listeners.fetch(e2);
  assert.ok(await sw.event.last, "a cached static file is served offline");
  const e3 = sw.event({ request: req("https://app.test/build/fixture/jobs.js") }); sw.listeners.fetch(e3);
  assert.equal((await sw.event.last).type, "error", "a missing script fails offline");
  const nav = sw.event({ request: { ...req("https://app.test/"), mode: "navigate" } });
  sw.listeners.fetch(nav);
  assert.equal((await sw.event.last).tag, "shell", "a document navigation can use the offline shell");
  const e4 = sw.event({ request: req("https://app.test/api/jobs") }); delete sw.event.last; sw.listeners.fetch(e4);
  assert.equal(sw.event.last, undefined, "API calls fail offline instead of being answered from a cache");
});

test("a failed response is not cached, and logout clears the FindFix cache", async () => {
  const sw = load();
  const install = sw.event({}); sw.listeners.install(install); await Promise.all(install.waits);
  sw.setNetwork(async () => ({ ok: false, clone() { return this; } }));
  const e = sw.event({ request: req("https://app.test/build/fixture/styles.css") }); sw.listeners.fetch(e); await sw.event.last;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sw.stores.get("findfix-shell-fixture").get("https://app.test/build/fixture/styles.css").tag, "shell", "an error response did not overwrite the cached copy");
  sw.stores.set("sibling-app", new Map());
  const m = sw.event({ data: "clear-caches" }); sw.listeners.message(m); await Promise.all(m.waits);
  assert.deepEqual([...sw.stores.keys()], ["sibling-app"], "logout removed the entire FindFix cache and preserved the sibling app");
  const ignored = sw.event({ data: "other" }); sw.listeners.message(ignored); assert.equal(ignored.waits.length, 0);
});

test("private static responses and network reads started before logout leave no cache", async () => {
  const sw = load();
  for (const headers of [new Headers({ "Cache-Control": "private", "X-FindFix-Static": "1" }), new Headers({ "Cache-Control": "no-store", "X-FindFix-Static": "1" }), new Headers()]) {
    sw.setNetwork(async () => ({ ok: true, type: "basic", headers }));
    const read = sw.event({ request: req("https://app.test/build/fixture/app.js") });
    sw.listeners.fetch(read);
    await Promise.all(read.waits);
    assert.equal(sw.stores.size, 0);
  }
  let finish;
  sw.setNetwork(() => new Promise(resolve => { finish = resolve; }));
  const read = sw.event({ request: req("https://app.test/build/fixture/app.js") });
  sw.listeners.fetch(read);
  const clear = sw.event({ data: "clear-caches" });
  sw.listeners.message(clear);
  await Promise.all(clear.waits);
  finish({ ok: true, type: "basic", headers: new Headers({ "X-FindFix-Static": "1" }), clone() { return this; } });
  await Promise.all(read.waits);
  assert.equal(sw.stores.size, 0);
});
