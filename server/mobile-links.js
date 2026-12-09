"use strict";
// FF-MOBILE-01: verified deep links for the FindFix apps (mobile/apps.json). A link to this site opens in the installed app only when the site
// vouches for the app: Android App Links (/.well-known/assetlinks.json, the app's signing-certificate fingerprints) and iOS Universal Links
// (/.well-known/apple-app-site-association, the Apple Team ID). Both values are public identifiers, not secrets; they come from the
// deployment environment once the Founder has the store accounts. Not configured = 404, so no app is trusted by default.
const APPS = require("../mobile/apps.json");
const SHA256 = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const TEAM = /^[A-Z0-9]{10}$/;

function appIds() { return Object.values(APPS.apps).map((a) => a.appId); }
function assetLinks(env) {
  const prints = String(env.FINDFIX_ANDROID_CERT_SHA256 || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (!prints.length) return null;
  if (!prints.every((p) => SHA256.test(p))) throw new Error("FINDFIX_ANDROID_CERT_SHA256 must be comma-separated SHA-256 fingerprints (AA:BB:...)");
  return appIds().map((id) => ({ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: id, sha256_cert_fingerprints: prints } }));
}
function appleSiteAssociation(env) {
  const team = String(env.FINDFIX_APPLE_TEAM_ID || "").trim();
  if (!team) return null;
  if (!TEAM.test(team)) throw new Error("FINDFIX_APPLE_TEAM_ID must be the 10-character Apple Team ID");
  // Platform administration and the API never open in an app.
  return { applinks: { details: [{ appIDs: appIds().map((id) => `${team}.${id}`), components: [{ "/": "/api/*", exclude: true }, { "/": "/platform.html*", exclude: true }, { "/": "/*" }] }] } };
}
function installMobileLinks(app, env = process.env) {
  const android = assetLinks(env), apple = appleSiteAssociation(env); // validated at start: a bad value stops the deployment, never serves a wrong trust file
  const send = (body) => (req, res) => (body ? res.set("Cache-Control", "public, max-age=3600").type("application/json").send(JSON.stringify(body)) : res.status(404).json({ error: "NOT_FOUND" }));
  app.get("/.well-known/assetlinks.json", send(android));
  app.get("/.well-known/apple-app-site-association", send(apple));
}
module.exports = { installMobileLinks, assetLinks, appleSiteAssociation, appIds };
