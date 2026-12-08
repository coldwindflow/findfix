"use strict";
// N0 pre-registration public edge. The ONLY routes this application defines are the three approved pre-registration endpoints and a liveness probe.
// The registration page (server/n0-site.js: an exact in-memory allowlist of its own files) is served by the same process; tenant CRM, platform administration, Marketplace, payments, the application shell and development tooling do not exist here (404), independent of any proxy rule.
// The waitlist logic itself is the existing server/acquisition.js (OTP, consent, duplicate prevention, rate limits); nothing is duplicated.
const express = require("express");
const crypto = require("node:crypto");
const { installPublicWaitlist } = require("./acquisition");
const { edgeAuth } = require("./edge-auth");
const { createTurnstile } = require("./turnstile");
const { siteHandler } = require("./n0-site");

// Approved external surface (mirrored in the website allowlist and docs/N0_PREREGISTRATION.md).
const PUBLIC_ROUTES = [["GET", "/api/public/waitlist/config"], ["POST", "/api/public/waitlist"], ["POST", "/api/public/waitlist/manage"]];

function createN0App(db, cfg, log = () => {}, deps = {}) {
  const state = deps.state || { ready: true }; // main() sets ready only after the erasure ledger has been reconciled with the database
  const app = express();
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.enable("strict routing");
  app.set("trust proxy", cfg.trustProxy); // explicit addresses only (see n0-config); req.ip is the visitor only when the socket peer is a trusted proxy
  app.use((req, res, next) => {
    const id = crypto.randomUUID();
    res.locals.requestId = id;
    res.set({
      "X-Request-Id": id,
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "Cache-Control": "no-store",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    });
    if (req.path === "/healthz" && req.method === "GET") return state.ready ? res.json({ status: "ok" }) : res.status(503).json({ status: "not_ready" });
    if (!state.ready) return res.status(503).json({ error: "SERVICE_NOT_READY", request_id: id });
    next();
  });
  // Trusted ingress (server/edge-auth.js): when an edge key is configured (required in production) every request must carry the edge signature; the signed visitor
  // address replaces req.ip for rate limiting and human verification. Without a key (local development only) req.ip from the explicit trusted-proxy list is used.
  if (cfg.edgeKey) app.use(edgeAuth(cfg.edgeKey));
  app.use((req, res, next) => {
    const id = res.locals.requestId;
    if (req.headers.host !== new URL(cfg.origin).host) return res.status(403).json({ error: "HOST_REJECTED", request_id: id });
    if (!["GET", "HEAD"].includes(req.method) && (req.headers.origin !== cfg.origin || !req.is("application/json"))) return res.status(403).json({ error: "ORIGIN_OR_CONTENT_TYPE_REJECTED", request_id: id });
    next();
  });
  app.use(express.json({ limit: "16kb", strict: true }));
  app.use(siteHandler()); // the registration page itself: exact in-memory allowlist, GET/HEAD only (server/n0-site.js)
  installPublicWaitlist(app, db, {
    humanCheck: deps.humanCheck || (cfg.turnstile ? createTurnstile(cfg.turnstile, { db }) : null),
    humanCheckPublic: cfg.turnstile?.siteKey ? { provider: "turnstile", site_key: cfg.turnstile.siteKey, action: cfg.turnstile.action } : null,
  });
  app.use((req, res) => res.status(404).json({ error: "NOT_FOUND", request_id: res.locals.requestId }));
  app.use((err, req, res, next) => {
    let status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    let code = status < 500 ? err.code || "BAD_REQUEST" : "INTERNAL_ERROR";
    if (err.type === "entity.parse.failed") { status = 400; code = "INVALID_JSON"; }
    if (err.type === "entity.too.large") { status = 413; code = "PAYLOAD_TOO_LARGE"; }
    if (status === 500 && (err.status === 503 || /^(N0_LEDGER_VERIFIER_UNAVAILABLE|N0_PRIVACY_RECOVERY_REQUIRED|LEDGER_|CHECKPOINT_)/.test(err.code || ""))) { status = 503; code = err.code; }
    if (status === 500 && err.code === "23514") { status = 400; code = "INVALID_WAITLIST_ENTRY"; }
    if (status === 429 && Number.isInteger(err.retryAfter)) res.set("Retry-After", String(err.retryAfter));
    // Redacted: never the body, the contact, the OTP or the message of the underlying error.
    if (status >= 500) log("error", "request failed", { id: res.locals.requestId, method: req.method, route: req.route?.path || "unmatched", code: err.code || err.name });
    res.status(status).json({ error: code, request_id: res.locals.requestId });
  });
  return app;
}
module.exports = { createN0App, PUBLIC_ROUTES };
