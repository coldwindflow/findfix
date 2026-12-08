"use strict";
// FINDFIX-N0-CORE-001: production configuration fails closed; the e-mail OTP adapter never leaks the code, the address or the secret.
const test = require("node:test");
const assert = require("node:assert/strict");
const { n0Config, proxyEntry } = require("../server/n0-config");
const { createEmailOtpAdapter, describe, registerConfiguredOtp } = require("../server/otp-email");
const { otp } = require("../server/integrations");
const { clientKey } = require("../server/acquisition");
const { generateKeyPair } = require("../server/n0-ledger");
const K1 = generateKeyPair(), K2 = generateKeyPair();

const HEX = "a".repeat(64), HEX2 = "b".repeat(64), HEX3 = "c".repeat(64), HEX4 = "d".repeat(64), HEX5 = "e".repeat(64);
const good = { NODE_ENV: "production", N0_PUBLIC_ORIGIN: "https://example.com", N0_LISTEN_PORT: "3300", N0_TRUSTED_PROXIES: "127.0.0.1", DATABASE_URL: "postgresql://findfix_app:pw@db.internal:5432/findfix_n0_prod?sslmode=require", N0_DATABASE_NAME: "findfix_n0_prod", N0_IDENTITY_ID: "11111111-1111-4111-8111-111111111111", N0_LEDGER_VERIFY_KEYS: `LEDGER01=${K1.pub}`, N0_LEDGER_SIGNING_KEYS: `LEDGER01=${K1.seed}`, N0_LEDGER_DIR: "/var/lib/findfix-n0/ledger", N0_CHECKPOINT_DIR: "/srv/n0-checkpoint", N0_LEDGER_MIRROR_DIR: "/mnt/worm/n0-ledger", CONTEXT_SIGNING_KEY: HEX, TRACKING_LINK_KEY: HEX2, N0_EDGE_KEY: HEX4, N0_TURNSTILE_SECRET: "0x4AAAAAAA-synthetic-test-secret", N0_TURNSTILE_SITE_KEY: "0x4AAAAAAA-synthetic-site" };
const refuses = (over, re) => assert.throws(() => n0Config({ ...good, ...over }), re);

test("production configuration: valid example passes; every unsafe or missing setting stops the process", () => {
  const cfg = n0Config(good);
  assert.equal(cfg.origin, "https://example.com"); assert.equal(cfg.host, "127.0.0.1"); assert.deepEqual(cfg.trustProxy, ["127.0.0.1"]);
  refuses({ NODE_ENV: undefined }, /NODE_ENV/); refuses({ NODE_ENV: "staging" }, /NODE_ENV/);
  refuses({ N0_PUBLIC_ORIGIN: undefined }, /N0_PUBLIC_ORIGIN/); refuses({ N0_PUBLIC_ORIGIN: "http://example.com" }, /https/); refuses({ N0_PUBLIC_ORIGIN: "https://example.com/app" }, /bare origin/);
  refuses({ N0_PUBLIC_ORIGIN: "https://localhost" }, /domain name/); refuses({ N0_PUBLIC_ORIGIN: "https://203.0.113.5" }, /domain name/); refuses({ N0_PUBLIC_ORIGIN: "http://127.0.0.1:3300" }, /https/);
  refuses({ N0_LISTEN_HOST: "0.0.0.0" }, /loopback/); refuses({ N0_LISTEN_PORT: undefined }, /N0_LISTEN_PORT/); refuses({ N0_LISTEN_PORT: "80" }, /N0_LISTEN_PORT/);
  refuses({ N0_TRUSTED_PROXIES: undefined }, /N0_TRUSTED_PROXIES is required/); refuses({ N0_TRUSTED_PROXIES: "true" }, /not an address/); refuses({ N0_TRUSTED_PROXIES: "*" }, /not an address/);
  refuses({ N0_TRUSTED_PROXIES: "0.0.0.0/0" }, /too wide/); refuses({ N0_TRUSTED_PROXIES: "10.0.0.0/4" }, /too wide/); refuses({ N0_TRUSTED_PROXIES: "0.0.0.0" }, /unspecified/); refuses({ N0_TRUSTED_PROXIES: "::/0" }, /too wide|unspecified/);
  refuses({ DATABASE_URL: undefined }, /DATABASE_URL/); refuses({ DATABASE_URL: "postgresql://postgres:pw@db.internal/findfix_n0_prod?sslmode=require" }, /findfix_app/); refuses({ DATABASE_URL: "postgresql://findfix_app:pw@db.internal/other" }, /findfix_\*/);
  refuses({ DATABASE_URL: "postgresql://findfix_app:pw@db.internal/findfix_n0_prod" }, /sslmode/);
  refuses({ CONTEXT_SIGNING_KEY: "short" }, /CONTEXT_SIGNING_KEY/); refuses({ TRACKING_LINK_KEY: undefined }, /TRACKING_LINK_KEY/);
  refuses({ DATABASE_URL: "postgresql://findfix_app:pw@db.internal/findfix_prod?sslmode=require" }, /findfix_n0/); // the Core database name is never accepted
  refuses({ N0_DATABASE_NAME: "findfix_n0_other" }, /N0_DATABASE_NAME/); refuses({ N0_IDENTITY_ID: undefined }, /N0_IDENTITY_ID/); refuses({ N0_LEDGER_VERIFY_KEYS: undefined }, /N0_LEDGER_VERIFY_KEYS/); refuses({ N0_LEDGER_SIGNING_KEYS: undefined }, /N0_LEDGER_SIGNING_KEYS is required/);
  refuses({ N0_LEDGER_SIGNING_KEYS: `LEDGER01=${HEX}` }, /different/); refuses({ N0_LEDGER_DIR: "relative/dir" }, /absolute/); refuses({ N0_LEDGER_DIR: undefined }, /N0_LEDGER_DIR/);
  // FINDFIX-N0-FINAL-REMEDIATION: ledger keyring and three independent locations, edge key and human verification are mandatory in production
  refuses({ N0_CHECKPOINT_DIR: undefined }, /N0_CHECKPOINT_DIR/); refuses({ N0_CHECKPOINT_DIR: "/var/lib/findfix-n0/ledger" }, /different locations/); refuses({ N0_LEDGER_MIRROR_DIR: undefined }, /N0_LEDGER_MIRROR_DIR/);
  refuses({ N0_LEDGER_MIRROR_DIR: "/srv/n0-checkpoint" }, /different locations/);
  // FINDFIX-N0-TRUST-BOUNDARY-001: Ed25519 keys; the HMAC keys of ledger v2 are refused; the active key (last verification key) must be signable here
  refuses({ N0_LEDGER_KEYS: `LEDGER01=${HEX5}` }, /no longer accepted/); refuses({ N0_LEDGER_KEY: HEX5 }, /no longer accepted/); refuses({ N0_LEDGER_VERIFY_KEYS: "bad" }, /N0_LEDGER_VERIFY_KEYS/);
  refuses({ N0_LEDGER_VERIFY_KEYS: `12345678=${K1.pub}` }, /N0_LEDGER_VERIFY_KEYS/, "a key id starts with a letter");
  refuses({ N0_LEDGER_VERIFY_KEYS: `LEDGER01=${K1.pub},LEDGER02=${K2.pub}` }, /must contain the active key/);
  const rotated = n0Config({ ...good, N0_LEDGER_VERIFY_KEYS: `LEDGER01=${K1.pub},LEDGER02=${K2.pub}`, N0_LEDGER_SIGNING_KEYS: `LEDGER02=${K2.seed}` }).ledger;
  assert.deepEqual(rotated.verifyKeys.map(([k]) => k), ["LEDGER01", "LEDGER02"]); assert.deepEqual(rotated.signingKeys.map(([k]) => k), ["LEDGER02"], "a retired private key is not needed");
  refuses({ N0_EDGE_KEY: undefined }, /N0_EDGE_KEY is required/); refuses({ N0_EDGE_KEY: "short" }, /N0_EDGE_KEY/); refuses({ N0_EDGE_KEY: HEX }, /different/);
  refuses({ N0_TURNSTILE_SECRET: undefined }, /N0_TURNSTILE_SECRET is required/); refuses({ N0_TURNSTILE_SITE_KEY: undefined }, /N0_TURNSTILE_SITE_KEY is required/); refuses({ N0_TURNSTILE_SITE_KEY: "bad key!" }, /N0_TURNSTILE_SITE_KEY is malformed/); refuses({ N0_TURNSTILE_SECRET: "x" }, /malformed/);
  refuses({ N0_TURNSTILE_VERIFY_URL: "http://127.0.0.1:9999/verify" }, /refused in production/); refuses({ N0_TURNSTILE_HOSTNAME: "evil.example" }, /hostname/); refuses({ N0_TURNSTILE_MAX_AGE_SECONDS: "3600" }, /MAX_AGE/);
  assert.deepEqual(n0Config(good).turnstile, { secret: good.N0_TURNSTILE_SECRET, siteKey: "0x4AAAAAAA-synthetic-site", hostname: "example.com", action: "waitlist_otp", maxAgeSeconds: 300, verifyUrl: null });
  refuses({ N0_RETENTION_DAYS: "30" }, /N0_RETENTION_STATUSES/); refuses({ N0_RETENTION_DAYS: "0", N0_RETENTION_STATUSES: "CLOSED" }, /N0_RETENTION_DAYS/); refuses({ N0_RETENTION_DAYS: "30", N0_RETENTION_STATUSES: "ALL" }, /N0_RETENTION_STATUSES/);
  refuses({ N0_MAINTENANCE_MINUTES: "0" }, /N0_MAINTENANCE_MINUTES/);
  assert.equal(n0Config(good).retention, null, "no retention period exists unless the owner sets one");
  assert.deepEqual(n0Config({ ...good, N0_RETENTION_DAYS: "90", N0_RETENTION_STATUSES: "CLOSED,NEW" }).retention, { days: 90, statuses: ["CLOSED", "NEW"] });
  refuses({ FINDFIX_OTP_SANDBOX_FILE: "/tmp/otp.jsonl" }, /sandbox/);
  assert.ok(n0Config({ ...good, DATABASE_URL: "postgresql://findfix_app:pw@127.0.0.1:55433/findfix_n0_prod" }), "a loopback database needs no TLS");
  assert.equal(proxyEntry("loopback"), "loopback"); assert.equal(proxyEntry("10.0.0.0/24"), "10.0.0.0/24"); assert.throws(() => proxyEntry("10.0.0.0/8"), /too wide/, "CFG13"); assert.throws(() => proxyEntry("2001:db8::/48"), /too wide/); assert.throws(() => proxyEntry("10.0.0.0/8/9"));
});
test("CFG14: a public origin never runs without the production controls, whatever NODE_ENV says", () => {
  const mislabeled = { ...good, NODE_ENV: "development", N0_TURNSTILE_SECRET: undefined, N0_EDGE_KEY: undefined, N0_LEDGER_MIRROR_DIR: undefined, N0_TRUSTED_PROXIES: undefined, FINDFIX_OTP_SANDBOX_FILE: "C:\\n0r\\otp.jsonl" };
  refuses(mislabeled, /only allowed with a local http:\/\/127\.0\.0\.1 origin/);
  refuses({ ...mislabeled, NODE_ENV: "test" }, /only allowed with a local/);
  refuses({ ...mislabeled, N0_PUBLIC_ORIGIN: "http://example.com" }, /only allowed with a local/);
  refuses({ ...mislabeled, N0_PUBLIC_ORIGIN: "http://localhost:3300" }, /only allowed with a local/);
  refuses({ ...mislabeled, N0_PUBLIC_ORIGIN: "https://127.0.0.1:3300" }, /only allowed with a local/);
});
test("outside production only explicit local synthetic settings are accepted", () => {
  const dev = { ...good, NODE_ENV: "development", N0_PUBLIC_ORIGIN: "http://127.0.0.1:3300", N0_TRUSTED_PROXIES: undefined, FINDFIX_OTP_SANDBOX_FILE: ".local/otp.jsonl", N0_EDGE_KEY: undefined, N0_TURNSTILE_SECRET: undefined, N0_LEDGER_MIRROR_DIR: undefined };
  const cfg = n0Config(dev); assert.equal(cfg.trustProxy, false); assert.equal(cfg.otp.mode, "sandbox"); assert.equal(cfg.edgeKey, null); assert.equal(cfg.turnstile, null);
  assert.equal(n0Config({ ...dev, N0_TURNSTILE_SECRET: "0x4AAAAAAA-synthetic-test-secret", N0_TURNSTILE_SITE_KEY: "0x4AAAAAAA-synthetic-site", N0_TURNSTILE_VERIFY_URL: "http://127.0.0.1:9999/verify" }).turnstile.verifyUrl, "http://127.0.0.1:9999/verify", "synthetic verification only outside production, only locally");
  assert.throws(() => n0Config({ ...dev, N0_TURNSTILE_SECRET: "0x4AAAAAAA-synthetic-test-secret", N0_TURNSTILE_VERIFY_URL: "https://elsewhere.example/verify" }), /local test server/);
});
test("OTP provider configuration: nothing is registered without an https gateway, a key and the explicit Founder confirmation; reports problems without secrets", () => {
  otp.clear();
  assert.equal(describe({ NODE_ENV: "production" }).ready, false);
  const partial = describe({ NODE_ENV: "production", FINDFIX_OTP_EMAIL_GATEWAY_URL: "https://mail.example/send", FINDFIX_OTP_EMAIL_API_KEY: "k".repeat(24) });
  assert.equal(partial.ready, false); assert.match(partial.problems.join(), /CONFIRMED/);
  assert.equal(describe({ NODE_ENV: "production", FINDFIX_OTP_EMAIL_GATEWAY_URL: "http://mail.example/send", FINDFIX_OTP_EMAIL_API_KEY: "k".repeat(24), FINDFIX_OTP_PROVIDER_CONFIRMED: "true" }).ready, false, "plain http is refused");
  assert.equal(describe({ NODE_ENV: "production", FINDFIX_OTP_EMAIL_GATEWAY_URL: "https://mail.example/send", FINDFIX_OTP_EMAIL_API_KEY: "short", FINDFIX_OTP_PROVIDER_CONFIRMED: "true" }).ready, false);
  assert.equal(JSON.stringify(partial).includes("k".repeat(24)), false);
  const env = { NODE_ENV: "production", FINDFIX_OTP_EMAIL_GATEWAY_URL: "https://mail.example/send", FINDFIX_OTP_EMAIL_API_KEY: "k".repeat(24), FINDFIX_OTP_PROVIDER_CONFIRMED: "true" };
  assert.equal(registerConfiguredOtp(env).ready, true); assert.deepEqual(otp.contactKinds(), ["EMAIL"]); assert.equal(otp.state().adapter, "email-otp-gateway");
  assert.equal(registerConfiguredOtp({ NODE_ENV: "production" }).ready, false); assert.equal(otp.state().state, "not_configured", "a failed configuration leaves the boundary closed");
  otp.clear();
});
test("e-mail OTP adapter: contract, short timeout, and errors that carry neither the code, the address nor the secret", async () => {
  const calls = [];
  const mk = (impl) => createEmailOtpAdapter({ endpoint: "https://mail.example/send", secret: "S3CRET-S3CRET-S3CRET", fetchImpl: async (u, o) => { calls.push({ u, o }); const r = impl(); return r && r.then ? Promise.race([r, new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted"))))]) : r; }, timeoutMs: 50 });
  const args = { to: "someone@example.test", kind: "EMAIL", code: "482913", challenge_id: "11111111-1111-4111-8111-111111111111", purpose: "waitlist_contact" };
  await mk(() => ({ ok: true, status: 202 })).send(args);
  assert.equal(calls[0].o.redirect, "error"); assert.equal(calls[0].o.headers.Authorization, "Bearer S3CRET-S3CRET-S3CRET"); assert.equal(calls[0].o.headers["Idempotency-Key"], args.challenge_id);
  const sentBody = JSON.parse(calls[0].o.body); assert.equal(sentBody.to, args.to); assert.ok(sentBody.body.includes("482913")); assert.equal(sentBody.channel, "EMAIL");
  for (const impl of [() => ({ ok: false, status: 500 }), () => ({ ok: false, status: 429 }), () => ({ ok: false, status: 400 }), () => { throw new Error("connect ECONNREFUSED someone@example.test 482913 S3CRET"); }, () => new Promise(() => {})]) {
    await assert.rejects(() => mk(impl).send(args), (e) => { assert.equal(e.status, 503); assert.equal(e.code, "OTP_DELIVERY_FAILED"); assert.equal(`${e.message}${e.stack}`.match(/482913|someone@example|S3CRET/), null); return true; });
  }
  await assert.rejects(() => mk(() => ({ ok: true })).send({ ...args, kind: "PHONE" }), (e) => e.code === "CONTACT_KIND_NOT_SUPPORTED");
});
test("rate-limit buckets: IPv4 per address, IPv6 per /64 so a subscriber cannot rotate through its prefix", () => {
  assert.equal(clientKey("203.0.113.5"), "203.0.113.5"); assert.equal(clientKey("::ffff:203.0.113.5"), "203.0.113.5");
  assert.equal(clientKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), clientKey("2001:0db8:0001:0002::1")); assert.notEqual(clientKey("2001:db8:1:2::1"), clientKey("2001:db8:1:3::1"));
  assert.equal(clientKey(undefined), "unknown");
});
