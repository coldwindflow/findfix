"use strict";
// N0 pre-registration edge: fail-closed configuration. The general application config (server/config.js) stays local-development only and is not relaxed.
// This process is a separate, minimal public edge (server/n0.js): it mounts only the pre-registration routes, so even a misconfigured reverse proxy cannot reach
// tenant, platform, Marketplace, payment or internal routes. Every problem below stops the process from starting; nothing falls back to a permissive default.
const net = require("node:net");
const path = require("node:path");
const { describe } = require("./otp-email");
const { parseKeys } = require("./n0-ledger");

const HEX64 = /^[a-f0-9]{64}$/;
// A trusted proxy entry is a concrete address or CIDR. "true", wildcards and very wide ranges would let any client choose its own address (spoofed X-Forwarded-For).
function proxyEntry(value) {
  const v = String(value).trim();
  if (v === "loopback") return v;
  const [addr, bits, extra] = v.split("/");
  const family = net.isIP(addr);
  if (!family || extra !== undefined) throw new Error(`N0_TRUSTED_PROXIES entry is not an address or CIDR: ${v.slice(0, 40)}`);
  if (bits !== undefined) {
    const n = Number(bits), min = family === 4 ? 24 : 64, max = family === 4 ? 32 : 128; // at most one /24 (IPv4) or one /64 (IPv6) per entry
    if (!/^\d{1,3}$/.test(bits) || n < min || n > max) throw new Error(`N0_TRUSTED_PROXIES range too wide or invalid: ${v}`);
  }
  if (/^(0\.0\.0\.0|::)$/.test(addr)) throw new Error("N0_TRUSTED_PROXIES must not trust the unspecified address");
  return v;
}
// Ledger keys (Ed25519, ledger v3):
//   N0_LEDGER_VERIFY_KEYS  = "KID=<64 hex public key>,..."  every key the history was ever signed with, oldest first; the LAST one is the active key. Public, needed everywhere.
//   N0_LEDGER_SIGNING_KEYS = "KID=<64 hex private seed>"     only on the N0 service and the ADMIN operations host (two entries only while rotating). Never on a VIEWER host.
// The HMAC keys of ledger v2 (N0_LEDGER_KEYS / N0_LEDGER_KEY) are refused: whoever could verify them could also forge records.
function ledgerKeys(env, sign) {
  if (env.N0_LEDGER_KEYS || env.N0_LEDGER_KEY) throw new Error("N0_LEDGER_KEYS / N0_LEDGER_KEY (HMAC, ledger v2) are no longer accepted: configure Ed25519 N0_LEDGER_VERIFY_KEYS and N0_LEDGER_SIGNING_KEYS (n0-provision.js ledger-keygen)");
  let verifyKeys, signingKeys = [];
  try { verifyKeys = parseKeys(env.N0_LEDGER_VERIFY_KEYS); } catch { verifyKeys = []; }
  if (!verifyKeys.length) throw new Error("N0_LEDGER_VERIFY_KEYS must be KID=<64 hex public key> pairs (KID: a letter and 7 characters A-Z0-9; the last one is the active key)");
  if (sign) {
    try { signingKeys = parseKeys(env.N0_LEDGER_SIGNING_KEYS); } catch { signingKeys = []; }
    if (!signingKeys.length) throw new Error("N0_LEDGER_SIGNING_KEYS is required here (KID=<64 hex private seed>); a read-only host only needs N0_LEDGER_VERIFY_KEYS");
    if (!signingKeys.some(([k]) => k === verifyKeys.at(-1)[0])) throw new Error("N0_LEDGER_SIGNING_KEYS must contain the active key (the last of N0_LEDGER_VERIFY_KEYS)");
  }
  return { verifyKeys, signingKeys };
}
// Ledger locations and keys (shared by the edge, provisioning and the administration CLI). Ledger, checkpoint and mirror must be three different locations.
// sign=false: a read-only consumer (VIEWER commands) gets no private key, even if one is present in its environment.
function ledgerFromEnv(env, { sign = true } = {}) {
  const { verifyKeys, signingKeys } = ledgerKeys(env, sign);
  const dirs = ["N0_LEDGER_DIR", "N0_CHECKPOINT_DIR", ...(env.N0_LEDGER_MIRROR_DIR ? ["N0_LEDGER_MIRROR_DIR"] : [])];
  for (const k of dirs) if (!env[k] || !path.isAbsolute(env[k])) throw new Error(`${k} must be an absolute directory outside the database host's data`);
  if (new Set(dirs.map((k) => path.resolve(env[k]).toLowerCase())).size !== dirs.length) throw new Error("N0_LEDGER_DIR, N0_CHECKPOINT_DIR and N0_LEDGER_MIRROR_DIR must be different locations");
  if (!/^[0-9a-f-]{36}$/.test(env.N0_IDENTITY_ID || "")) throw new Error("N0_IDENTITY_ID is required (the identity written when the N0 database was provisioned)");
  return { dir: env.N0_LEDGER_DIR, verifyKeys, signingKeys, checkpointDir: env.N0_CHECKPOINT_DIR, mirrorDir: env.N0_LEDGER_MIRROR_DIR || null, identity: env.N0_IDENTITY_ID };
}
// Human verification before OTP (server/turnstile.js). Required in production; the verification endpoint override exists only for isolated synthetic tests.
function turnstileConfig(env, production, origin) {
  if (!env.N0_TURNSTILE_SECRET) { if (production) throw new Error("N0_TURNSTILE_SECRET is required in production (human verification before OTP)"); return null; }
  if (!/^[A-Za-z0-9_.-]{20,200}$/.test(env.N0_TURNSTILE_SECRET)) throw new Error("N0_TURNSTILE_SECRET is malformed");
  if (env.N0_TURNSTILE_VERIFY_URL && production) throw new Error("N0_TURNSTILE_VERIFY_URL is refused in production (synthetic verification only in isolated tests)");
  if (env.N0_TURNSTILE_VERIFY_URL && !/^http:\/\/127\.0\.0\.1:\d+\//.test(env.N0_TURNSTILE_VERIFY_URL)) throw new Error("N0_TURNSTILE_VERIFY_URL may only point to a local test server");
  const hostname = env.N0_TURNSTILE_HOSTNAME || origin.hostname, action = env.N0_TURNSTILE_ACTION || "waitlist_otp";
  if (production && hostname !== origin.hostname) throw new Error("N0_TURNSTILE_HOSTNAME must equal the public origin's hostname in production");
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(action)) throw new Error("N0_TURNSTILE_ACTION is malformed");
  // The public site key is shown to the page (config.human_check) so the widget can render. Required in production; the page cannot request an OTP without it.
  const siteKey = env.N0_TURNSTILE_SITE_KEY || null;
  if (siteKey !== null && !/^[A-Za-z0-9_-]{8,100}$/.test(siteKey)) throw new Error("N0_TURNSTILE_SITE_KEY is malformed");
  if (production && !siteKey) throw new Error("N0_TURNSTILE_SITE_KEY is required in production (the registration page renders the verification widget with it)");
  const maxAgeSeconds = Number(env.N0_TURNSTILE_MAX_AGE_SECONDS || 300);
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 30 || maxAgeSeconds > 300) throw new Error("N0_TURNSTILE_MAX_AGE_SECONDS must be 30-300");
  return { secret: env.N0_TURNSTILE_SECRET, siteKey, hostname, action, maxAgeSeconds, verifyUrl: env.N0_TURNSTILE_VERIFY_URL || null };
}
function n0Config(env = process.env) {
  const mode = env.NODE_ENV;
  if (!["production", "development", "test"].includes(mode)) throw new Error("NODE_ENV must be explicitly production, development or test");
  const production = mode === "production";
  let origin;
  try { origin = new URL(env.N0_PUBLIC_ORIGIN || ""); } catch { throw new Error("N0_PUBLIC_ORIGIN is required (the public site origin, e.g. https://example.com)"); }
  if (origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) throw new Error("N0_PUBLIC_ORIGIN must be a bare origin");
  const localHttp = origin.protocol === "http:" && origin.hostname === "127.0.0.1";
  if (production && origin.protocol !== "https:") throw new Error("N0_PUBLIC_ORIGIN must be https in production");
  // The production controls must not depend on a label alone: any origin other than local http://127.0.0.1 is a public deployment and runs only as production
  // (Turnstile, edge authentication, ledger mirror, no OTP sandbox file).
  if (!production && !localHttp) throw new Error("NODE_ENV=development/test is only allowed with a local http://127.0.0.1 origin; a public origin requires NODE_ENV=production and every production control");
  if (production && (net.isIP(origin.hostname.replace(/^\[|\]$/g, "")) || origin.hostname === "localhost")) throw new Error("N0_PUBLIC_ORIGIN must be a domain name in production");
  const host = env.N0_LISTEN_HOST || "127.0.0.1";
  if (!["127.0.0.1", "::1"].includes(host)) throw new Error("N0_LISTEN_HOST must be loopback: the reverse proxy runs on the same host");
  const port = Number(env.N0_LISTEN_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("N0_LISTEN_PORT is required (1024-65535)");
  const raw = (env.N0_TRUSTED_PROXIES || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (production && !raw.length) throw new Error("N0_TRUSTED_PROXIES is required in production (the reverse proxy address)");
  const trustedProxies = raw.map(proxyEntry);
  let db;
  try { db = new URL(env.DATABASE_URL); } catch { throw new Error("DATABASE_URL is required"); }
  if (!["postgres:", "postgresql:"].includes(db.protocol) || !/^\/findfix_[a-z0-9_]+$/.test(db.pathname)) throw new Error("DATABASE_URL must name a findfix_* PostgreSQL database");
  if (decodeURIComponent(db.username) !== "findfix_app") throw new Error("DATABASE_URL must use the restricted findfix_app role");
  const loopbackDb = ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname);
  if (production && !loopbackDb && !["require", "verify-ca", "verify-full"].includes(db.searchParams.get("sslmode"))) throw new Error("a remote DATABASE_URL needs sslmode=require or stricter");
  if (!HEX64.test(env.CONTEXT_SIGNING_KEY || "")) throw new Error("CONTEXT_SIGNING_KEY must contain 64 hexadecimal characters");
  if (!HEX64.test(env.TRACKING_LINK_KEY || "")) throw new Error("TRACKING_LINK_KEY must contain 64 hexadecimal characters (contact hashing key)");
  const dbName = db.pathname.slice(1);
  if (!/^findfix_n0[a-z0-9_]*$/.test(dbName)) throw new Error("the N0 database name must start with findfix_n0: N0 never uses the Core database");
  if (env.N0_DATABASE_NAME !== dbName) throw new Error("N0_DATABASE_NAME must equal the database named in DATABASE_URL");
  if (!/^[0-9a-f-]{36}$/.test(env.N0_IDENTITY_ID || "")) throw new Error("N0_IDENTITY_ID is required (the identity written when the N0 database was provisioned)");
  const ledger = ledgerFromEnv(env);
  const edgeKey = env.N0_EDGE_KEY || null;
  if (edgeKey !== null && !HEX64.test(edgeKey)) throw new Error("N0_EDGE_KEY must contain 64 hexadecimal characters");
  if (production && !edgeKey) throw new Error("N0_EDGE_KEY is required in production (authenticated trusted ingress from the website edge)");
  const secrets = [env.CONTEXT_SIGNING_KEY, env.TRACKING_LINK_KEY, ...ledger.signingKeys.map(([, s]) => s), ...(edgeKey ? [edgeKey] : [])];
  if (new Set(secrets).size !== secrets.length) throw new Error("CONTEXT_SIGNING_KEY, TRACKING_LINK_KEY, the ledger signing keys and N0_EDGE_KEY must all be different");
  if (production && !env.N0_LEDGER_MIRROR_DIR) throw new Error("N0_LEDGER_MIRROR_DIR (independent append-only storage) is required in production");
  const turnstile = turnstileConfig(env, production, origin);
  // Retention: no default period exists (Founder decision). Only an explicit pair of settings enables the purge.
  let retention = null;
  if (env.N0_RETENTION_DAYS !== undefined && env.N0_RETENTION_DAYS !== "") {
    const days = Number(env.N0_RETENTION_DAYS), statuses = (env.N0_RETENTION_STATUSES || "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("N0_RETENTION_DAYS must be an integer from 1 to 3650");
    if (!statuses.length || statuses.some((x) => !["NEW", "CONTACTED", "INVITED", "CLOSED"].includes(x))) throw new Error("N0_RETENTION_STATUSES is required with N0_RETENTION_DAYS (NEW, CONTACTED, INVITED, CLOSED)");
    retention = { days, statuses };
  }
  const minutes = env.N0_MAINTENANCE_MINUTES === undefined ? 60 : Number(env.N0_MAINTENANCE_MINUTES);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("N0_MAINTENANCE_MINUTES must be an integer from 1 to 1440");
  const ms = !production && env.N0_MAINTENANCE_MS ? Number(env.N0_MAINTENANCE_MS) : minutes * 60000;
  const otp = describe(env);
  if (production && env.FINDFIX_OTP_SANDBOX_FILE) throw new Error("the OTP sandbox file is refused in production");
  return { databaseName: dbName, identityId: env.N0_IDENTITY_ID, ledger, edgeKey, turnstile, retention, maintenanceMs: ms, production, origin: origin.origin, host, port, trustProxy: trustedProxies.length ? trustedProxies : false, databaseUrl: env.DATABASE_URL, otp };
}
module.exports = { n0Config, proxyEntry, ledgerFromEnv };
