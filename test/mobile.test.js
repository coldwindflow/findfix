"use strict";
// FF-MOBILE-01: native app shells (mobile/) — three apps from one shell, white-label only through the server's package check, no secret in an
// app, verified deep links only for configured store identities, the approved icon unchanged.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { buildConfig, assertNoSecrets } = require("../mobile/scripts/configure.js");
const { assetLinks, appleSiteAssociation, appIds } = require("../server/mobile-links.js");
const APPS = require("../mobile/apps.json");

test("three apps (customer, business, technician) share the deployed web app and carry no secret", async () => {
  const seen = new Set();
  for (const app of ["customer", "business", "technician"]) {
    const { config, state } = await buildConfig({ app });
    assert.equal(new URL(config.server.url).origin, "https://app.findfix.net");
    assert.equal(config.server.cleartext, false);
    assert.equal(config.appendUserAgent, `FindFixApp/${app}`);
    assert.equal(config.android.webContentsDebuggingEnabled, false);
    assert.equal(state.appId, APPS.apps[app].appId);
    assert.doesNotMatch(JSON.stringify(config), /secret|password|api[_-]?key|token/i);
    seen.add(config.appId);
  }
  assert.equal(seen.size, 3, "each app has its own store identity");
  await assert.rejects(buildConfig({ app: "admin" }), /--app must be one of/);
  await assert.rejects(buildConfig({ app: "customer", origin: "http://app.findfix.net" }), /must be https/);
  await assert.rejects(buildConfig({ app: "customer", version: "1.0", build: "0" }), /--version/);
});

test("white-label app only for a business whose package includes branding (server decides)", async () => {
  const brand = { slug: "acme-air", name: "Acme Air", accent_color: "#112233", logo: "/s/acme-air/logo", start_path: "/s/acme-air" };
  const urls = [];
  const ok = async (u) => { urls.push(u); return { ok: true, status: 200, json: async () => brand }; };
  const { config, state } = await buildConfig({ brand: "acme-air" }, ok);
  assert.equal(urls[0], "https://app.findfix.net/api/public/mobile-brand/acme-air");
  assert.equal(config.appId, "net.findfix.wl.acme_air");
  assert.equal(config.appName, "Acme Air");
  assert.equal(config.server.url, "https://app.findfix.net/s/acme-air");
  assert.equal(state.variant, "brand");
  const notEntitled = async () => ({ ok: false, status: 404 });
  await assert.rejects(buildConfig({ brand: "free-shop" }, notEntitled), /package must include branding/);
  await assert.rejects(buildConfig({ brand: "../etc" }, ok), /invalid --brand/);
});

test("the configuration writer refuses anything secret-like", () => {
  assert.throws(() => assertNoSecrets({ plugins: { X: { apiKey: "abc" } } }), /secret-like key/);
  assert.throws(() => assertNoSecrets({ server: { url: "https://x/?token=abc" } }), /secret-like value/);
  assert.doesNotThrow(() => assertNoSecrets({ plugins: { PushNotifications: { presentationOptions: ["alert"] } } }));
});

test("deep-link trust files exist only for configured store identities, with strict formats", () => {
  assert.equal(assetLinks({}), null);
  assert.equal(appleSiteAssociation({}), null);
  const fp = Array.from({ length: 32 }, (_, i) => (i * 7 % 256).toString(16).padStart(2, "0")).join(":");
  const links = assetLinks({ FINDFIX_ANDROID_CERT_SHA256: fp });
  assert.deepEqual(links.map((l) => l.target.package_name), appIds());
  assert.equal(links[0].target.sha256_cert_fingerprints[0], fp.toUpperCase());
  assert.throws(() => assetLinks({ FINDFIX_ANDROID_CERT_SHA256: "not-a-fingerprint" }), /SHA-256/);
  const aasa = appleSiteAssociation({ FINDFIX_APPLE_TEAM_ID: "ABCDE12345" });
  assert.deepEqual(aasa.applinks.details[0].appIDs, appIds().map((id) => `ABCDE12345.${id}`));
  assert.deepEqual(aasa.applinks.details[0].components.slice(0, 2).map((c) => c.exclude), [true, true], "API and platform admin never open in an app");
  assert.throws(() => appleSiteAssociation({ FINDFIX_APPLE_TEAM_ID: "abc" }), /Team ID/);
});

test("the app icon is the approved B00 master, unchanged", () => {
  const sum = crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, "../mobile/resources/findfix-app-icon-master.png"))).digest("hex");
  assert.equal(sum, "3809cdf1636332f9a4986f1d7f4ad2ae0713a87a1267b1ed110d234e6c5f63c0");
});
