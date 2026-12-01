"use strict";
// FINDFIX-UAT-001: the acceptance center is development-only and stays outside the production public asset bundle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { assertDevelopmentOnly, resolve, createCenter } = require("../scripts/uat-center");
const ROOT = path.resolve(__dirname, "..");

test("the center refuses anything but local development/test on loopback", () => {
  assert.throws(() => assertDevelopmentOnly({ NODE_ENV: "production" }), /development\/test only/);
  assert.throws(() => assertDevelopmentOnly({ NODE_ENV: "staging" }));
  assert.throws(() => assertDevelopmentOnly({ NODE_ENV: "development", HOST: "0.0.0.0" }), /loopback/);
  assert.doesNotThrow(() => assertDevelopmentOnly({ NODE_ENV: "development", HOST: "127.0.0.1" }));
  assert.doesNotThrow(() => assertDevelopmentOnly({}));
});

test("only acceptance/ pages and stored PNG screenshots are addressable; traversal, dotfiles, other roots and sources are not", () => {
  assert.ok(resolve("/").file.endsWith(path.join("acceptance", "index.html")));
  assert.ok(resolve("/evidence/r4/business/jobs.png").file.endsWith(path.join("docs", "evidence", "ui-001", "r4", "business", "jobs.png")));
  for (const bad of ["/../.env", "/%2e%2e/.env", "/evidence/../../../.env", "/evidence/r4/reports/r3-accessibility.json", "/.env", "/evidence/%2e%2e/x.png", "/a%00.html", "/..%5c.env"])
    assert.equal(resolve(bad), null, bad);
});

test("the center is read-only and serves hardened headers; the application never references it", async () => {
  const server = createCenter();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(base + "/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.equal((await fetch(base + "/", { method: "POST" })).status, 405);
    for (const p of ["/.env", "/server/app.js", "/scripts/uat-center.js", "/../server/app.js", "/evidence/r4/reports/r3-accessibility.json"]) assert.equal((await fetch(base + p)).status, 404, p);
  } finally { await new Promise((r) => server.close(r)); }
  // production asset bundle and server contain no trace of it
  for (const f of fs.readdirSync(path.join(ROOT, "public"))) assert.ok(!/accounts|acceptance/i.test(f), `public/${f}`);
  for (const f of ["server/app.js", "server/main.js", "server/config.js"]) assert.ok(!/acceptance|uat-center|accounts\.json/i.test(fs.readFileSync(path.join(ROOT, f), "utf8")), f);
  for (const f of fs.readdirSync(path.join(ROOT, "public")).filter((x) => /\.(js|html)$/.test(x))) assert.ok(!/Synthetic-password-123/.test(fs.readFileSync(path.join(ROOT, "public", f), "utf8")), `credential in public/${f}`);
});
