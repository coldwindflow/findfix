"use strict";
// M03 Phases B/H: platform administration. A separate identity and session (platform_admins/platform_sessions, cookie ff_platform),
// its own context kind 'platform' that never satisfies a tenant policy, narrow definer functions for every cross-tenant action,
// and append-only platform_audit. No impersonation, no customer data: the platform sees tenant configuration, counts and billing.
const { fail, text, integer, uuid, hash, token } = require("./lib");
const { signedContext } = require("./security-context");
const { passwordMatches, rateLimit } = require("./auth");
const sub = require("./subscription");

const COOKIE = "ff_platform";
const AGE = 8 * 3600;
const cookieValue = (req) => (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1] || "";
const setCookie = (res, value, age) => res.append("Set-Cookie", require("./config").sessionCookie(COOKIE, value, "/api/platform", age, res));
const PERIOD_MONTHS = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

function validatePlan(b, current = {}) {
  const features = {}, limits = {};
  for (const [k, v] of Object.entries(b.features ?? current.features ?? {})) {
    if (!sub.FEATURES.includes(k) || typeof v !== "boolean") fail(400, "INVALID_PLAN_FEATURES");
    features[k] = v;
  }
  for (const [k, v] of Object.entries(b.limits ?? current.limits ?? {})) {
    if (!sub.LIMITS.includes(k) || !(v === null || (Number.isInteger(v) && v >= 0 && v <= 1000000))) fail(400, "INVALID_PLAN_LIMITS");
    if (v !== null) limits[k] = v;
  }
  const pick = (key, fallback) => (b[key] === undefined ? fallback : b[key]);
  const nullableInt = (v, max) => (v === null || v === undefined ? null : integer(v, 0, max));
  const period = pick("billing_period", current.billing_period ?? "MONTHLY");
  if (!PERIOD_MONTHS[period]) fail(400, "INVALID_BILLING_PERIOD");
  return {
    name: text(pick("name", current.name), 100), description: String(pick("description", current.description ?? "")).slice(0, 1000), features, limits, billing_period: period,
    price_satang: nullableInt(pick("price_satang", current.price_satang ?? null), 2147483647), trial_days: nullableInt(pick("trial_days", current.trial_days ?? null), 365),
    grace_days: nullableInt(pick("grace_days", current.grace_days ?? null), 90), self_service: pick("self_service", current.self_service ?? false) === true, active: pick("active", current.active ?? true) !== false,
  };
}
function installPlatform(app, db, trust) {
  async function platformContext(client, req) {
    const secret = cookieValue(req);
    if (!secret) fail(401, "AUTH_REQUIRED");
    const sessionHash = hash(secret);
    await signedContext(client, { session_hash: sessionHash }, { kind: "auth", scope: "platform-session-read" });
    const s = (await client.query("SELECT s.user_id,s.csrf_token,a.role FROM platform_sessions s JOIN platform_admins a ON a.user_id=s.user_id AND a.active WHERE s.token_hash=$1 AND s.expires_at>now()", [sessionHash])).rows[0];
    if (!s) fail(401, "AUTH_REQUIRED");
    if (!["GET", "HEAD"].includes(req.method) && req.headers["x-csrf-token"] !== s.csrf_token) fail(403, "CSRF_REJECTED");
    await signedContext(client, { user_id: s.user_id, session_hash: sessionHash }, { kind: "platform", scope: "request" });
    return { user_id: s.user_id, role: s.role, session_hash: sessionHash, csrf_token: s.csrf_token };
  }
  function proute(method, url, allowed, handler) {
    app[method](url, async (req, res, next) => {
      try {
        const result = await db.tx(null, async (client) => {
          const ctx = await platformContext(client, req);
          if (!allowed.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
          return handler(client, req, ctx, res);
        });
        if (result && result.__raw) return res.status(200).set({ "Content-Type": result.__raw.type, "Content-Disposition": "inline", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" }).send(result.__raw.buffer);
        res.status(method === "post" ? 201 : 200).json(result);
      } catch (e) {
        next(e);
      }
    });
  }
  const audit = (client, ctx, action, tenant, detail = {}) =>
    client.query("INSERT INTO platform_audit(actor_id,action,tenant_id,detail) VALUES($1,$2,$3,$4)", [ctx.user_id, action, tenant, detail]);
  const addPeriod = async (client, from, period) => (await client.query("SELECT ($1::timestamptz + ($2::int||' months')::interval) AS t", [from, PERIOD_MONTHS[period]])).rows[0].t;
  const planByCode = async (client, code) => {
    const p = (await client.query("SELECT * FROM plans WHERE code=$1", [text(code, 40)])).rows[0];
    if (!p) fail(404, "NOT_FOUND");
    return p;
  };
  const openEnded = (t) => t === Infinity || String(t) === "infinity";
  // An authorized plan grant. Governed Free terms (price 0) are open-ended under the FREE_PLAN basis (this is also the downgrade back to Free).
  // Any other plan has a finite period: leaving an open-ended Free period starts a new period now; otherwise the current period is kept.
  const grantPlan = async (client, cur, plan, why, ctx, { record = true } = {}) => {
    const mon = require("./monetization");
    const inForce = (await mon.governance(client)) ? (await client.query("SELECT body FROM policy_versions WHERE id=public.plan_version_in_force($1)", [plan.code])).rows[0]?.body ?? null : null;
    const before = (await client.query("SELECT pv.body FROM subscriptions s LEFT JOIN policy_versions pv ON pv.id=s.plan_policy_version_id WHERE s.tenant_id=$1", [cur.tenant_id])).rows[0]?.body ?? null;
    let basis = "GRANT";
    if (plan.price_satang === 0 && inForce && Number(inForce.price_satang) === 0) {
      if (cur.status === "SUSPENDED") fail(409, "SUBSCRIPTION_SUSPENDED");
      basis = "FREE_PLAN";
      await client.query("UPDATE subscriptions SET plan_id=$2,status='ACTIVE',period_start=now(),period_end='infinity',trial_ends_at=NULL,cancel_at_period_end=false,activation_basis='FREE_PLAN',activation_ref=NULL,activation_reason=$3,activated_by=$4,activated_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1", [cur.tenant_id, plan.id, why, ctx.user_id]);
    } else if (openEnded(cur.period_end)) {
      const now = new Date();
      await client.query("UPDATE subscriptions SET plan_id=$2,period_start=$5,period_end=$6,activation_basis='GRANT',activation_ref=NULL,activation_reason=$3,activated_by=$4,activated_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1", [cur.tenant_id, plan.id, why, ctx.user_id, now, await addPeriod(client, now, plan.billing_period)]);
    } else {
      await client.query("UPDATE subscriptions SET plan_id=$2,activation_basis='GRANT',activation_ref=NULL,activation_reason=$3,activated_by=$4,activated_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1", [cur.tenant_id, plan.id, why, ctx.user_id]);
    }
    if (record && plan.id !== cur.plan_id) await mon.recordTerms(client, cur.tenant_id, plan.code, before && before.price_satang > 0 && inForce && inForce.price_satang < before.price_satang ? "DOWNGRADE" : "PINNED");
    return basis;
  };

  // --- session -------------------------------------------------------------------------------------------------------
  app.post("/api/platform/login", async (req, res, next) => {
    try {
      const mail = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      await rateLimit(db.pool, `platform-login:${req.ip}`, 10, 900);
      await rateLimit(db.pool, `platform-login:${hash(mail)}`, 10, 900);
      const out = await db.tx(null, async (client) => {
        await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "platform-login" });
        const r = (await client.query("SELECT u.id,u.password_hash,a.role FROM users u JOIN platform_admins a ON a.user_id=u.id AND a.active WHERE u.email=$1", [mail])).rows[0];
        // Same work for unknown accounts so timing does not reveal which emails are platform admins.
        if (!(await passwordMatches(req.body.password, r?.password_hash)) || !r) fail(401, "INVALID_CREDENTIALS");
        const secret = token(), csrf = token();
        await signedContext(client, { user_id: r.id }, { kind: "auth", scope: "platform-session-write" });
        await client.query("INSERT INTO platform_sessions(token_hash,user_id,csrf_token) VALUES($1,$2,$3)", [hash(secret), r.id, csrf]);
        return { secret, csrf_token: csrf, role: r.role };
      });
      setCookie(res, out.secret, AGE);
      res.status(201).json({ csrf_token: out.csrf_token, role: out.role });
    } catch (e) {
      next(e);
    }
  });
  proute("post", "/api/platform/logout", ["admin", "support"], async (client, req, ctx, res) => {
    await client.query("DELETE FROM platform_sessions WHERE token_hash=$1", [ctx.session_hash]);
    setCookie(res, "", 0);
    return { ok: true };
  });
  proute("get", "/api/platform/session", ["admin", "support"], async (client, req, ctx) => ({ user_id: ctx.user_id, role: ctx.role, csrf_token: ctx.csrf_token }));

  // --- plans ----------------------------------------------------------------------------------------------------------
  proute("get", "/api/platform/plans", ["admin", "support"], async (client) => ({ plans: (await client.query("SELECT * FROM plans ORDER BY created_at")).rows, known_features: sub.FEATURES, known_limits: sub.LIMITS }));
  proute("post", "/api/platform/plans", ["admin"], async (client, req, ctx) => {
    const p = validatePlan(req.body), code = text(req.body.code, 40);
    if (!/^[a-z0-9_-]{2,40}$/.test(code)) fail(400, "INVALID_PLAN_CODE");
    const r = await client.query("INSERT INTO plans(code,name,description,features,limits,billing_period,price_satang,trial_days,grace_days,self_service,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *", [code, p.name, p.description, p.features, p.limits, p.billing_period, p.price_satang, p.trial_days, p.grace_days, p.self_service, p.active]);
    await audit(client, ctx, "plan.created", null, { code });
    return r.rows[0];
  });
  proute("patch", "/api/platform/plans/:id", ["admin"], async (client, req, ctx) => {
    const cur = (await client.query("SELECT * FROM plans WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    if (req.body.expected_version !== cur.version) fail(409, "VERSION_CONFLICT");
    const p = validatePlan(req.body, cur);
    // M06: once policy governance is active, plan TERMS (features, limits, price, trial, grace, period) change only through versioned policies.
    if ((await require("./monetization").governance(client)) && ["features", "limits", "price_satang", "trial_days", "grace_days", "billing_period"].some((k) => req.body[k] !== undefined && JSON.stringify(req.body[k]) !== JSON.stringify(cur[k]))) fail(409, "POLICY_GOVERNANCE_ACTIVE");
    const r = await client.query("UPDATE plans SET name=$2,description=$3,features=$4,limits=$5,billing_period=$6,price_satang=$7,trial_days=$8,grace_days=$9,self_service=$10,active=$11,version=version+1 WHERE id=$1 RETURNING *", [cur.id, p.name, p.description, p.features, p.limits, p.billing_period, p.price_satang, p.trial_days, p.grace_days, p.self_service, p.active]);
    await audit(client, ctx, "plan.updated", null, { code: cur.code, version: r.rows[0].version });
    return r.rows[0];
  });

  // --- tenants, lifecycle and subscriptions ------------------------------------------------------------------------------
  proute("get", "/api/platform/tenants", ["admin", "support"], async (client) => {
    const stats = new Map((await client.query("SELECT * FROM public.platform_tenant_stats()")).rows.map((r) => [r.tenant_id, r]));
    const rows = (await client.query("SELECT t.id,t.name,t.slug,t.status,t.created_at,s.status AS sub_status,s.period_end,s.cancel_at_period_end,s.grace_days,p.code AS plan_code,p.grace_days AS plan_grace FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id=t.id LEFT JOIN plans p ON p.id=s.plan_id ORDER BY t.created_at")).rows;
    const defaultGrace = await sub.platformSetting(client, "default_grace_days", null);
    return rows.map((r) => ({ ...r, stats: stats.get(r.id) || null, subscription_state: r.sub_status ? sub.effectiveState({ status: r.sub_status, period_end: r.period_end, cancel_at_period_end: r.cancel_at_period_end, grace_days: r.grace_days }, { grace_days: r.plan_grace }, defaultGrace).state : null }));
  });
  proute("post", "/api/platform/tenants/:id/status", ["admin"], async (client, req) => {
    const before = (await client.query("SELECT public.platform_set_tenant_status($1,$2,$3) AS old", [uuid(req.params.id), String(req.body.status), String(req.body.reason ?? "")])).rows[0].old;
    return { from: before, to: req.body.status };
  });
  proute("post", "/api/platform/tenants/:id/tax-approval", ["admin"], async (client, req) => {
    if (typeof req.body.approved !== "boolean") fail(400, "INVALID_APPROVAL");
    await client.query("SELECT public.platform_set_tax_approval($1,$2,$3)", [uuid(req.params.id), req.body.approved, String(req.body.reference ?? "")]);
    return { approved: req.body.approved };
  });
  proute("post", "/api/platform/tenants/:id/channels", ["admin"], async (client, req) => {
    if (typeof req.body.active !== "boolean") fail(400, "INVALID_CHANNEL_CHANGE");
    await client.query("SELECT public.platform_set_channel($1,$2,$3,$4)", [uuid(req.params.id), String(req.body.channel), req.body.active, String(req.body.reason ?? "")]);
    return { channel: req.body.channel, active: req.body.active };
  });
  proute("post", "/api/platform/tenants/:id/subscription", ["admin"], async (client, req, ctx) => {
    const tenant = uuid(req.params.id), b = req.body, action = b.action;
    if (!(await client.query("SELECT 1 FROM tenants WHERE id=$1", [tenant])).rowCount) fail(404, "NOT_FOUND");
    const cur = (await client.query("SELECT * FROM subscriptions WHERE tenant_id=$1 FOR UPDATE", [tenant])).rows[0];
    const event = (name, detail = {}) => client.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'platform',$2,$3,$4)", [tenant, ctx.user_id, name, detail]);
    const reason = () => text(b.reason, 500);
    if (action === "start") {
      if (cur) fail(409, "SUBSCRIPTION_EXISTS");
      const plan = await planByCode(client, b.plan_code);
      if (!plan.active) fail(409, "PLAN_INACTIVE");
      // M04: a subscription is never created active for free: it starts as an approved trial or with an explicit, reasoned authorized grant.
      // A paying tenant is activated by a verified manual payment (billing invoice) afterwards.
      if (!["trial", "grant"].includes(b.mode)) fail(400, "ACTIVATION_BASIS_REQUIRED");
      const trial = b.mode === "trial";
      if (trial && plan.trial_days === null) fail(409, "TRIAL_NOT_CONFIGURED");
      const why = trial ? null : reason();
      const end = trial ? (await client.query("SELECT now()+($1::int||' days')::interval AS t", [plan.trial_days])).rows[0].t : await addPeriod(client, new Date(), plan.billing_period);
      await client.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,trial_ends_at,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,$3,now(),$4,$5,$6,$7,$8,now())", [tenant, plan.id, trial ? "TRIAL" : "ACTIVE", end, trial ? end : null, trial ? "TRIAL_APPROVED" : "GRANT", why, ctx.user_id]);
      await require("./monetization").recordTerms(client, tenant, plan.code, "PINNED"); // the terms in force are snapshotted when the subscription starts
      await event(trial ? "trial_started" : "subscription_started", { plan: plan.code, basis: trial ? "TRIAL_APPROVED" : "GRANT", reason: why });
    } else {
      if (!cur) fail(409, "NO_SUBSCRIPTION");
      if (action === "renew") {
        const plan = (await client.query("SELECT * FROM plans WHERE id=$1", [cur.plan_id])).rows[0];
        if (openEnded(cur.period_end)) fail(409, "OPEN_ENDED_NO_RENEWAL"); // Free has no period to renew; renewing would make it expire
        const from = new Date(cur.period_end) > new Date() ? cur.period_end : new Date();
        await client.query("UPDATE subscriptions SET status='ACTIVE',period_start=$2,period_end=$3,trial_ends_at=NULL,cancel_at_period_end=false,activation_basis='GRANT',activation_ref=NULL,activation_reason=$4,activated_by=$5,activated_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1", [tenant, from, await addPeriod(client, from, plan.billing_period), reason(), ctx.user_id]);
        await event("renewed", { reason: reason(), basis: "GRANT" });
      } else if (action === "change_plan") {
        const plan = await planByCode(client, b.plan_code);
        if (!plan.active) fail(409, "PLAN_INACTIVE");
        const u = (await client.query("SELECT * FROM public.platform_tenant_usage($1)", [tenant])).rows[0];
        if (sub.exceeded({ technicians: u.technicians, branches: u.branches, jobs_this_month: u.jobs_this_month, storage_mb: u.storage_mb }, plan).length) fail(409, "USAGE_EXCEEDS_PLAN");
        const basis = await grantPlan(client, cur, plan, reason(), ctx);
        await client.query("UPDATE plan_change_requests SET status='FULFILLED',fulfilled_basis='GRANT',decided_by=$3,decided_at=now(),decision_note=$4 WHERE tenant_id=$1 AND to_plan_id=$2 AND status='PENDING'", [tenant, plan.id, ctx.user_id, reason()]);
        await event("plan_changed", { to: plan.code, reason: reason(), basis });
      } else if (action === "suspend" || action === "resume" || action === "cancel") {
        const status = action === "suspend" ? "SUSPENDED" : action === "resume" ? "ACTIVE" : "CANCELLED";
        if (action === "cancel" && b.immediate !== true) await client.query("UPDATE subscriptions SET cancel_at_period_end=true,version=version+1,updated_at=now() WHERE tenant_id=$1", [tenant]);
        else await client.query("UPDATE subscriptions SET status=$2,version=version+1,updated_at=now() WHERE tenant_id=$1", [tenant, status]);
        await event(action, { reason: reason(), immediate: b.immediate === true });
      } else if (action === "set_grace") {
        const days = b.grace_days === null ? null : integer(b.grace_days, 0, 90);
        await client.query("UPDATE subscriptions SET grace_days=$2,version=version+1,updated_at=now() WHERE tenant_id=$1", [tenant, days]);
        await event("grace_changed", { grace_days: days, reason: reason() });
      } else fail(400, "INVALID_ACTION");
    }
    await audit(client, ctx, `subscription.${action}`, tenant, { plan: b.plan_code });
    return (await client.query("SELECT s.*,p.code AS plan_code FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [tenant])).rows[0];
  });

  require("./network-platform").install(proute, audit, trust);
  // --- plan requests (tenant selection) and their activation decisions -----------------------------------------------------------
  proute("get", "/api/platform/plan-requests", ["admin", "support"], async (client, req) =>
    (await client.query("SELECT r.id,r.tenant_id,t.name AS tenant_name,r.status,r.note,r.requested_at,r.decided_at,r.fulfilled_basis,f.code AS from_plan,p.code AS to_plan FROM plan_change_requests r JOIN tenants t ON t.id=r.tenant_id JOIN plans f ON f.id=r.from_plan_id JOIN plans p ON p.id=r.to_plan_id WHERE ($1::text IS NULL OR r.status=$1) ORDER BY r.requested_at DESC LIMIT 200", [req.query.status ? String(req.query.status) : null])).rows,
  );
  // Rejecting never changes entitlements; granting needs a recorded reason (an explicit authorized grant); a paid activation goes through the billing invoice instead.
  proute("post", "/api/platform/plan-requests/:id/decide", ["admin"], async (client, req, ctx) => {
    const r = (await client.query("SELECT * FROM plan_change_requests WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    if (r.status !== "PENDING") fail(409, "PLAN_REQUEST_FINAL");
    const why = text(req.body.reason, 500), decision = req.body.decision;
    if (decision === "REJECT") {
      await client.query("UPDATE plan_change_requests SET status='REJECTED',decided_by=$2,decided_at=now(),decision_note=$3 WHERE id=$1", [r.id, ctx.user_id, why]);
    } else if (decision === "GRANT" || decision === "TRIAL") {
      const plan = (await client.query("SELECT * FROM plans WHERE id=$1", [r.to_plan_id])).rows[0];
      if (!plan.active) fail(409, "PLAN_INACTIVE");
      const cur = (await client.query("SELECT * FROM subscriptions WHERE tenant_id=$1 FOR UPDATE", [r.tenant_id])).rows[0];
      if (!cur) fail(409, "NO_SUBSCRIPTION");
      const mon = require("./monetization");
      const gov = await mon.governance(client);
      const inForce = gov ? (await client.query("SELECT id,body FROM policy_versions WHERE id=public.plan_version_in_force($1)", [plan.code])).rows[0] : null;
      let upgradeConsent = null;
      if (inForce && inForce.body.price_satang > 0) {
        upgradeConsent = (await client.query("SELECT id FROM terms_consents WHERE tenant_id=$1 AND kind='UPGRADE' AND to_policy_version_id=$2 AND at>=$3 ORDER BY at DESC LIMIT 1", [r.tenant_id, inForce.id, r.requested_at])).rows[0]?.id ?? null;
        if (!upgradeConsent) fail(409, "UPGRADE_CONSENT_REQUIRED"); // paid terms need the tenant's explicit consent to exactly these terms
      }
      const before = (await client.query("SELECT pv.body FROM subscriptions s LEFT JOIN policy_versions pv ON pv.id=s.plan_policy_version_id WHERE s.tenant_id=$1", [r.tenant_id])).rows[0]?.body ?? null;
      const u = (await client.query("SELECT * FROM public.platform_tenant_usage($1)", [r.tenant_id])).rows[0];
      if (sub.exceeded({ technicians: u.technicians, branches: u.branches, jobs_this_month: u.jobs_this_month, storage_mb: u.storage_mb }, plan).length) fail(409, "USAGE_EXCEEDS_PLAN");
      if (decision === "TRIAL") {
        if (plan.trial_days === null) fail(409, "TRIAL_NOT_CONFIGURED");
        if (cur.status !== "TRIAL") fail(409, "TRIAL_NOT_ALLOWED");
        const end = (await client.query("SELECT now()+($1::int||' days')::interval AS t", [plan.trial_days])).rows[0].t;
        await client.query("UPDATE subscriptions SET plan_id=$2,period_end=$3,trial_ends_at=$3,activation_basis='TRIAL_APPROVED',activation_ref=NULL,activation_reason=$4,activated_by=$5,activated_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1", [r.tenant_id, plan.id, end, why, ctx.user_id]);
      } else {
        await grantPlan(client, cur, plan, why, ctx, { record: false });
      }
      const down = inForce && before && before.price_satang > 0 && inForce.body.price_satang < before.price_satang;
      await mon.recordTerms(client, r.tenant_id, plan.code, upgradeConsent ? "UPGRADE_CONSENT" : down ? "DOWNGRADE" : "PINNED", upgradeConsent);
      await client.query("UPDATE plan_change_requests SET status='FULFILLED',fulfilled_basis=$2,decided_by=$3,decided_at=now(),decision_note=$4 WHERE id=$1", [r.id, decision === "TRIAL" ? "TRIAL_APPROVED" : "GRANT", ctx.user_id, why]);
      await client.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'platform',$2,'plan_changed',$3)", [r.tenant_id, ctx.user_id, { to: plan.code, basis: decision, reason: why }]);
    } else fail(400, "INVALID_DECISION");
    await audit(client, ctx, "plan_request." + String(decision).toLowerCase(), r.tenant_id, { request: r.id });
    return { id: r.id, decision };
  });

  // --- manual billing ---------------------------------------------------------------------------------------------------
  proute("get", "/api/platform/billing-invoices", ["admin", "support"], async (client, req) =>
    (await client.query("SELECT b.*,b.due_date::text AS due_text,t.name AS tenant_name FROM billing_invoices b JOIN tenants t ON t.id=b.tenant_id WHERE ($1::text IS NULL OR b.status=$1) ORDER BY b.issued_at DESC LIMIT 200", [req.query.status ? String(req.query.status) : null])).rows,
  );
  proute("post", "/api/platform/tenants/:id/billing-invoices", ["admin"], async (client, req, ctx) => {
    const tenant = uuid(req.params.id);
    const s = (await client.query("SELECT s.*,s.plan_id AS current_plan_id,p.price_satang,p.billing_period FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1 FOR UPDATE", [tenant])).rows[0];
    if (!s) fail(409, "NO_SUBSCRIPTION");
    // An invoice may bill a different (requested) plan; paying it, once the platform confirms the payment, is what activates that plan.
    const target = req.body.plan_code ? await planByCode(client, req.body.plan_code) : null;
    if (target && !target.active) fail(409, "PLAN_INACTIVE");
    if (target && target.id !== s.plan_id) {
      const u = (await client.query("SELECT * FROM public.platform_tenant_usage($1)", [tenant])).rows[0];
      if (sub.exceeded({ technicians: u.technicians, branches: u.branches, jobs_this_month: u.jobs_this_month, storage_mb: u.storage_mb }, target).length) fail(409, "USAGE_EXCEEDS_PLAN");
      s.plan_id = target.id; s.price_satang = target.price_satang; s.billing_period = target.billing_period;
    }
    const change = !!target && target.id !== s.current_plan_id;
    // Under policy governance an invoice bills exactly the accepted terms: the pinned version for a renewal, or the version in force for a new plan,
    // which (when paid) the tenant must have consented to. The amount is that version's price; no other amount (no unapproved discount) is accepted.
    const mon = require("./monetization");
    let version = null, consent = null, authorized = s.price_satang;
    if (await mon.governance(client)) {
      version = change ? (await client.query("SELECT public.plan_version_in_force($1) AS id", [target.code])).rows[0].id : s.plan_policy_version_id;
      const body = version ? (await client.query("SELECT body FROM policy_versions WHERE id=$1", [version])).rows[0]?.body : null;
      if (!body || !Number.isSafeInteger(Number(body.price_satang))) fail(409, "PLAN_TERMS_REQUIRED");
      authorized = Number(body.price_satang);
      // Paid terms need the owner's consent to exactly this version: for a plan change, given after the current activation; for a renewal, unless an
      // invoice for this pinned version was already paid (a plan granted or trialled without consent cannot be billed on its own).
      const paidBefore = !change && (await client.query("SELECT 1 FROM billing_invoices WHERE tenant_id=$1 AND status='PAID' AND plan_policy_version_id=$2", [tenant, version])).rowCount > 0;
      if (authorized > 0 && !paidBefore) {
        consent = (await client.query("SELECT id FROM terms_consents WHERE tenant_id=$1 AND kind='UPGRADE' AND to_policy_version_id=$2 AND ($3::boolean OR at>=$4) ORDER BY at DESC LIMIT 1", [tenant, version, !change, s.activated_at])).rows[0]?.id ?? null;
        if (!consent) fail(409, "UPGRADE_CONSENT_REQUIRED");
      }
      if (req.body.amount_satang !== undefined && integer(req.body.amount_satang, 0, 2147483647) !== authorized) fail(409, "AMOUNT_NOT_AUTHORIZED");
    }
    const amount = req.body.amount_satang === undefined ? authorized : integer(req.body.amount_satang, 0, 2147483647);
    if (amount === null || amount === undefined) fail(409, "AMOUNT_REQUIRED"); // no invented price: the plan has none and none was given
    if (amount === 0) fail(409, "NOTHING_TO_BILL"); // Free terms are never invoiced
    // A renewal continues the current finite period; a new plan, or leaving an open-ended Free period, starts a finite period now.
    const start = change || openEnded(s.period_end) ? new Date() : new Date(s.period_end), end = await addPeriod(client, start, s.billing_period);
    const n = (await client.query("SELECT nextval('billing_number_seq') AS n")).rows[0].n;
    const r = await client.query("INSERT INTO billing_invoices(tenant_id,number,plan_id,period_start,period_end,amount_satang,due_date,issued_by,note,plan_policy_version_id,consent_id) VALUES($1,$2,$3,$4,$5,$6,now()::date+$7::int,$8,$9,$10,$11) RETURNING *",
      [tenant, `FFB${new Date().getUTCFullYear()}-${String(n).padStart(6, "0")}`, s.plan_id, start, end, amount, req.body.due_in_days === undefined ? 7 : integer(req.body.due_in_days, 0, 90), ctx.user_id, String(req.body.note ?? "").slice(0, 500), version, consent]);
    await audit(client, ctx, "billing_invoice.issued", tenant, { number: r.rows[0].number, amount_satang: amount, policy_version: version });
    return r.rows[0];
  });
  // Manual payment confirmation: money is received outside the system (real billing / PSP stays disabled). The confirming platform admin attests
  // that the funds were received and checked against the platform's account statement; a reference alone is never treated as verified funds.
  // Confirming activates exactly once; a reference can confirm one invoice only.
  proute("post", "/api/platform/billing-invoices/:id/confirm-payment", ["admin"], async (client, req, ctx) => {
    const inv = (await client.query("SELECT * FROM billing_invoices WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!inv) fail(404, "NOT_FOUND");
    if (inv.status !== "OPEN") fail(409, "BILLING_INVOICE_FINAL");
    if (req.body.funds_verified !== true) fail(409, "FUNDS_NOT_VERIFIED");
    const reference = text(req.body.reference, 200);
    const mon = require("./monetization");
    if ((await mon.governance(client)) && inv.issued_by === ctx.user_id) fail(409, "SECOND_ADMIN_REQUIRED"); // issuer and confirmer are different people
    if ((await client.query("SELECT 1 FROM billing_invoices WHERE public.payment_reference_key(payment_reference)=public.payment_reference_key($1)", [reference])).rowCount) fail(409, "PAYMENT_REFERENCE_USED");
    const s = (await client.query("SELECT * FROM subscriptions WHERE tenant_id=$1 FOR UPDATE", [inv.tenant_id])).rows[0];
    const planChange = s && s.plan_id !== inv.plan_id;
    if (planChange && inv.plan_policy_version_id) {
      const code = (await client.query("SELECT code FROM plans WHERE id=$1", [inv.plan_id])).rows[0].code;
      if ((await client.query("SELECT public.plan_version_in_force($1) AS id", [code])).rows[0].id !== inv.plan_policy_version_id) fail(409, "PLAN_TERMS_CHANGED"); // void and reissue
    }
    await client.query("UPDATE billing_invoices SET status='PAID',paid_at=now(),confirmed_by=$2,payment_reference=$3 WHERE id=$1", [inv.id, ctx.user_id, reference]);
    if (s) {
      // Only a renewal of the same live, finite period extends it. A new plan, a lapsed period, or leaving open-ended Free takes the invoice's own
      // finite period, so a paid subscription never inherits "no expiry".
      const extend = !planChange && !openEnded(s.period_end) && new Date(s.period_end) > new Date();
      await client.query(`UPDATE subscriptions SET status=CASE WHEN status='SUSPENDED' THEN status ELSE 'ACTIVE' END,plan_id=$2,${extend ? "period_end=GREATEST(period_end,$3)" : "period_start=$6,period_end=$3"},trial_ends_at=NULL,activation_basis='PAYMENT',activation_ref=$4,activation_reason=NULL,activated_by=$5,activated_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1`,
        extend ? [inv.tenant_id, inv.plan_id, inv.period_end, inv.id, ctx.user_id] : [inv.tenant_id, inv.plan_id, inv.period_end, inv.id, ctx.user_id, inv.period_start]);
      if (planChange) await mon.recordTerms(client, inv.tenant_id, (await client.query("SELECT code FROM plans WHERE id=$1", [inv.plan_id])).rows[0].code, inv.consent_id ? "UPGRADE_CONSENT" : "PINNED", inv.consent_id);
      await client.query("UPDATE plan_change_requests SET status='FULFILLED',fulfilled_basis='PAYMENT',decided_by=$3,decided_at=now(),decision_note=$4 WHERE tenant_id=$1 AND to_plan_id=$2 AND status='PENDING'", [inv.tenant_id, inv.plan_id, ctx.user_id, "payment " + inv.number]);
    }
    await client.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'platform',$2,'payment_confirmed',$3)", [inv.tenant_id, ctx.user_id, { number: inv.number, amount_satang: inv.amount_satang, reference, verification: "PLATFORM_ADMIN_ATTESTED" }]);
    await audit(client, ctx, "billing_invoice.paid", inv.tenant_id, { number: inv.number });
    return { id: inv.id, status: "PAID" };
  });
  proute("post", "/api/platform/billing-invoices/:id/void", ["admin"], async (client, req, ctx) => {
    const inv = (await client.query("SELECT * FROM billing_invoices WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!inv) fail(404, "NOT_FOUND");
    if (inv.status !== "OPEN") fail(409, "BILLING_INVOICE_FINAL");
    await client.query("UPDATE billing_invoices SET status='VOID',note=$2 WHERE id=$1", [inv.id, text(req.body.reason, 500)]);
    await audit(client, ctx, "billing_invoice.voided", inv.tenant_id, { number: inv.number });
    return { id: inv.id, status: "VOID" };
  });

  // --- settings, audit, health ------------------------------------------------------------------------------------------------
  proute("get", "/api/platform/settings", ["admin", "support"], async (client) => Object.fromEntries((await client.query("SELECT key,value FROM platform_settings")).rows.map((r) => [r.key, r.value])));
  proute("patch", "/api/platform/settings", ["admin"], async (client, req, ctx) => {
    const b = req.body, changes = {};
    if ("require_subscription" in b) { if (typeof b.require_subscription !== "boolean") fail(400, "INVALID_SETTING"); changes.require_subscription = b.require_subscription; }
    if ("expired_mode" in b) { if (!["READ_ONLY", "BLOCKED"].includes(b.expired_mode)) fail(400, "INVALID_SETTING"); changes.expired_mode = b.expired_mode; }
    if ("default_grace_days" in b) changes.default_grace_days = b.default_grace_days === null ? null : integer(b.default_grace_days, 0, 90);
    for (const [key, value] of Object.entries(changes)) await client.query("UPDATE platform_settings SET value=$2,updated_by=$3,updated_at=now() WHERE key=$1", [key, JSON.stringify(value), ctx.user_id]);
    await audit(client, ctx, "settings.changed", null, changes);
    return changes;
  });
  proute("get", "/api/platform/audit", ["admin", "support"], async (client) => (await client.query("SELECT seq,at,actor_id,action,tenant_id,detail FROM platform_audit ORDER BY seq DESC LIMIT 200")).rows);
  proute("get", "/api/platform/tenants/:id/audit", ["admin", "support"], async (client, req) => (await client.query("SELECT * FROM public.platform_read_tenant_audit($1,$2)", [uuid(req.params.id), 100])).rows);
  proute("get", "/api/platform/health", ["admin", "support"], async (client) => {
    const one = async (sql) => (await client.query(sql)).rows;
    return {
      database: "ok", server_time: (await one("SELECT now() AS t"))[0].t,
      tenants_by_status: Object.fromEntries((await one("SELECT status,count(*)::int n FROM tenants GROUP BY status")).map((r) => [r.status, r.n])),
      subscriptions_by_status: Object.fromEntries((await one("SELECT status,count(*)::int n FROM subscriptions GROUP BY status")).map((r) => [r.status, r.n])),
      open_billing_invoices: (await one("SELECT count(*)::int n FROM billing_invoices WHERE status='OPEN'"))[0].n,
      notifications: Object.fromEntries((await one("SELECT * FROM public.platform_notification_stats()")).map((r) => [r.status, r.total])),
    };
  });
}
// Tenant owners grant (and revoke) time-bound audit-read access to a named platform user; nothing else is ever shared.
function installSupportGrants(route) {
  route("get", "/api/support-grants", ["owner"], async (db, req, ctx) => (await db.query("SELECT id,platform_user,scope,expires_at,revoked_at,created_at FROM support_grants WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 50", [ctx.tenant_id])).rows);
  route("post", "/api/support-grants", ["owner"], async (db, req, ctx) => {
    const hours = integer(req.body.hours, 1, 168);
    const r = await db.query("INSERT INTO support_grants(tenant_id,platform_user,scope,granted_by,expires_at) VALUES($1,$2,'audit_read',$3,now()+($4::int||' hours')::interval) RETURNING id,platform_user,scope,expires_at", [ctx.tenant_id, uuid(req.body.platform_user), ctx.user_id, hours]);
    await require("./lib").audit(db, ctx, "support_grant.created", r.rows[0].id, { hours });
    return r.rows[0];
  });
  route("post", "/api/support-grants/:id/revoke", ["owner"], async (db, req, ctx) => {
    const r = await db.query("UPDATE support_grants SET revoked_at=now() WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await require("./lib").audit(db, ctx, "support_grant.revoked", r.rows[0].id);
    return { revoked: true };
  });
}
module.exports = { installPlatform, installSupportGrants, validatePlan };
