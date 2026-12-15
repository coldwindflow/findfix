"use strict";
// M03 Phase B: plan entitlements and subscription state, enforced on the backend for every tenant request.
// A tenant without a subscription is UNMANAGED (local development and legacy tenants) unless the platform sets require_subscription.
// Nothing here invents a price, trial length or grace period: they come from plans and platform settings.
const { fail, HttpError, integer, text, uuid } = require("./lib");

// profitability (FINDFIX-FINAL-COMMERCIAL-LAUNCH-001): job-cost / profitability analysis separated from basic financial documents, so Free keeps
// quotations, invoices, payments and documents while cost analysis can be a paid capability. A plan that does not state it inherits "finance" (unchanged behaviour).
const FEATURES = ["multi_branch", "finance", "profitability", "warranty", "retention", "notification_settings", "inventory", "storefront", "branding", "analytics", "custom_domain", "b2b_contracts", "workforce_skills", "provider_network", "claims", "growth", "booking_link", "public_profile"];
const LIMITS = ["max_technicians", "max_branches", "max_jobs_per_month", "max_storage_mb", "max_customers"];
const FEATURE_ROUTES = [
  [/^\/api\/(job-costs(\/|$)|finance\/jobs\/[^/]+\/profit$)/, "profitability"],
  [/^\/api\/dashboard\/money$/, "finance"],
  [/^\/api\/(quotations|invoices|credit-notes|payments|documents|finance|finance-settings|compensation-records)(\/|$)/, "finance"],
  [/^\/api\/(warranties|warranty-policies|warranty-requests)(\/|$)/, "warranty"],
  [/^\/api\/(recurrence-rules|service-schedules|retention)(\/|$)/, "retention"],
  [/^\/api\/(notification-channels|notification-templates)(\/|$)/, "notification_settings"],
  [/^\/api\/(inventory|purchases|suppliers)(\/|$)/, "inventory"],
  [/^\/api\/(workforce|leave|holidays)(\/|$)/, "multi_branch"],
  [/^\/api\/storefront\/domain(\/|$)/, "custom_domain"],
  [/^\/api\/(storefront)(\/|$)/, "storefront"],
  // FF-V5-03: /api/branding is basic branding (logo, display name, contact) on every plan; the paid "branding" feature is advanced
  // branding (custom colour, the branded customer/mobile app) and white-label, checked inside those routes.
  [/^\/api\/(analytics)(\/|$)/, "analytics"],
  [/^\/api\/(network|exchange)(\/|$)/, "provider_network"],
  [/^\/api\/(claims|reviews)(\/|$)/, "claims"],
  [/^\/api\/growth(\/|$)/, "growth"],
  [/^\/api\/(skills|certifications|teams|team-insights|membership-events)(\/|$)/, "workforce_skills"],
  [/^\/api\/(agreements|agreement-templates|agreement-schedules|sla-policies|sla|corporate-customers|representatives|corporate-reports|corporate-requests|rep)(\/|$)/, "b2b_contracts"],
];
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP02: which business-app page needs which plan feature, stated once here and served to the browser
// (GET /api/entitlements -> pages) so the menu can show a lock before a click. "api" is the request the page cannot load without the feature;
// test/sys02-px-pages.test.js checks that FEATURE_ROUTES resolves it to the same feature. "parts" are paid sections of a page that stays open.
// Pages not listed need no plan feature (their APIs are not feature-gated).
const PAGE_FEATURES = {
  finance: { feature: "finance", api: "/api/invoices", parts: { profit: "profitability" } },
  service: { feature: "warranty", api: "/api/warranties", parts: { schedules: "retention" } },
  storefront: { feature: "storefront", api: "/api/storefront/settings" },
  claims: { feature: "claims", api: "/api/claims" },
  network: { feature: "provider_network", api: "/api/network" },
  inventory: { feature: "inventory", api: "/api/inventory" },
  analytics: { feature: "analytics", api: "/api/analytics" },
  insights: { feature: "analytics", api: "/api/analytics" },
  growth: { feature: "growth", api: "/api/growth" },
  branches: { feature: "multi_branch", api: "/api/workforce" },
  workforce: { feature: "workforce_skills", api: "/api/skills" },
  b2b: { feature: "b2b_contracts", api: "/api/agreements" },
  corporate: { feature: "b2b_contracts", api: "/api/corporate-requests" },
  notifications: { feature: null, parts: { channels: "notification_settings" } },
};
const featureOfPath = (p) => FEATURE_ROUTES.find(([re]) => re.test(p))?.[1] ?? null;
// Always reachable so a tenant can see and settle its own subscription, log out and export its data, whatever its state.
const ALWAYS = [/^\/api\/(logout|session|subscription|entitlements)(\/|$)/, /^\/api\/export(\/|$)/];
const MS_DAY = 86400000;

async function platformSetting(db, key, fallback) {
  const row = (await db.query("SELECT value FROM platform_settings WHERE key=$1", [key])).rows[0];
  return row ? row.value : fallback;
}
function effectiveState(sub, plan, defaultGrace, now = new Date()) {
  if (sub.status === "SUSPENDED") return { state: "SUSPENDED", graceEnds: null };
  if (sub.status === "CANCELLED") return { state: "CANCELLED", graceEnds: null };
  // Free plan (activation basis FREE_PLAN): open-ended by design, no scheduled expiry.
  if (sub.period_end === Infinity || String(sub.period_end) === "infinity") return { state: sub.status, graceEnds: null };
  const end = new Date(sub.period_end);
  if (now <= end) return { state: sub.status, graceEnds: null };
  if (sub.cancel_at_period_end) return { state: "CANCELLED", graceEnds: null };
  const grace = sub.grace_days ?? plan.grace_days ?? defaultGrace ?? 0;
  const graceEnds = new Date(end.getTime() + grace * MS_DAY);
  return { state: now <= graceEnds ? "PAST_DUE" : "EXPIRED", graceEnds };
}
async function usage(db, tenantId) {
  const q = async (sql, args = [tenantId]) => (await db.query(sql, args)).rows[0].n;
  return {
    technicians: await q("SELECT count(*)::int n FROM technicians WHERE tenant_id=$1"),
    branches: await q("SELECT count(*)::int n FROM branches WHERE tenant_id=$1"),
    jobs_this_month: await q("SELECT count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone)"),
    // Same measure the storage enforcement trigger uses (work evidence photos + tenant assets), for the signed-in tenant only.
    storage_mb: await q("SELECT ceil(public.my_storage_bytes()/1048576.0)::int n", []),
  };
}
const limitFor = (plan, key) => (plan?.limits && Number.isInteger(plan.limits[key]) ? plan.limits[key] : null);
async function entitlements(db, ctx, now = new Date()) {
  const row = (await db.query("SELECT s.*,p.code AS plan_code,p.name AS plan_name,p.features,p.limits,p.grace_days AS plan_grace,p.billing_period,p.price_satang FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [ctx.tenant_id])).rows[0];
  const required = (await platformSetting(db, "require_subscription", false)) === true;
  const mode = await platformSetting(db, "expired_mode", "READ_ONLY");
  if (!row) return { managed: false, required, state: required ? "NONE" : "UNMANAGED", writes: !required, reads: true, features: null, limits: {}, mode };
  const { state, graceEnds } = effectiveState(row, { grace_days: row.plan_grace }, await platformSetting(db, "default_grace_days", null), now);
  // M06: a pinned plan version (grandfathered terms) governs features and limits; founding benefits can add to them. Legacy plans (no pin) use the plan row as before.
  const { termsFor, applyOverlay } = require("./monetization");
  const terms = await termsFor(db, ctx);
  const base = terms.pinned ? { features: terms.pinned.body.features || {}, limits: terms.pinned.body.limits || {}, price: terms.pinned.body.price_satang ?? null } : { features: row.features, limits: row.limits, price: row.price_satang };
  const merged = applyOverlay(base.features, base.limits, terms.overlay);
  const writes = ["TRIAL", "ACTIVE", "PAST_DUE"].includes(state);
  return {
    managed: true, required, state, graceEnds, writes, reads: writes || mode !== "BLOCKED", mode,
    plan: { code: row.plan_code, name: row.plan_name, billing_period: row.billing_period, price_satang: base.price },
    features: merged.features, limits: merged.limits, terms_version: terms.pinned?.version ?? null, period_start: row.period_start, period_end: row.period_end === Infinity || String(row.period_end) === "infinity" ? "infinity" : row.period_end, trial_ends_at: row.trial_ends_at, cancel_at_period_end: row.cancel_at_period_end, version: row.version,
  };
}
const featureOn = (e, feature) => !e.managed || (feature === "profitability" && e.features?.profitability === undefined ? e.features?.finance === true : e.features?.[feature] === true);
// Monthly job quota, enforced by the single booking engine for EVERY channel (customer app, staff, storefront customers, Marketplace, contracts,
// Network awards), not only on POST /api/jobs. Same rules as enforce(): a governed version must state the key; the advisory lock serializes counting.
// Existing jobs are never touched: reaching the quota only blocks NEW jobs (accepted work, history, warranty and export stay available).
async function jobQuota(db, ctx, additional = 1) {
  const e = await entitlements(db, ctx);
  if (!e.managed) return;
  if (e.terms_version !== null && e.limits?.max_jobs_per_month === undefined) fail(402, "QUOTA_NOT_CONFIGURED");
  const limit = limitFor({ limits: e.limits }, "max_jobs_per_month");
  if (limit === null) return;
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`quota:${ctx.tenant_id}:max_jobs_per_month`]);
  // FF-V5-03: a customer's booking request becomes a job only when the shop accepts it; pending, declined, withdrawn or expired requests never count.
  const n = (await db.query("SELECT count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone) AND (j.request_status IS NULL OR j.request_status='ACCEPTED')", [ctx.tenant_id])).rows[0].n;
  if (n + additional > limit) fail(402, "PLAN_LIMIT_REACHED");
}
const featureOnPublic = featureOn;
async function retentionEnabled(db, ctx) {
  const e = await entitlements(db, ctx);
  return e.writes && featureOn(e, "retention");
}
// Called by the route wrapper for every authenticated tenant request.
async function enforce(db, ctx, req) {
  if (ALWAYS.some((r) => r.test(req.path))) return;
  const e = await entitlements(db, ctx);
  const write = !["GET", "HEAD"].includes(req.method);
  if (e.state === "NONE") fail(402, "SUBSCRIPTION_REQUIRED");
  if (write && !e.writes) fail(402, "SUBSCRIPTION_INACTIVE");
  if (!write && !e.reads) fail(402, "SUBSCRIPTION_INACTIVE");
  const needed = FEATURE_ROUTES.find(([re]) => re.test(req.path))?.[1];
  if (needed && !featureOn(e, needed)) {
    const error = new HttpError(402, "PLAN_FEATURE_REQUIRED");
    error.feature = needed;
    throw error;
  }
  if (!e.managed || req.method !== "POST") return;
  for (const [pattern, key, countSql] of [
    [new RegExp("^/api/customers$"), "max_customers", "SELECT count(*)::int n FROM customers WHERE tenant_id=$1"],
    [/^\/api\/technicians$/, "max_technicians", "SELECT count(*)::int n FROM technicians WHERE tenant_id=$1"],
    [/^\/api\/branches$/, "max_branches", "SELECT count(*)::int n FROM branches WHERE tenant_id=$1"],
    // max_jobs_per_month is NOT checked here: jobQuota() runs inside createBooking() for every channel, after the calendar and idempotency locks.
    // Checking it here too took the quota lock BEFORE the calendar lock (opposite order to other channels: deadlock risk) and made an idempotent
    // replay of an already accepted booking fail once the quota filled.
  ]) {
    if (!pattern.test(req.path)) continue;
    // A pinned (governed) plan version must state each quota explicitly: an integer, or "UNLIMITED". A missing key is NOT unlimited.
    if (e.terms_version !== null && e.limits?.[key] === undefined) fail(402, "QUOTA_NOT_CONFIGURED");
    const limit = limitFor({ limits: e.limits }, key);
    // Concurrency: the lock is held until this transaction commits, so a second request for the same tenant and quota counts AFTER the first one is visible.
    if (limit !== null) await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`quota:${ctx.tenant_id}:${key}`]);
    if (limit !== null && (await db.query(countSql, [ctx.tenant_id])).rows[0].n >= limit) fail(402, "PLAN_LIMIT_REACHED");
  }
}
function exceeded(u, plan) {
  const checks = [["max_technicians", u.technicians], ["max_branches", u.branches], ["max_jobs_per_month", u.jobs_this_month], ["max_storage_mb", u.storage_mb]];
  return checks.filter(([key, value]) => limitFor(plan, key) !== null && value > limitFor(plan, key)).map(([key]) => key);
}
function installSubscription(route) {
  const staff = ["owner", "admin", "accountant", "dispatcher"];
  route("get", "/api/entitlements", [...staff, "technician", "customer"], async (db, req, ctx) => {
    const e = await entitlements(db, ctx);
    return { managed: e.managed, state: e.state, features: e.features, writes: e.writes, pages: PAGE_FEATURES };
  });
  route("get", "/api/subscription", staff, async (db, req, ctx) => {
    const e = await entitlements(db, ctx);
    const events = ["owner", "admin", "accountant"].includes(ctx.role) ? (await db.query("SELECT at,actor_kind,action,detail FROM subscription_events WHERE tenant_id=$1 ORDER BY seq DESC LIMIT 50", [ctx.tenant_id])).rows : [];
    const invoices = ["owner", "admin", "accountant"].includes(ctx.role) ? (await db.query("SELECT id,number,amount_satang,status,due_date::text AS due_date,issued_at,paid_at,period_start,period_end FROM billing_invoices WHERE tenant_id=$1 ORDER BY issued_at DESC LIMIT 24", [ctx.tenant_id])).rows : [];
    const options = (await db.query("SELECT code,name,features,limits,billing_period,price_satang FROM plans WHERE active AND self_service ORDER BY name")).rows;
    const plan_requests = ["owner", "admin", "accountant"].includes(ctx.role) ? (await db.query("SELECT r.id,r.status,r.note,r.requested_at,r.decided_at,r.fulfilled_basis,p.code AS to_plan FROM plan_change_requests r JOIN plans p ON p.id=r.to_plan_id WHERE r.tenant_id=$1 ORDER BY r.requested_at DESC LIMIT 20", [ctx.tenant_id])).rows : [];
    // SYS-01 FF-007: each plan's MARKETPLACE commission comes from the fee policies in force (never hard-coded); OWN jobs are exempt by construction.
    const policies = (await db.query("SELECT * FROM public.fee_policies_in_force()")).rows;
    const rateFor = (code) => { try { return require("./monetization").selectFeePolicy(policies, "MARKETPLACE", code)?.body.rate_bp ?? null; } catch { return null; } };
    for (const o of options) {
      o.marketplace_rate_bp = rateFor(o.code);
      // The governed terms in force for this plan (what a tenant would actually get), e.g. max_customers "UNLIMITED".
      const terms = (await db.query("SELECT body FROM public.policy_versions_for_plan($1)", [o.code])).rows[0]?.body;
      o.terms_limits = terms?.limits ?? null;
      if (terms) {
        o.terms_price_satang = terms.price_satang ?? null;
        o.terms_billing_period = terms.billing_period ?? "MONTHLY";
      }
      const candidate = { managed: true, features: terms ? terms.features || {} : o.features };
      o.available_features = FEATURES.filter(feature => featureOn(candidate, feature));
    }
    const customerCount = (await db.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1", [ctx.tenant_id])).rows[0].n;
    return { ...e, usage: { ...await usage(db, ctx.tenant_id), customers: customerCount }, events, invoices, plan_requests, self_service_plans: options, known_features: FEATURES, known_limits: LIMITS,
      marketplace_rate_bp: e.plan ? rateFor(e.plan.code) : null, own_commission_bp: 0 };
  });
  // M04: a tenant only SELECTS (requests) a plan. Entitlements change when the platform activates it: verified manual payment, approved trial
  // or an explicit authorized grant. Nothing in the tenant API changes plan_id, status or period.
  async function request(db, ctx, target, note, body) {
    const sub = (await db.query("SELECT * FROM subscriptions WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
    if (!sub) fail(409, "NO_SUBSCRIPTION");
    if (sub.plan_id === target.id) fail(409, "ALREADY_ON_PLAN");
    const over = exceeded(await usage(db, ctx.tenant_id), target);
    if (over.length) fail(409, "USAGE_EXCEEDS_PLAN");
    const consentId = await require("./monetization").captureUpgradeConsent(db, ctx, target, body || {});
    const r = (await db.query("INSERT INTO plan_change_requests(tenant_id,from_plan_id,to_plan_id,note,requested_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status", [ctx.tenant_id, sub.plan_id, target.id, String(note || "").slice(0, 500), ctx.user_id])).rows[0];
    await db.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'tenant',$2,'plan_change_requested',$3)", [ctx.tenant_id, ctx.user_id, { to: target.code }]);
    return { id: r.id, requested: target.code, status: r.status, activation: "PLATFORM_ACTIVATION_REQUIRED" };
  }
  route("post", "/api/subscription/change", ["owner", "admin"], async (db, req, ctx) => {
    const target = (await db.query("SELECT * FROM plans WHERE code=$1 AND active AND self_service", [text(req.body.plan_code, 40)])).rows[0];
    if (!target) fail(404, "NOT_FOUND");
    return request(db, ctx, target, req.body.note, req.body);
  });
  route("post", "/api/subscription/requests", ["owner", "admin"], async (db, req, ctx) => {
    const target = (await db.query("SELECT * FROM plans WHERE code=$1 AND active", [text(req.body.plan_code, 40)])).rows[0];
    if (!target) fail(404, "NOT_FOUND");
    return request(db, ctx, target, req.body.note, req.body);
  });
  route("post", "/api/subscription/requests/:id/cancel", ["owner", "admin"], async (db, req, ctx) => {
    const r = await db.query("UPDATE plan_change_requests SET status='CANCELLED' WHERE tenant_id=$1 AND id=$2 AND status='PENDING' RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { cancelled: true };
  });
}
module.exports = { PAGE_FEATURES, featureOfPath, FEATURE_ROUTES, jobQuota, featureOnPublic, featureOn, FEATURES, LIMITS, entitlements, retentionEnabled, enforce, effectiveState, usage, exceeded, installSubscription, limitFor, platformSetting, MS_DAY };
