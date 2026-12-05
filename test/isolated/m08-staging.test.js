"use strict";
// FINDFIX-M08 Workstream A + RC-002 review F1: secure staging configuration (fail closed), Secure session cookies over https, metrics guard,
// and Cloudflare Access enforcement in the application. Runs the real app with a staging configuration on a loopback port, sending what the tunnel forwards.
// Own process: the cookie mode is per process. The Access signing key is generated locally and injected (no network).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const { config } = require("../../server/config");
const { database } = require("../../server/db");
const { createApp } = require("../../server/app");
const hex = () => crypto.randomBytes(32).toString("hex");
const TEAM = "https://findfix-test.cloudflareaccess.com", AUD = hex();

test("staging configuration fails closed", () => {
  const ok = { NODE_ENV: "staging", FINDFIX_STAGING_SYNTHETIC_ONLY: "true", APP_ORIGIN: "https://staging.example.test", STAGING_TRUSTED_PROXY: "loopback", PORT: "3400", DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_staging", CONTEXT_SIGNING_KEY: hex(), TRACKING_LINK_KEY: hex(), CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };
  const s = config(ok);
  assert.deepEqual([s.mode, s.origin, s.secureCookies, s.trustProxy, s.noindex, s.host], ["staging", "https://staging.example.test", true, "loopback", true, "127.0.0.1"]);
  assert.deepEqual(s.access, { team: TEAM, aud: AUD, scope: "all" });
  assert.deepEqual([s.publicBeta, s.syntheticOnly], [false, true]);
  // Public Beta: explicit flag only; Access settings are still required (they guard the platform administration).
  const beta = config({ ...ok, FINDFIX_PUBLIC_BETA: "true" });
  assert.deepEqual([beta.mode, beta.publicBeta, beta.syntheticOnly, beta.secureCookies, beta.noindex, beta.access.scope], ["staging", true, true, true, true, "platform"]);
  assert.equal(config({ ...ok, FINDFIX_PUBLIC_BETA: "false" }).access.scope, "all");
  for (const bad of [{ FINDFIX_PUBLIC_BETA: "1" }, { FINDFIX_PUBLIC_BETA: "TRUE" }, { FINDFIX_PUBLIC_BETA: "true", CF_ACCESS_AUD: undefined }, { FINDFIX_PUBLIC_BETA: "true", FINDFIX_STAGING_SYNTHETIC_ONLY: undefined }])
    assert.throws(() => config({ ...ok, ...bad }), undefined, JSON.stringify(bad));
  for (const bad of [
    { NODE_ENV: "production" }, { FINDFIX_STAGING_SYNTHETIC_ONLY: undefined }, { FINDFIX_STAGING_SYNTHETIC_ONLY: "1" },
    { APP_ORIGIN: "http://staging.example.test" }, { APP_ORIGIN: "https://staging.example.test:8443" }, { APP_ORIGIN: "https://staging.example.test/app" },
    { APP_ORIGIN: "https://staging.example.test/" }, { APP_ORIGIN: "https://u:p@staging.example.test" }, { APP_ORIGIN: "https://localhost" }, { APP_ORIGIN: undefined },
    { APP_ORIGIN: "https://127.0.0.1" }, { APP_ORIGIN: "https://10.0.0.5" },
    { STAGING_TRUSTED_PROXY: undefined }, { STAGING_TRUSTED_PROXY: "0.0.0.0/0" }, { HOST: "0.0.0.0" },
    { DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_ui" }, { DATABASE_URL: "postgresql://u:p@10.0.0.5:5432/findfix_staging" },
    { MIGRATION_DATABASE_URL: "postgresql://o:p@127.0.0.1:55432/findfix_ui" },
    { TRACKING_LINK_KEY: undefined }, { TRACKING_LINK_KEY: ok.CONTEXT_SIGNING_KEY }, { CONTEXT_SIGNING_KEY: "short" },
    // F1: no restricted deployment without Access verification settings
    { CF_ACCESS_TEAM_DOMAIN: undefined }, { CF_ACCESS_TEAM_DOMAIN: "http://findfix-test.cloudflareaccess.com" }, { CF_ACCESS_TEAM_DOMAIN: "https://evil.example.com" },
    { CF_ACCESS_TEAM_DOMAIN: "https://findfix-test.cloudflareaccess.com/" }, { CF_ACCESS_AUD: undefined }, { CF_ACCESS_AUD: "abc" }, { CF_ACCESS_AUD: AUD.toUpperCase() },
  ])
    assert.throws(() => config({ ...ok, ...bad }), undefined, JSON.stringify(bad));
  // Development is unchanged: http loopback origin, no Secure, no proxy trust, no Access.
  const dev = config({ DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_x", CONTEXT_SIGNING_KEY: hex() });
  assert.deepEqual([dev.mode, dev.secureCookies, dev.trustProxy, dev.noindex, dev.access], ["development", false, false, false, undefined]);
  assert.throws(() => config({ DATABASE_URL: "postgresql://u:p@127.0.0.1:55432/findfix_x", CONTEXT_SIGNING_KEY: hex(), APP_ORIGIN: "https://example.org" }));
});

test("staging app: Access required, Secure session cookie, noindex, HSTS, robots, origin/host enforcement, metrics guard, proxy trust", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const KID = "test-kid-1";
  const jwt = (claims, { key = privateKey, kid = KID, alg = "RS256" } = {}) => {
    const head = Buffer.from(JSON.stringify({ alg, kid, typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${head}.${body}.${crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
  };
  const nowS = () => Math.floor(Date.now() / 1000);
  const good = () => jwt({ aud: [AUD], iss: TEAM, email: "founder@example.test", exp: nowS() + 600, iat: nowS(), nbf: nowS() - 5 });
  const local = config();
  const port = local.port + 7;
  const settings = { ...local, mode: "staging", port, origin: "https://staging.example.test", secureCookies: true, trustProxy: "loopback", noindex: true, access: { team: TEAM, aud: AUD } };
  const db = database(local.databaseUrl);
  const server = createApp(db, settings, { accessKeys: async (kid) => (kid === KID ? publicKey : null) }).listen(port, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const raw = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const q = http.request({ host: "127.0.0.1", port, method, path, headers: { Host: "staging.example.test", "Content-Type": "application/json", ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: t }));
    });
    q.on("error", reject); if (data) q.write(data); q.end();
  });
  // What the tunnel delivers: forwarded headers plus, when Access admitted the visitor, its signed assertion.
  const tunnel = (method, path, body, headers = {}, token = good()) =>
    raw(method, path, body, { "X-Forwarded-For": "198.51.100.7", "X-Forwarded-Proto": "https", "Cf-Connecting-Ip": "198.51.100.7", ...(token ? { "Cf-Access-Jwt-Assertion": token } : {}), ...headers });
  try {
    // F1: without a valid Access assertion nothing reaches the application (pages, API, registration, login).
    const refused = [
      ["no token", null],
      ["garbage", "abc.def.ghi"],
      ["wrong signing key", jwt({ aud: [AUD], iss: TEAM, exp: nowS() + 600 }, { key: other.privateKey })],
      ["unknown kid", jwt({ aud: [AUD], iss: TEAM, exp: nowS() + 600 }, { kid: "other" })],
      ["wrong audience", jwt({ aud: [hex()], iss: TEAM, exp: nowS() + 600 })],
      ["wrong issuer", jwt({ aud: [AUD], iss: "https://evil.cloudflareaccess.com", exp: nowS() + 600 })],
      ["expired", jwt({ aud: [AUD], iss: TEAM, exp: nowS() - 3600 })],
      ["not yet valid", jwt({ aud: [AUD], iss: TEAM, exp: nowS() + 7200, nbf: nowS() + 3600 })],
      ["no expiry", jwt({ aud: [AUD], iss: TEAM })],
      ["alg none", (() => { const h = Buffer.from(JSON.stringify({ alg: "none", kid: KID })).toString("base64url"); return `${h}.${Buffer.from(JSON.stringify({ aud: [AUD], iss: TEAM, exp: nowS() + 600 })).toString("base64url")}.`; })()],
    ];
    for (const [label, token] of refused) {
      for (const [m, p, b] of [["GET", "/", undefined], ["GET", "/api/session", undefined], ["POST", "/api/register", { email: "x@example.test", password: "Synthetic-password-123", name: "x", tenant_name: "x", slug: "x-" + hex().slice(0, 6) }]]) {
        const r = await tunnel(m, p, b, { Origin: "https://staging.example.test" }, token);
        assert.deepEqual([r.status, r.text.includes("ACCESS_REQUIRED")], [403, true], `${label}: ${m} ${p}`);
      }
    }
    // A forwarded request is never treated as local, even if it claims to be.
    assert.equal((await raw("GET", "/api/session", undefined, { "Cf-Ray": "abc" })).status, 403);
    // With a valid assertion the application behaves normally.
    assert.equal((await tunnel("GET", "/api/session")).status, 401, "reaches application authentication");
    const slug = `m08-stg-${crypto.randomBytes(4).toString("hex")}`;
    const reg = await tunnel("POST", "/api/register", { email: `${slug}@example.test`, password: "Synthetic-password-123", name: "Synthetic owner", tenant_name: "Staging synthetic", slug }, { Origin: "https://staging.example.test" });
    assert.equal(reg.status, 201, reg.text);
    const cookie = [].concat(reg.headers["set-cookie"])[0];
    assert.match(cookie, /^ff_session=[^;]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=\d+$/);
    assert.equal(reg.headers["x-robots-tag"], "noindex, nofollow");
    assert.match(reg.headers["strict-transport-security"], /max-age=\d+/);
    const robots = await raw("GET", "/robots.txt");
    assert.equal(robots.status, 200);
    assert.match(robots.text, /Disallow: \//);
    // The http origin and a foreign Host are refused (no downgrade, no host confusion), even with a valid assertion.
    assert.equal((await tunnel("POST", "/api/login", { email: "x@example.test", password: "x" }, { Origin: "http://staging.example.test" })).status, 403);
    assert.equal((await tunnel("GET", "/api/health", undefined, { Host: "evil.example.test" })).status, 403);
    // Logout clears the session with a Secure cookie as well.
    const sid = cookie.split(";")[0], csrf = JSON.parse(reg.text).csrf_token;
    const out = await tunnel("POST", "/api/logout", {}, { Origin: "https://staging.example.test", Cookie: sid, "X-CSRF-Token": csrf });
    assert.ok([200, 201, 204].includes(out.status), out.text);
    assert.match([].concat(out.headers["set-cookie"])[0], /; Secure;.*Max-Age=0$/);
    // Metrics stay unreachable through the tunnel, even for an Access-authenticated visitor; operator probes on this host still work.
    for (const h of [{ "X-Forwarded-For": "198.51.100.7" }, { "Cf-Connecting-Ip": "198.51.100.7" }, { Forwarded: "for=198.51.100.7" }, { "X-Real-Ip": "198.51.100.7" }, { "Cf-Ray": "x" }, { "Cdn-Loop": "cloudflare" }])
      assert.equal((await raw("GET", "/api/metrics", undefined, { ...h, "Cf-Access-Jwt-Assertion": good() })).status, 404, JSON.stringify(h));
    assert.equal((await raw("GET", "/api/metrics")).status, 200);
    assert.equal((await raw("GET", "/api/ready")).status, 200);
    assert.equal((await raw("GET", "/api/health")).status, 200);
    // Review N1: a direct same-host request WITHOUT Access gets only the probes; the application itself still needs Access (other local services, SSRF, a bare proxy).
    for (const [m, p, b] of [["GET", "/", undefined], ["GET", "/app.js", undefined], ["GET", "/api/session", undefined], ["POST", "/api/register", { email: "l@example.test", password: "Synthetic-password-123", name: "l", tenant_name: "l", slug: "l-" + hex().slice(0, 6) }], ["POST", "/api/ready", {}]]) {
      const r = await raw(m, p, b, { Origin: "https://staging.example.test" });
      assert.equal(r.status, 403, `direct-local ${m} ${p}`);
    }
    // Rate-limit identity: X-Forwarded-For is honoured only because the peer is loopback (trust proxy "loopback").
    const app = createApp(db, settings, { accessKeys: async () => null });
    assert.equal(app.get("trust proxy fn")("127.0.0.1", 0), true);
    assert.equal(app.get("trust proxy fn")("203.0.113.9", 0), false);
  } finally {
    await new Promise((r) => server.close(r));
    await db.pool.end();
  }
});

test("Access key store fails closed when the team keys cannot be loaded", async () => {
  const { verifier, keyStore } = require("../../server/access");
  const down = keyStore(TEAM, async () => { throw new Error("offline"); });
  const v = verifier({ team: TEAM, aud: AUD, getKeys: down });
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const h = Buffer.from(JSON.stringify({ alg: "RS256", kid: "k" })).toString("base64url"), b = Buffer.from(JSON.stringify({ aud: [AUD], iss: TEAM, exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
  assert.equal(await v(`${h}.${b}.${crypto.sign("RSA-SHA256", Buffer.from(`${h}.${b}`), privateKey).toString("base64url")}`), false);
  // A real key set served by the team endpoint is used (JWK format), and requested at <team>/cdn-cgi/access/certs.
  const kp = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  let asked = null;
  const up = keyStore(TEAM, async (url) => { asked = url; return { ok: true, json: async () => ({ keys: [{ ...kp.publicKey.export({ format: "jwk" }), kid: "k" }] }) }; });
  const v2 = verifier({ team: TEAM, aud: AUD, getKeys: up });
  assert.equal(await v2(`${h}.${b}.${crypto.sign("RSA-SHA256", Buffer.from(`${h}.${b}`), kp.privateKey).toString("base64url")}`), true);
  assert.equal(asked, `${TEAM}/cdn-cgi/access/certs`);
  // Review N2: concurrent first loads share one fetch, and a failing endpoint is retried at most every 5 s.
  let calls = 0;
  const slowDown = keyStore(TEAM, async () => { calls++; await new Promise((r) => setTimeout(r, 200)); throw new Error("offline"); });
  const v3 = verifier({ team: TEAM, aud: AUD, getKeys: slowDown });
  const tok = `${h}.${b}.${crypto.sign("RSA-SHA256", Buffer.from(`${h}.${b}`), privateKey).toString("base64url")}`;
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5].map(() => v3(tok))), [false, false, false, false, false]);
  for (let i = 0; i < 5; i++) assert.equal(await v3(tok), false);
  assert.equal(calls, 1, "one shared fetch, then throttled");
});

test("public beta app: open pages and tenant API with FindFix authentication, platform administration behind Access, readiness local only, synthetic-only sign-ups", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const KID = "beta-kid";
  const nowS = () => Math.floor(Date.now() / 1000);
  const jwt = (claims) => {
    const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: KID, typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${head}.${body}.${crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
  };
  const good = () => jwt({ aud: [AUD], iss: TEAM, email: "founder@example.test", exp: nowS() + 600, iat: nowS(), nbf: nowS() - 5 });
  const local = config();
  const port = local.port + 8;
  const ORIGIN = "https://beta.example.test";
  const settings = { ...local, mode: "staging", port, origin: ORIGIN, secureCookies: true, trustProxy: "loopback", noindex: true, syntheticOnly: true, publicBeta: true, access: { team: TEAM, aud: AUD, scope: "platform" } };
  const db = database(local.databaseUrl);
  const server = createApp(db, settings, { accessKeys: async (kid) => (kid === KID ? publicKey : null) }).listen(port, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const raw = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const q = http.request({ host: "127.0.0.1", port, method, path, headers: { Host: "beta.example.test", "Content-Type": "application/json", ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: t }));
    });
    q.on("error", reject); if (data) q.write(data); q.end();
  });
  // A public visitor through the tunnel: forwarded headers, NO Access assertion.
  const visitor = (method, path, body, headers = {}) => raw(method, path, body, { "X-Forwarded-For": "198.51.100.9", "X-Forwarded-Proto": "https", "Cf-Connecting-Ip": "198.51.100.9", "Cf-Ray": "beta", Origin: ORIGIN, ...headers });
  const tag = crypto.randomBytes(4).toString("hex");
  const reg = (email, slug) => visitor("POST", "/api/register", { email, password: "Synthetic-password-123", name: "Beta owner", tenant_name: "Beta synthetic", slug });
  try {
    // Open: the application page and the tenant API (FindFix authentication decides from here on).
    const home = await visitor("GET", "/");
    assert.equal(home.status, 200);
    assert.match(home.text, /<html/i);
    assert.equal(home.headers["x-robots-tag"], "noindex, nofollow");
    assert.equal((await visitor("GET", "/api/session")).status, 401, "reaches FindFix authentication without Access");
    assert.equal((await visitor("POST", "/api/login", { email: "nobody@example.test", password: "x".repeat(16) })).status, 401);
    // No account for a real person: every account-creation route, every path spelling, refuses a non-synthetic address and stores nothing.
    for (const [p, b] of [
      ["/api/register", { email: `real-${tag}@gmail.com`, password: "Synthetic-password-123", name: "x", tenant_name: "x", slug: `real-${tag}` }],
      ["/API/Register", { email: `real-${tag}@gmail.com`, password: "Synthetic-password-123", name: "x", tenant_name: "x", slug: `real2-${tag}` }],
      ["/api/register/", { email: `real-${tag}@gmail.com`, password: "Synthetic-password-123", name: "x", tenant_name: "x", slug: `real3-${tag}` }],
      ["/api/register", { email: ` Real-${tag}@Example.Test.evil.com`, password: "Synthetic-password-123", name: "x", tenant_name: "x", slug: `real4-${tag}` }],
      ["/api/register", { password: "Synthetic-password-123", name: "x", tenant_name: "x", slug: `real5-${tag}` }],
      ["/api/network/register", { email: `real-${tag}@gmail.com`, password: "Synthetic-password-123", name: "x", role: "provider" }],
      ["/api/storefront/any-shop/signup", { email: `real-${tag}@gmail.com`, password: "Synthetic-password-123", name: "x" }],
    ]) {
      const r = await visitor("POST", p, b);
      assert.deepEqual([r.status, r.text.includes("REAL_DATA_NOT_APPROVED")], [403, true], `${p} ${JSON.stringify(b.email)}`);
    }
    assert.equal((await db.pool.query("SELECT count(*)::int n FROM users WHERE email ILIKE $1", [`%real%${tag}%`])).rows[0].n, 0, "nothing stored");
    // A synthetic account works end to end with Secure cookies; its owner cannot invite a real person.
    const ok = await reg(`beta-${tag}@example.test`, `beta-${tag}`);
    assert.equal(ok.status, 201, ok.text);
    const cookie = [].concat(ok.headers["set-cookie"])[0];
    assert.match(cookie, /; HttpOnly; Secure; SameSite=Strict;/);
    const owner = { Cookie: cookie.split(";")[0], "X-CSRF-Token": JSON.parse(ok.text).csrf_token };
    const realInvite = await visitor("POST", "/api/invitations", { email: `friend-${tag}@gmail.com`, role: "technician" }, owner);
    assert.deepEqual([realInvite.status, realInvite.text.includes("REAL_DATA_NOT_APPROVED")], [403, true]);
    assert.equal((await visitor("POST", "/api/invitations", { email: `tech-${tag}@example.test`, role: "technician" }, owner)).status, 201);
    assert.equal((await visitor("GET", "/api/session", undefined, owner)).status, 200);
    // CSRF and origin protections are unchanged.
    assert.equal((await visitor("POST", "/api/invitations", { email: `t2-${tag}@example.test`, role: "technician" }, { Cookie: owner.Cookie })).status, 403, "no CSRF token");
    assert.equal((await visitor("POST", "/api/register", { email: `o-${tag}@example.test` }, { Origin: "https://evil.example" })).status, 403, "foreign origin");
    // Platform administration: Access required for every spelling of its paths, from the tunnel and from this host alike.
    for (const [m, p] of [["GET", "/platform.html"], ["GET", "/PLATFORM.HTML"], ["GET", "/api/platform"], ["GET", "/api/platform/settings"], ["GET", "/API/Platform/settings"],
      ["GET", "/api/platform/settings/"], ["GET", "//api/platform/settings"], ["GET", "/api/%70latform/settings"], ["GET", "/api/platform/%E0%A4%A"], ["POST", "/api/platform/login"]]) {
      const r = await visitor(m, p, m === "POST" ? { email: "a@example.test", password: "x".repeat(16) } : undefined);
      assert.deepEqual([r.status, r.text.includes("ACCESS_REQUIRED")], [403, true], `visitor ${m} ${p}`);
      const l = await raw(m, p, m === "POST" ? { email: "a@example.test", password: "x".repeat(16) } : undefined, { Origin: ORIGIN });
      assert.equal(l.status, 403, `direct-local ${m} ${p}`);
    }
    // A tenant session is not a platform session, even when Access admits the visitor.
    assert.equal((await visitor("GET", "/api/platform/settings", undefined, { ...owner, "Cf-Access-Jwt-Assertion": good() })).status, 401);
    assert.equal((await visitor("GET", "/platform.html", undefined, { "Cf-Access-Jwt-Assertion": good() })).status, 200);
    // Internal state stays on this host: readiness and metrics are not served through the tunnel; liveness is public.
    for (const p of ["/api/ready", "/api/ready/", "/API/READY", "/api/metrics"]) assert.equal((await visitor("GET", p)).status, 404, p);
    assert.deepEqual(JSON.parse((await visitor("GET", "/api/health")).text), { status: "ok" });
    assert.equal((await raw("GET", "/api/ready")).status, 200, "operator probe on this host");
    assert.equal((await raw("GET", "/api/metrics")).status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    await db.pool.end();
  }
});
