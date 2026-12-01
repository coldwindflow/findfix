"use strict";
// N0 pre-registration edge: fail-closed configuration. The general application config (server/config.js) stays local-development only and is not relaxed.
// This process is a separate, minimal public edge (server/n0.js): it mounts only the pre-registration routes, so even a misconfigured reverse proxy cannot reach
// tenant, platform, Marketplace, payment or internal routes. Every problem below stops the process from starting; nothing falls back to a permissive default.
const net = require("node:net");
const { describe } = require("./otp-email");

const HEX64 = /^[a-f0-9]{64}$/;
// A trusted proxy entry is a concrete address or CIDR. "true", wildcards and very wide ranges would let any client choose its own address (spoofed X-Forwarded-For).
function proxyEntry(value) {
  const v = String(value).trim();
  if (v === "loopback") return v;
  const [addr, bits, extra] = v.split("/");
  const family = net.isIP(addr);
  if (!family || extra !== undefined) throw new Error(`N0_TRUSTED_PROXIES entry is not an address or CIDR: ${v.slice(0, 40)}`);
  if (bits !== undefined) {
    const n = Number(bits), min = family === 4 ? 8 : 32, max = family === 4 ? 32 : 128;
    if (!/^\d{1,3}$/.test(bits) || n < min || n > max) throw new Error(`N0_TRUSTED_PROXIES range too wide or invalid: ${v}`);
  }
  if (/^(0\.0\.0\.0|::)$/.test(addr)) throw new Error("N0_TRUSTED_PROXIES must not trust the unspecified address");
  return v;
}
function n0Config(env = process.env) {
  const mode = env.NODE_ENV;
  if (!["production", "development", "test"].includes(mode)) throw new Error("NODE_ENV must be explicitly production, development or test");
  const production = mode === "production";
  let origin;
  try { origin = new URL(env.N0_PUBLIC_ORIGIN || ""); } catch { throw new Error("N0_PUBLIC_ORIGIN is required (the public site origin, e.g. https://example.com)"); }
  if (origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) throw new Error("N0_PUBLIC_ORIGIN must be a bare origin");
  const localHttp = origin.protocol === "http:" && origin.hostname === "127.0.0.1";
  if (origin.protocol !== "https:" && !(localHttp && !production)) throw new Error(production ? "N0_PUBLIC_ORIGIN must be https in production" : "N0_PUBLIC_ORIGIN must be https or http://127.0.0.1 outside production");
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
  const otp = describe(env);
  if (production && env.FINDFIX_OTP_SANDBOX_FILE) throw new Error("the OTP sandbox file is refused in production");
  return { production, origin: origin.origin, host, port, trustProxy: trustedProxies.length ? trustedProxies : false, databaseUrl: env.DATABASE_URL, otp };
}
module.exports = { n0Config, proxyEntry };
