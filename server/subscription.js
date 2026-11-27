"use strict";
// M03 Phase B: plan entitlements and subscription state, enforced on the backend for every tenant request.
// A tenant without a subscription is UNMANAGED (local development and legacy tenants) unless the platform sets require_subscription.
// Nothing here invents a price, trial length or grace period: they come from plans and platform settings.
const { fail, integer, text, uuid } = require("./lib");

const FEATURES = ["multi_branch", "finance", "warranty", "retention", "notification_settings", "inventory", "storefront", "branding", "analytics", "custom_domain"];
const LIMITS = ["max_technicians", "max_branches", "max_jobs_per_month", "max_storage_mb"];
const FEATURE_ROUTES = [
  [/^\/api\/(quotations|invoices|credit-notes|payments|documents|finance|finance-settings|job-costs|compensation-records)(\/|$)/, "finance"],
  [/^\/api\/(warranties|warranty-policies|warranty-requests)(\/|$)/, "warranty"],
  [/^\/api\/(recurrence-rules|service-schedules|retention)(\/|$)/, "retention"],
  [/^\/api\/(notification-channels|notification-templates)(\/|$)/, "notification_settings"],
  [/^\/api\/(inventory|purchases|suppliers)(\/|$)/, "inventory"],
  [/^\/api\/(workforce|leave|holidays)(\/|$)/, "multi_branch"],
  [/^\/api\/storefront\/domain(\/|$)/, "custom_domain"],
  [/^\/api\/(storefront)(\/|$)/, "storefront"],
  [/^\/api\/(branding)(\/|$)/, "branding"],
  [/^\/api\/(analytics)(\/|$)/, "analytics"],
];
// Always reachable so a tenant can see and settle its own subscription, log out and export its data, whatever its state.
const ALWAYS = [/^\/api\/(logout|session|subscription|entitlements)(\/|$)/, /^\/api\/tenant\/export/];
const MS_DAY = 86400000;

async function platformSetting(db, key, fallback) {
  const row = (await db.query("SELECT value FROM platform_settings WHERE key=$1", [key])).rows[0];
  return row ? row.value : fallback;
}
function effectiveState(sub, plan, defaultGrace, now = new Date()) {
  if (sub.status === "SUSPENDED") return { state: "SUSPENDED", graceEnds: null };
  if (sub.status === "CANCELLED") return { state: "CANCELLED", graceEnds: null };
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
    storage_mb: await q("SELECT COALESCE(ceil(sum(octet_length(photo))/1048576.0),0)::int n FROM work_evidence WHERE tenant_id=$1"),
  };
}
const limitFor = (plan, key) => (plan?.limits && Number.isInteger(plan.limits[key]) ? plan.limits[key] : null);
async function entitlements(db, ctx, now = new Date()) {
  const row = (await db.query("SELECT s.*,p.code AS plan_code,p.name AS plan_name,p.features,p.limits,p.grace_days AS plan_grace,p.billing_period,p.price_satang FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [ctx.tenant_id])).rows[0];
  const required = (await platformSetting(db, "require_subscription", false)) === true;
  const mode = await platformSetting(db, "expired_mode", "READ_ONLY");
  if (!row) return { managed: false, required, state: required ? "NONE" : "UNMANAGED", writes: !required, reads: true, features: null, limits: {}, mode };
  const { state, graceEnds } = effectiveState(row, { grace_days: row.plan_grace }, await platformSetting(db, "default_grace_days", null), now);
  const writes = ["TRIAL", "ACTIVE", "PAST_DUE"].includes(state);
  return {
    managed: true, required, state, graceEnds, writes, reads: writes || mode !== "BLOCKED", mode,
    plan: { code: row.plan_code, name: row.plan_name, billing_period: row.billing_period, price_satang: row.price_satang },
    features: row.features, limits: row.limits, period_start: row.period_start, period_end: row.period_end, trial_ends_at: row.trial_ends_at, cancel_at_period_end: row.cancel_at_period_end, version: row.version,
  };
}
const featureOn = (e, feature) => !e.managed || e.features?.[feature] === true;
const featureOnPublic = featureOn;
// Called by the route wrapper for every authenticated tenant request.
async function enforce(db, ctx, req) {
  if (ALWAYS.some((r) => r.test(req.path))) return;
  const e = await entitlements(db, ctx);
  const write = !["GET", "HEAD"].includes(req.method);
  if (e.state === "NONE") fail(402, "SUBSCRIPTION_REQUIRED");
  if (write && !e.writes) fail(402, "SUBSCRIPTION_INACTIVE");
  if (!write && !e.reads) fail(402, "SUBSCRIPTION_INACTIVE");
  const needed = FEATURE_ROUTES.find(([re]) => re.test(req.path))?.[1];
  if (needed && !featureOn(e, needed)) fail(402, "PLAN_FEATURE_REQUIRED");
  if (!e.managed || req.method !== "POST") return;
  for (const [pattern, key, countSql] of [
    [/^\/api\/technicians$/, "max_technicians", "SELECT count(*)::int n FROM technicians WHERE tenant_id=$1"],
    [/^\/api\/branches$/, "max_branches", "SELECT count(*)::int n FROM branches WHERE tenant_id=$1"],
    [/^\/api\/jobs$/, "max_jobs_per_month", "SELECT count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone)"],
  ]) {
    if (!pattern.test(req.path)) continue;
    const limit = limitFor({ limits: e.limits }, key);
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
    return { managed: e.managed, state: e.state, features: e.features, writes: e.writes };
  });
  route("get", "/api/subscription", staff, async (db, req, ctx) => {
    const e = await entitlements(db, ctx);
    const events = ["owner", "admin", "accountant"].includes(ctx.role) ? (await db.query("SELECT at,actor_kind,action,detail FROM subscription_events WHERE tenant_id=$1 ORDER BY seq DESC LIMIT 50", [ctx.tenant_id])).rows : [];
    const invoices = ["owner", "admin", "accountant"].includes(ctx.role) ? (await db.query("SELECT id,number,amount_satang,status,due_date::text AS due_date,issued_at,paid_at,period_start,period_end FROM billing_invoices WHERE tenant_id=$1 ORDER BY issued_at DESC LIMIT 24", [ctx.tenant_id])).rows : [];
    const options = (await db.query("SELECT code,name,features,limits,billing_period,price_satang FROM plans WHERE active AND self_service ORDER BY name")).rows;
    return { ...e, usage: await usage(db, ctx.tenant_id), events, invoices, self_service_plans: options, known_features: FEATURES, known_limits: LIMITS };
  });
  // Self-service switching is allowed only to plans the platform explicitly flagged self_service and only if current usage fits.
  route("post", "/api/subscription/change", ["owner"], async (db, req, ctx) => {
    const target = (await db.query("SELECT * FROM plans WHERE code=$1 AND active AND self_service", [text(req.body.plan_code, 40)])).rows[0];
    if (!target) fail(404, "NOT_FOUND");
    const sub = (await db.query("SELECT * FROM subscriptions WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0];
    if (!sub) fail(409, "NO_SUBSCRIPTION");
    const over = exceeded(await usage(db, ctx.tenant_id), target);
    if (over.length) fail(409, "USAGE_EXCEEDS_PLAN");
    await db.query("UPDATE subscriptions SET plan_id=$2,version=version+1,updated_at=now() WHERE tenant_id=$1", [ctx.tenant_id, target.id]);
    await db.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'tenant',$2,'plan_changed_self_service',$3)", [ctx.tenant_id, ctx.user_id, { to: target.code }]);
    return { plan_code: target.code };
  });
  route("post", "/api/subscription/requests", ["owner", "admin"], async (db, req, ctx) => {
    const plan = (await db.query("SELECT code FROM plans WHERE code=$1 AND active", [text(req.body.plan_code, 40)])).rows[0];
    if (!plan) fail(404, "NOT_FOUND");
    await db.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'tenant',$2,'plan_change_requested',$3)", [ctx.tenant_id, ctx.user_id, { to: plan.code, note: String(req.body.note || "").slice(0, 500) }]);
    return { requested: plan.code };
  });
}
module.exports = { featureOnPublic, featureOn, FEATURES, LIMITS, entitlements, enforce, effectiveState, usage, exceeded, installSubscription, limitFor, platformSetting, MS_DAY };
