"use strict";
// Fail-closed runtime configuration.
//   development / test: loopback listener, http://127.0.0.1 origin, loopback findfix_* database (unchanged since M01).
//   staging (FINDFIX-M08): the SAME loopback listener behind a TLS-terminating proxy or tunnel on this host, an https origin, a dedicated loopback
//     findfix_staging* database with synthetic data only, a separate tracking key, Secure cookies, noindex, X-Forwarded-For trusted from loopback only.
//     FINDFIX_PUBLIC_BETA=true: public pages and tenant API without Cloudflare Access; platform administration still behind Access (see staging()).
//   Anything else (production included) is refused: production is not authorized.
const HEX64 = /^[a-f0-9]{64}$/;
function database(env, pattern) {
  let db;
  try {
    db = new URL(env.DATABASE_URL);
  } catch {
    throw new Error("DATABASE_URL is required");
  }
  if (!["postgres:", "postgresql:"].includes(db.protocol) || db.hostname !== "127.0.0.1" || !pattern.test(db.pathname))
    throw new Error("Only loopback findfix_* databases authorized");
  return env.DATABASE_URL;
}
function staging(env, port, host) {
  if (env.FINDFIX_STAGING_SYNTHETIC_ONLY !== "true") throw new Error("staging requires FINDFIX_STAGING_SYNTHETIC_ONLY=true (synthetic data only)");
  let origin;
  try {
    origin = new URL(env.APP_ORIGIN);
  } catch {
    throw new Error("staging requires an https APP_ORIGIN");
  }
  if (origin.protocol !== "https:" || origin.port || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash || env.APP_ORIGIN !== origin.origin || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(origin.hostname))
    throw new Error("staging requires APP_ORIGIN=https://<hostname> (no port, path, query, credentials or IP address)");
  // RC-002 review F1: the restricted deployment refuses to start without Cloudflare Access verification settings.
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.CF_ACCESS_TEAM_DOMAIN || "")) throw new Error("staging requires CF_ACCESS_TEAM_DOMAIN=https://<team>.cloudflareaccess.com");
  if (!/^[a-f0-9]{64}$/.test(env.CF_ACCESS_AUD || "")) throw new Error("staging requires CF_ACCESS_AUD (the Access application's 64-hex audience tag)");
  if (env.STAGING_TRUSTED_PROXY !== "loopback") throw new Error("staging requires STAGING_TRUSTED_PROXY=loopback (the TLS proxy or tunnel runs on this host)");
  if (!HEX64.test(env.TRACKING_LINK_KEY || "")) throw new Error("staging requires TRACKING_LINK_KEY (64 hexadecimal characters)");
  if (env.TRACKING_LINK_KEY === env.CONTEXT_SIGNING_KEY) throw new Error("TRACKING_LINK_KEY must differ from CONTEXT_SIGNING_KEY");
  const databaseUrl = database(env, /^\/findfix_staging[a-z0-9_]*$/);
  if (env.MIGRATION_DATABASE_URL && new URL(env.MIGRATION_DATABASE_URL).pathname !== new URL(databaseUrl).pathname)
    throw new Error("MIGRATION_DATABASE_URL must point at the same staging database");
  // Public Beta (Founder directive 2026-12-05): the same staging deployment, but the application pages and the tenant API are open to the public and use
  // FindFix authentication only. Cloudflare Access (verified by this application) still guards the platform administration ("platform" scope).
  // Synthetic-only stays in force: until real personal-data collection is approved, account creation accepts example.test addresses only.
  if (![undefined, "", "false", "true"].includes(env.FINDFIX_PUBLIC_BETA)) throw new Error("FINDFIX_PUBLIC_BETA must be true or false");
  const publicBeta = env.FINDFIX_PUBLIC_BETA === "true";
  // Public Beta capacity: trial writes stop when the database reaches this size (server/beta-guard.js). Default 2048 MB.
  const betaMaxDbMb = env.BETA_MAX_DB_MB === undefined || env.BETA_MAX_DB_MB === "" ? 2048 : Number(env.BETA_MAX_DB_MB);
  if (!Number.isInteger(betaMaxDbMb) || betaMaxDbMb < 64 || betaMaxDbMb > 65536) throw new Error("BETA_MAX_DB_MB must be an integer between 64 and 65536");
  // FINDFIX-FULL-BETA-001: self-service TEST sign-up in Public Beta ("synthetic"): account creation opens, but only with example.test
  // addresses and trial values (synthetic-only rules and the beta guard stay in force). "closed" (default): browse-only Public Beta.
  if (![undefined, "", "closed", "synthetic"].includes(env.FINDFIX_BETA_SIGNUP)) throw new Error("FINDFIX_BETA_SIGNUP must be closed or synthetic");
  if (env.FINDFIX_BETA_SIGNUP === "synthetic" && !publicBeta) throw new Error("FINDFIX_BETA_SIGNUP=synthetic requires FINDFIX_PUBLIC_BETA=true");
  const betaSignup = env.FINDFIX_BETA_SIGNUP === "synthetic" ? "synthetic" : "closed";
  return { mode: "staging", port, host, origin: origin.origin, databaseUrl, secureCookies: true, trustProxy: "loopback", noindex: true, syntheticOnly: true, publicBeta, betaMaxDbMb, betaSignup,
    access: { team: env.CF_ACCESS_TEAM_DOMAIN, aud: env.CF_ACCESS_AUD, scope: publicBeta ? "platform" : "all" } };
}
function config(env = process.env) {
  const mode = env.NODE_ENV || "development";
  if (!["development", "test", "staging"].includes(mode))
    throw new Error("Only local development/test and the synthetic staging mode are authorized");
  const port = Number(env.PORT || 3210);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid PORT");
  const host = env.HOST || "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error("The application must bind to loopback");
  if (!HEX64.test(env.CONTEXT_SIGNING_KEY || ""))
    throw new Error(
      "CONTEXT_SIGNING_KEY must contain 64 random hexadecimal characters",
    );
  if (mode === "staging") return staging(env, port, host);
  const origin = env.APP_ORIGIN || `http://${host}:${port}`;
  if (origin !== `http://${host}:${port}`)
    throw new Error("APP_ORIGIN must match local listener");
  return { mode, port, host, origin, databaseUrl: database(env, /^\/findfix_[a-z0-9_]+$/), secureCookies: false, trustProxy: false, noindex: false };
}
// Session cookies carry Secure whenever the configuration says so (staging, https origin). Set once per process by createApp.
let secure = false;
const setCookieSecurity = (value) => { secure = value === true; };
// Secure when the deployment is staging/https (global flag) or the app that handles this response has an https public origin (res.locals.secureCookies, set per app by createApp,
// so several app instances in one process cannot influence each other).
const sessionCookie = (name, value, path, age, res = null) => `${name}=${value}; HttpOnly;${secure || res?.locals?.secureCookies === true ? " Secure;" : ""} SameSite=Strict; Path=${path}; Max-Age=${age}`;
module.exports = { config, setCookieSecurity, sessionCookie };
