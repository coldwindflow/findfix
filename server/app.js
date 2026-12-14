"use strict";
const express = require("express");
const path = require("node:path");
const releaseAssets = require("./release-assets");
const { context, roles, cookie, installAuth } = require("./auth");
const { installBusiness } = require("./business");
const { installJobs } = require("./jobs");
const DOMAIN_ERRORS = new Set(["PLAN_TERMS_REQUIRED", "AMOUNT_NOT_AUTHORIZED", "UPGRADE_CONSENT_REQUIRED", "SECOND_ADMIN_REQUIRED", "NO_SUBSCRIPTION", "STORAGE_LIMIT_REACHED", "STORAGE_POLICY_REQUIRED", "OPEN_ENDED_PERIOD_FREE_ONLY", "PAYMENT_PERIOD_INVALID", "PLAN_TERMS_CHANGED", "FREE_PLAN_INVALID", "FOUNDING_CAPACITY_FULL", "FOUNDING_CAPACITY_NOT_CONFIGURED", "FEE_POLICY_INVALID_SCOPE", "POLICY_HISTORY_IMMUTABLE", "POLICY_NOT_RETROACTIVE", "POLICY_TRANSITION_INVALID", "PAYMENT_EXCEEDS_BALANCE", "REFUND_EXCEEDS_PAYMENT", "REFUND_TARGET_INVALID", "PAYMENT_INVOICE_INVALID", "DOCUMENT_STATE_FINAL", "DOCUMENT_STATE_FORBIDDEN", "DOCUMENT_IMMUTABLE", "DOCUMENT_TOTALS_INCONSISTENT", "NOTIFICATION_STATE_FINAL", "NOTIFICATION_STATE_FORBIDDEN", "NOTIFICATION_CONTENT_IMMUTABLE", "JOB_SOURCE_IMMUTABLE", "CHANNEL_INACTIVE", "REVERSAL_TARGET_INVALID", "REVERSAL_EXCEEDS_ORIGINAL", "WARRANTY_NOT_ELIGIBLE", "WARRANTY_SNAPSHOT_IMMUTABLE", "WARRANTY_PERIOD_INVALID", "WARRANTY_REQUEST_IMMUTABLE", "WARRANTY_REQUEST_STATE_INVALID", "REBOOK_MUST_BE_OWN", "REBOOK_SOURCE_INVALID", "REBOOK_IMMUTABLE", "SCHEDULE_CUSTOMER_FORBIDDEN", "CREDIT_NOTE_INVOICE_INVALID", "CREDIT_EXCEEDS_INVOICE", "BILLING_INVOICE_FINAL", "BILLING_INVOICE_IMMUTABLE", "LEAVE_IMMUTABLE", "LEAVE_STATE_INVALID", "INSUFFICIENT_STOCK", "INVALID_QUANTITY", "COST_REQUIRED", "STOCK_FORBIDDEN", "STOCK_WRITE_FORBIDDEN", "STOCK_HISTORY_IMMUTABLE", "JOB_NOT_ACTIVE", "ITEM_OR_LOCATION_INACTIVE", "COST_SOURCE_FORBIDDEN", "IDEMPOTENCY_CONFLICT", "ACTIVATION_BASIS_REQUIRED", "ACTIVATION_BASIS_INVALID", "PAYMENT_NOT_VERIFIED", "TRIAL_NOT_CONFIGURED", "GRANT_REASON_REQUIRED", "SUBSCRIPTION_TRANSITION_INVALID", "SUBSCRIPTION_IMMUTABLE", "PLAN_REQUEST_FINAL", "PLAN_REQUEST_IMMUTABLE", "PLAN_REQUEST_BASIS_REQUIRED", "TEMPLATE_FROZEN", "TEMPLATE_APPROVAL_INVALID", "TEMPLATE_NOT_APPROVED", "AGREEMENT_TERMS_FROZEN", "AGREEMENT_STATE_FINAL", "SLA_EVIDENCE_IMMUTABLE", "HISTORY_IMMUTABLE", "CERTIFICATION_IMMUTABLE", "CERTIFICATION_STATE_FINAL", "NETWORK_INACTIVE", "CATEGORY_INACTIVE", "REQUEST_STATE_INVALID", "REQUEST_IMMUTABLE", "REQUEST_NOT_OPEN", "PROVIDER_NOT_ELIGIBLE", "PROVIDER_NOT_MATCHED", "QUOTATION_STATE_INVALID", "QUOTATION_IMMUTABLE", "ENGAGEMENT_CHANNEL_INVALID", "ENGAGEMENT_ORIGIN_IMMUTABLE", "ENGAGEMENT_STATE_FINAL", "AWARD_STATE_INVALID", "AWARD_IMMUTABLE", "AWARD_STATE_FINAL", "MULTI_HOP_DISABLED", "JOB_NOT_TRANSFERABLE", "TRANSFER_IMMUTABLE", "TRANSFER_STATE_FINAL", "CONSENT_REQUIRED", "TRANSFER_NOT_OPEN", "OWN_TRANSFER_FORBIDDEN", "OFFER_IMMUTABLE", "OFFER_STATE_FINAL", "PROVIDER_OWNER_IMMUTABLE", "PROVIDER_VERIFICATION_FORBIDDEN", "PROVIDER_PARTICIPATION_FORBIDDEN", "VERIFICATION_PROCESS_NOT_APPROVED", "SYNTHETIC_VERIFICATION_DISABLED", "QUALIFICATION_IMMUTABLE", "QUALIFICATION_STATE_FINAL", "SUSPENSION_IMMUTABLE", "SUSPENSION_STATE_FINAL", "APPEAL_TEXT_REQUIRED", "JOB_TRANSFERRED", "CAMPAIGN_FROZEN", "CAMPAIGN_STATE_FINAL", "CAMPAIGN_STATE_INVALID", "REWARDS_NOT_APPROVED", "REWARD_POLICY_INCOMPLETE", "REWARD_POLICY_FROZEN", "REPRESENTATIVE_NOT_AUTHORIZED", "APPROVAL_AUTHORITY_REQUIRED", "APPROVAL_LIMIT_EXCEEDED", "MONTHLY_LIMIT_EXCEEDED", "REPRESENTATIVE_INVITATION_REQUIRED", "REPRESENTATIVE_ALREADY_BOUND", "SITE_NOT_IN_AGREEMENT", "AGREEMENT_NOT_ACTIVE", "CLAIM_STATE_INVALID", "CLAIM_STATE_FINAL", "CLAIM_IMMUTABLE", "CLAIM_JOB_INVALID", "CLAIM_WARRANTY_INVALID", "INVESTIGATION_REQUIRED", "EVIDENCE_REQUIRED", "RESOLUTION_REQUIRED", "RESOLUTION_VERSION_INVALID", "RESOLUTION_REVISION_NEEDS_APPEAL", "APPEAL_FINAL", "APPEAL_IMMUTABLE", "REVIEW_NOT_ELIGIBLE", "REVIEW_IMMUTABLE", "MODERATION_RECORD_REQUIRED", "CDP_LINK_IMMUTABLE", "CDP_REQUEST_FINAL", "CDP_SUPPRESSION_IMMUTABLE", "CDP_CANDIDATE_FINAL", "CDP_GRANT_IMMUTABLE", "CDP_GRANT_AUTHORIZATION_REQUIRED"]);
function createApp(db, config, dependencies = {}) {
  const app = express();
  const secureCookies = String(config.origin).startsWith("https:");
  app.disable("x-powered-by");
  require("./config").setCookieSecurity(config.secureCookies === true);
  // Staging only: the TLS proxy or tunnel runs on this host, so X-Forwarded-For is trusted from loopback and nowhere else (per-client rate limits).
  if (config.trustProxy === "loopback") app.set("trust proxy", "loopback");
  app.enable("case sensitive routing");
  app.enable("strict routing");
  app.use(require("./ops").middleware);
  app.use((req, res, next) => { res.locals.secureCookies = secureCookies; next(); });
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cache-Control": "no-store",
      // SYS-02: geolocation for this origin only (the service-area "use my location" button; the browser still asks the user).
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(self)",
    });
    if (config.noindex) res.set({ "X-Robots-Tag": "noindex, nofollow", "Strict-Transport-Security": "max-age=31536000" });
    if (config.noindex && req.method === "GET" && req.path === "/robots.txt") return res.type("text/plain").send("User-agent: *\nDisallow: /\n");
    if (req.headers.host !== new URL(config.origin).host)
      return res.status(403).json({ error: "HOST_REJECTED" });
    // Provider webhooks have no browser origin; they are authenticated by their signature instead (server/integrations.js) and must still be JSON.
    const hook = req.method === "POST" && /^\/api\/webhooks\/[0-9a-f-]{36}$/i.test(req.path);
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      ((!hook && req.headers.origin !== config.origin) || !req.is("application/json"))
    )
      return res.status(403).json({ error: "ORIGIN_OR_CONTENT_TYPE_REJECTED" });
    next();
  });
  // RC-002 review F1: restricted (staging) mode admits only requests authenticated by Cloudflare Access, or made directly on this host without any
  // forwarding header (health/readiness/metrics probes by the operator). Fails closed when the token or the signing keys are missing or invalid.
  // Public Beta: only the platform administration needs Access. Routing is case-insensitive and tolerates trailing or repeated slashes, so the
  // check normalizes the path (and its percent-decoded form) before deciding; an undecodable path is treated as protected.
  const norm = (p) => p.toLowerCase().replace(/\/{2,}/g, "/");
  const platformPath = (p) => {
    let decoded;
    try { decoded = decodeURIComponent(p); } catch { return true; }
    return [norm(p), norm(decoded)].some((x) => x === "/platform.html" || x === "/api/platform" || x.startsWith("/api/platform/"));
  };
  if (config.access) {
    const verify = require("./access").verifier({ team: config.access.team, aud: config.access.aud, getKeys: dependencies.accessKeys });
    const direct = require("./ops").directLocal;
    const PROBES = new Set(["/api/ready", "/api/health", "/api/metrics"]);
    app.use(async (req, res, next) => {
      // Review N1: only the operator probes are exempt, and only for a direct same-host GET/HEAD. Everything else, local or not, needs Access.
      if (direct(req) && (req.method === "GET" || req.method === "HEAD") && PROBES.has(req.path)) return next();
      if (config.access.scope === "platform") {
        // Readiness details (database, worker) stay on this host; metrics already refuse any forwarded request (server/ops.js).
        if (norm(req.path).replace(/\/$/, "") === "/api/ready") return res.status(404).json({ error: "NOT_FOUND" });
        if (!platformPath(req.path)) return next();
      }
      if (await verify(req.headers["cf-access-jwt-assertion"])) return next();
      res.status(403).json({ error: "ACCESS_REQUIRED" });
    });
  }
  app.use(express.json({ limit: "2mb", strict: true, verify: (req, res, buf) => { if (/^\/api\/webhooks\//.test(req.url)) req.rawBody = Buffer.from(buf); } }));
  // Synthetic-only deployments (staging, Public Beta included): no account is created for a real person until real personal-data collection is
  // approved. Every self-service or invited account creation must use a reserved example.test address.
  if (config.syntheticOnly) {
    const SIGNUPS = [/^\/api\/register$/i, /^\/api\/invitations$/i, /^\/api\/network\/register$/i, /^\/api\/storefront\/[^/]+\/signup$/i];
    // Public Beta, before real-data approval: the public opens and browses FindFix but cannot create an account, so it has no way to enter free
    // text or files. Trial accounts exist only by platform provisioning or by invitation from a trial business (example.test, guarded below).
    const PUBLIC_SIGNUPS = [/^\/api\/register$/i, /^\/api\/session\/businesses$/i,/^\/api\/network\/register$/i, /^\/api\/storefront\/[^/]+\/signup$/i];
    app.use((req, res, next) => {
      const path = req.path.replace(/\/{2,}/g, "/").replace(/\/$/, "");
      if (req.method === "POST" && config.publicBeta && config.betaSignup !== "synthetic" && PUBLIC_SIGNUPS.some((r) => r.test(path))) return res.status(403).json({ error: "PUBLIC_SIGNUP_NOT_OPEN" });
      if (req.method !== "POST" || !SIGNUPS.some((r) => r.test(path))) return next();
      const mail = typeof req.body?.email === "string" ? req.body.email.trim() : "";
      if (/^[^\s@]+@example\.test$/i.test(mail)) return next();
      res.status(403).json({ error: "REAL_DATA_NOT_APPROVED" });
    });
  }
  // Public Beta sandbox: no real contact data in any write, bounded size, volume and capacity (server/beta-guard.js). Platform administration exempt.
  if (config.publicBeta) require("./beta-guard").installBetaGuard(app, db, { isPlatform: platformPath, maxDbMb: config.betaMaxDbMb });
  // Resource-heavy scheduling computations: bounded per process so they cannot exhaust the pool.
  const heavyLimit = Number(dependencies.heavyConcurrency || 6);
  let heavyActive = 0;
  const networkRun = require("./network").runner(db);
  function route(method, url, allowed, handler, { heavy = false, network = false } = {}) {
    app[method](url, async (req, res, next) => {
      // M04: routes shared by business providers (tenant session) and independent providers (network session, X-Actor: network).
      if (network && req.headers["x-actor"] === "network") return networkRun(req, res, next, handler);
      if (heavy && heavyActive >= heavyLimit) {
        res.set("Retry-After", "1");
        return res.status(429).json({ error: "SCHEDULER_BUSY" });
      }
      if (heavy) heavyActive++;
      try {
        const result = await db.tx(null, async (client) => {
          const ctx = await context(client, req);
          if (allowed) roles(ctx, allowed);
          // Plan entitlements and subscription state are enforced here, on the backend, for every tenant request.
          await require("./subscription").enforce(client, ctx, req);
          return handler(client, req, ctx, res);
        });
        if (res.locals.clearCookie) cookie(res, "", 0);
        // SYS-01 R3: switching or adding a business ends this session and opens one in the target tenant (cookie only after commit).
        if (res.locals.sessionSecret) cookie(res, res.locals.sessionSecret);
        if (result && result.__raw) {
          // Binary downloads (e.g. PDF): never cached, never sniffed, always an attachment.
          res.set({ "Content-Type": result.__raw.type, "Content-Disposition": `${result.__raw.inline ? "inline" : "attachment"}; filename="${result.__raw.filename}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          return res.status(200).send(result.__raw.buffer);
        }
        res.status(method === "post" ? 201 : 200).json(result);
      } catch (e) {
        next(e);
      } finally {
        if (heavy) heavyActive--;
      }
    });
  }
  installAuth(app, db, route, config.origin);
  installBusiness(route);
  require("./channels").installChannels(route);
  require("./notify").installNotifications(route);
  require("./tracking").installTracking(app, db, route, config);
  require("./finance").installFinance(route);
  require("./costs").installCosts(route);
  require("./warranty").installWarranty(route);
  require("./retention").installRetention(route);
  require("./subscription").installSubscription(route);
  require("./business-settings").installBusinessSettings(route);
  require("./platform").installSupportGrants(route);
  const trust = require("./public-trust").publicTrust(config);
  require("./platform").installPlatform(app, db, trust);
  require("./storefront").installStorefront(app, db, route, config);
  require("./branches").installBranches(route);
  require("./inventory").installInventory(route);
  require("./agreements").installAgreements(route);
  require("./workforce").installWorkforce(route);
  require("./network").installNetwork(app, db, route, trust);
  require("./marketplace").installMarketplace(app, db, route, trust);
  require("./exchange").installExchange(route);
  require("./claims").installClaims(route, app, db);
  require("./cdp").installCdp(route, app, db);
  require("./automation").installAutomation(route);
  require("./growth").installGrowth(route);
  require("./campaigns").installCampaigns(route);
  require("./migration").installMigration(route);
  require("./acquisition").installPublicWaitlist(app, db, { trust });
  // SYS-03: in a synthetic-only deployment the registration page works end to end with a synthetic OTP channel (nothing is sent; @example.test only). Never installed elsewhere.
  if (trust.syntheticRegistration) {
    const inbox = require("./synthetic-inbox").sharedInbox(), { otp } = require("./integrations"), { rateLimit } = require("./auth");
    otp.clear(); otp.register(inbox.adapter);
    app.get("/api/public/beta/otp-inbox", async (req, res, next) => {
      try {
        await rateLimit(db.pool, `beta-inbox:${req.ip}`, 60, 3600, "TOO_MANY_REQUESTS");
        res.set("Cache-Control", "no-store").json({ latest: inbox.latest(String(req.query.to || "")) });
      } catch (e) { next(e); }
    });
  }
  require("./founding").installPublicFounding(app, db);
  require("./founding").installFounding(route);
  require("./public-profiles").installPublicDirectory(app, db, trust);
  require("./public-profiles").installProfileOwner(route);
  require("./monetization").installTenantMonetization(route);
  require("./merchant-credit").installTenantCredit(route);
  require("./integrations").installIntegrations(route, app, db);
  require("./representative").installRepresentative(route, config.origin);
  require("./analytics").installAnalytics(route);
  require("./dashboard").installDashboard(route);
  require("./service-area-groups").installServiceAreaGroups(route);
  require("./partner-analytics").installPartnerAnalytics(route);
  require("./maplinks").installMapLinks(route, { pool: db.pool });
  require("./scheduling/settings").installScheduling(route, { pool: db.pool });
  installJobs(route, { now: dependencies.now || (() => new Date()), pool: db.pool, limits: dependencies.limits });
  require("./booking-requests").installBookingRequests(route);
  require("./booking-series").installBookingSeries(route);
  require("./ops").install(app, db);
  // Release channel for the interface (no internal detail): lets the login screen state the deployment's restrictions BEFORE any submit.
  app.get("/api/public/release", (req, res) =>
    res.json({ ...(config.publicBeta
      ? { channel: "public-beta", signup_open: config.betaSignup === "synthetic", test_data_only: true, synthetic_otp_inbox: trust.syntheticRegistration }
      : { channel: config.mode === "staging" ? "restricted-uat" : "development", signup_open: true, test_data_only: trust.testData }),
      build_sha: releaseAssets.sha, asset_version: releaseAssets.version }));
  require("./mobile-links").installMobileLinks(app); // FF-MOBILE-01: app deep-link trust files (404 until the store identities are configured)
  app.get("/api/health", async (req, res, next) => {
    try {
      await db.pool.query("SELECT 1");
      res.json({ status: "ok" });
    } catch (e) {
      next(e);
    }
  });
  releaseAssets.install(app);
  // Legacy URLs remain usable by tabs opened before asset versioning.
  const legacyStatic = { dotfiles: "deny", index: false, cacheControl: false };
  app.use("/assets", express.static(path.join(__dirname, "../assets"), legacyStatic));
  app.use(express.static(path.join(__dirname, "../public"), legacyStatic));
  app.use((req, res) => res.status(404).json({ error: "NOT_FOUND" }));
  app.use((err, req, res, next) => {
    let status = err.status || 500,
      code = err.code || "INTERNAL_ERROR";
    if (err.code === "23505") {
      status = 409;
      code = "ALREADY_EXISTS";
    }
    if (["23503", "23514", "22P02", "22007", "22008"].includes(err.code)) {
      status = 400;
      code = "INVALID_REFERENCE_OR_VALUE";
    }
    // Domain rules enforced by database triggers raise a stable code as the message; surface it as a conflict.
    if (err.code === "23514" && (DOMAIN_ERRORS.has(err.message) || ["DISPATCH_SLOT_UNAVAILABLE","DISPATCH_SLOT_CHANGED","OUTSIDE_TRANSFER_WINDOW","OFFER_IMMUTABLE","OFFER_STATE_FINAL","TRANSFER_STATE_INVALID","JOB_TRANSFERRED",
      "CREDIT_INSUFFICIENT","SYNTHETIC_CREDIT_DISABLED","INVALID_CREDIT_COMMAND","CREDIT_TENANT_NOT_FOUND","CREDIT_GRANT_NOT_FOUND","CREDIT_GRANT_ALREADY_REVERSED","CREDIT_FEE_TERMS_INVALID","CREDIT_BOOKING_LINEAGE_INVALID"].includes(err.message))) {
      status = 409;
      code = err.message;
    }
    // Platform definer functions raise stable codes: 42501 = forbidden, 22023 = rejected request.
    if (err.code === "42501" && ["PLATFORM_FORBIDDEN", "SUPPORT_GRANT_REQUIRED", "DISCLOSURE_NOT_AUTHORIZED", "POLICY_SCOPE_REQUIRED", "POLICY_APPROVAL_NOT_ALLOWED", "POLICY_ACTIVATION_NOT_ALLOWED", "USAGE_CONTEXT_REQUIRED", "DISPATCH_PLATFORM_REQUIRED"].includes(err.message)) {
      status = 403;
      code = err.message;
    }
    if (err.code === "22023" && /^[A-Z_]{4,60}$/.test(err.message)) {
      status = 409;
      code = err.message;
    }
    // A row-level-security violation is an authorization failure, not a server error.
    if (err.code === "42501" && /row-level security/.test(err.message || "")) {
      status = 403;
      code = "FORBIDDEN";
    }
    if (err.code === "23P01") {
      status = 409;
      code = "CUSTOMER_SLOT_STALE";
    }
    if (["40001", "40P01", "55P03", "57014"].includes(err.code)) {
      status = 409;
      code = "RETRY_TRANSACTION";
    }
    if (status >= 500) {
      // Structured, redacted: schema object names only (never values), to make failures diagnosable.
      require("./ops").log("error", "Request failed", {
        method: req.method,
        path: req.route?.path || "unknown",
        code: err.code || err.name,
        table: err.table, constraint: err.constraint, routine: err.routine,
      });
      code = "INTERNAL_ERROR";
    }
    if (err.type === "entity.parse.failed") {
      status = 400;
      code = "INVALID_JSON";
    }
    if (status === 429 && Number.isInteger(err.retryAfter)) res.set("Retry-After", String(err.retryAfter));
    res.status(status).json({ error: code, ...(code === "PLAN_FEATURE_REQUIRED" ? { feature: err.feature } : {}) });
  });
  return app;
}
module.exports = { createApp };
