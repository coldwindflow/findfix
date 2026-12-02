"use strict";
// FINDFIX-M08 Workstream A: secure staging configuration (fail closed) and SEC-FINAL-001 P2-2 (Secure session cookies over https).
// Runs the real app with a staging configuration on a loopback port, sending the Host/Origin a TLS proxy would forward. Own process: the cookie mode is per process.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const { config } = require("../../server/config");
const { database } = require("../../server/db");
const { createApp } = require("../../server/app");
const hex = () => crypto.randomBytes(32).toString("hex");

test("staging configuration fails closed", () => {
  const ok = { NODE_ENV: "staging", FINDFIX_STAGING_SYNTHETIC_ONLY: "true", APP_ORIGIN: "https://staging.example.test", STAGING_TRUSTED_PROXY: "loopback", PORT: "3400", DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_staging", CONTEXT_SIGNING_KEY: hex(), TRACKING_LINK_KEY: hex() };
  const s = config(ok);
  assert.deepEqual([s.mode, s.origin, s.secureCookies, s.trustProxy, s.noindex, s.host], ["staging", "https://staging.example.test", true, "loopback", true, "127.0.0.1"]);
  for (const bad of [
    { NODE_ENV: "production" }, { FINDFIX_STAGING_SYNTHETIC_ONLY: undefined }, { FINDFIX_STAGING_SYNTHETIC_ONLY: "1" },
    { APP_ORIGIN: "http://staging.example.test" }, { APP_ORIGIN: "https://staging.example.test:8443" }, { APP_ORIGIN: "https://staging.example.test/app" },
    { APP_ORIGIN: "https://staging.example.test/" }, { APP_ORIGIN: "https://u:p@staging.example.test" }, { APP_ORIGIN: "https://localhost" }, { APP_ORIGIN: undefined },
    { STAGING_TRUSTED_PROXY: undefined }, { STAGING_TRUSTED_PROXY: "0.0.0.0/0" }, { HOST: "0.0.0.0" },
    { DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_ui" }, { DATABASE_URL: "postgresql://u:p@10.0.0.5:5432/findfix_staging" },
    { MIGRATION_DATABASE_URL: "postgresql://o:p@127.0.0.1:55432/findfix_ui" },
    { TRACKING_LINK_KEY: undefined }, { TRACKING_LINK_KEY: ok.CONTEXT_SIGNING_KEY }, { CONTEXT_SIGNING_KEY: "short" },
  ])
    assert.throws(() => config({ ...ok, ...bad }), undefined, JSON.stringify(bad));
  // Development is unchanged: http loopback origin, no Secure, no proxy trust.
  const dev = config({ DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_x", CONTEXT_SIGNING_KEY: hex() });
  assert.deepEqual([dev.mode, dev.secureCookies, dev.trustProxy, dev.noindex], ["development", false, false, false]);
  assert.throws(() => config({ DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_x", CONTEXT_SIGNING_KEY: hex(), APP_ORIGIN: "https://example.org" }));
});

test("staging app: Secure session cookie, noindex, HSTS, robots, origin/host enforcement, client IP from loopback proxy only", async () => {
  const local = config();
  const port = local.port + 7;
  const settings = { ...local, mode: "staging", port, origin: "https://staging.example.test", secureCookies: true, trustProxy: "loopback", noindex: true };
  const db = database(local.databaseUrl);
  const server = createApp(db, settings).listen(port, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const call = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const q = http.request({ host: "127.0.0.1", port, method, path, headers: { Host: "staging.example.test", "Content-Type": "application/json", ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: t }));
    });
    q.on("error", reject); if (data) q.write(data); q.end();
  });
  try {
    const slug = `m08-stg-${crypto.randomBytes(4).toString("hex")}`;
    const reg = await call("POST", "/api/register", { email: `${slug}@example.test`, password: "Synthetic-password-123", name: "Synthetic owner", tenant_name: "Staging synthetic", slug }, { Origin: "https://staging.example.test", "X-Forwarded-For": "198.51.100.7", "X-Forwarded-Proto": "https" });
    assert.equal(reg.status, 201, reg.text);
    const cookie = [].concat(reg.headers["set-cookie"])[0];
    assert.match(cookie, /^ff_session=[^;]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=\d+$/);
    assert.equal(reg.headers["x-robots-tag"], "noindex, nofollow");
    assert.match(reg.headers["strict-transport-security"], /max-age=\d+/);
    const robots = await call("GET", "/robots.txt");
    assert.equal(robots.status, 200);
    assert.match(robots.text, /Disallow: \//);
    // The http origin and a foreign Host are refused (no downgrade, no host confusion).
    assert.equal((await call("POST", "/api/login", { email: "x@example.test", password: "x" }, { Origin: "http://staging.example.test" })).status, 403);
    assert.equal((await call("GET", "/api/health", undefined, { Host: "evil.example.test" })).status, 403);
    // Logout clears the session with a Secure cookie as well.
    const sid = cookie.split(";")[0], csrf = JSON.parse(reg.text).csrf_token;
    const out = await call("POST", "/api/logout", {}, { Origin: "https://staging.example.test", Cookie: sid, "X-CSRF-Token": csrf });
    assert.ok([200, 201, 204].includes(out.status), out.text);
    assert.match([].concat(out.headers["set-cookie"])[0], /; Secure;.*Max-Age=0$/);
    // RC-002: metrics stay unreachable through the proxy/tunnel (forwarded requests also arrive from loopback); a same-host scraper still reads them.
    for (const h of [{ "X-Forwarded-For": "198.51.100.7" }, { "Cf-Connecting-Ip": "198.51.100.7" }, { Forwarded: "for=198.51.100.7" }, { "X-Real-Ip": "198.51.100.7" }])
      assert.equal((await call("GET", "/api/metrics", undefined, h)).status, 404, JSON.stringify(h));
    assert.equal((await call("GET", "/api/metrics")).status, 200);
    // Rate-limit identity: X-Forwarded-For is honoured only because the peer is loopback (trust proxy "loopback"); each forwarded client has its own bucket.
    const app = createApp(db, settings);
    assert.equal(app.get("trust proxy fn")("127.0.0.1", 0), true);
    assert.equal(app.get("trust proxy fn")("203.0.113.9", 0), false);
  } finally {
    await new Promise((r) => server.close(r));
    await db.pool.end();
  }
});
