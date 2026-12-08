"use strict";
// SYS-03: the central pre-registration lists stay in step with the platform sources, and the N0 edge serves its page from an exact allowlist only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const catalog = require("../server/preregistration-catalog");
const { createN0App } = require("../server/n0");
const { SITE_PATHS } = require("../server/n0-site");

test("services are platform taxonomy keys and provinces are the national area master", () => {
  const taxonomy = fs.readFileSync("public/service-taxonomy.js", "utf8");
  const keys = new Set([...taxonomy.matchAll(/\{ key: "([a-z-]+)"/g)].map((m) => m[1]));
  for (const s of catalog.SERVICES) assert.ok(keys.has(s.code), `${s.code} is a taxonomy key`);
  assert.equal(new Set(catalog.SERVICES.map((s) => s.code)).size, catalog.SERVICES.length);
  assert.equal(catalog.PROVINCES.length, 77);
  assert.ok(catalog.PROVINCES.some((p) => p.code === "10" && p.name === "กรุงเทพมหานคร"));
});

test("normalisers accept the code or the Thai province name, never free text", () => {
  assert.equal(catalog.province("10"), "กรุงเทพมหานคร");
  assert.equal(catalog.province("เชียงใหม่"), "เชียงใหม่");
  assert.equal(catalog.province(""), null);
  assert.equal(catalog.province(undefined), null);
  assert.equal(catalog.province("Atlantis"), undefined);
  assert.equal(catalog.province("10; DROP TABLE"), undefined);
  assert.equal(catalog.service("aircon"), "aircon");
  assert.equal(catalog.service(null), null);
  assert.equal(catalog.service("แอร์ ตามใจ"), undefined);
  assert.equal(catalog.serviceName("plumbing"), "ประปาและสุขภัณฑ์");
});

test("the N0 edge serves only its own page files, read-only, with a strict CSP; everything else stays 404", async () => {
  const cfg = { origin: "http://127.0.0.1:0", trustProxy: false };
  const server = await new Promise((r) => { const s = http.createServer(createN0App({}, cfg)); s.listen(0, "127.0.0.1", () => r(s)); });
  cfg.origin = `http://127.0.0.1:${server.address().port}`;
  const get = (p, headers = {}, method = "GET") => fetch(cfg.origin + p, { method, headers, redirect: "manual" });
  try {
    for (const p of SITE_PATHS) {
      const r = await get(p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    }
    const page = await get("/join.html");
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.doesNotMatch(page.headers.get("content-security-policy"), /unsafe-inline|unsafe-eval|\*/);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.equal((await get("/n0-register.js")).headers.get("content-type").split(";")[0], "text/javascript");
    const etag = page.headers.get("etag");
    assert.equal((await get("/join.html", { "If-None-Match": etag })).status, 304);
    assert.equal((await get("/join.html", {}, "HEAD")).status, 200);
    const html = await (await get("/")).text();
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html) && !/\sstyle=|\son[a-z]+=/.test(html), "no inline script, style or handler");
    for (const p of ["/index.html", "/app.js", "/platform.html", "/marketplace.html", "/api/health", "/server/n0.js", "/package.json", "/.env", "/join.html/", "/JOIN.html", "/assets/", "/assets/../package.json", "/assets/%2e%2e/package.json", "/%2e%2e/package.json", "/join.html%00", "/geo/th-areas.json", "/sw.js"]) {
      const r = await get(p);
      assert.ok([404, 400].includes(r.status), `${p} -> ${r.status}`);
    }
    const post = await fetch(cfg.origin + "/join.html", { method: "POST", headers: { Origin: cfg.origin, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(post.status, 404);
  } finally { await new Promise((r) => server.close(r)); }
});
