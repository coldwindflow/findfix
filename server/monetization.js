"use strict";
// M06 Phases F, G, H: centralized, versioned monetization on the existing S09 plans/subscriptions/entitlements. Values are DATA in policy versions (draft -> approved -> active, effective-dated,
// rollback by a new version); sensitive steps need separate platform scopes and a second person (the DB enforces creator != approver). Subscriptions are pinned (grandfathered) and move to newer
// terms only with the tenant's explicit consent. Marketplace fees can never apply to OWN jobs or internal assignment. Real billing stays disabled: nothing here charges, pays out or invoices.
const { fail, text, integer, uuid } = require("./lib");
const sub = require("./subscription");
const { withEvent } = require("./security-context");

const KINDS = ["PLAN", "MARKETPLACE_FEE", "PROMOTION", "FOUNDING_BENEFIT", "USAGE_PRICE", "PARTNER_REWARD", "FAIR_EXPOSURE"];
const FEE_CHANNELS = ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"];
const optInt = (v, lo, hi) => (v === null || v === undefined ? null : integer(v, lo, hi));
function capabilityMaps(b) {
  const features = {}, limits = {};
  for (const [k, v] of Object.entries(b.features || {})) {
    if (!sub.FEATURES.includes(k)) fail(400, "UNKNOWN_CAPABILITY");
    if (typeof v !== "boolean") fail(400, "INVALID_POLICY");
    features[k] = v;
  }
  for (const [k, v] of Object.entries(b.limits || {})) {
    if (!sub.LIMITS.includes(k)) fail(400, "UNKNOWN_CAPABILITY");
    limits[k] = v === "UNLIMITED" ? "UNLIMITED" : integer(v, 0, 2147483647); // an unlimited entitlement must be written down; a missing key is NOT unlimited
  }
  return { features, limits };
}
// Validates a policy body for its kind; unknown capabilities are refused at configuration time and absent features are denied at runtime.
function validateBody(kind, b) {
  if (!KINDS.includes(kind) || !b || typeof b !== "object") fail(400, "INVALID_POLICY");
  if (kind === "PLAN") {
    const c = capabilityMaps(b);
    if (!["MONTHLY", "QUARTERLY", "YEARLY"].includes(b.billing_period ?? "MONTHLY")) fail(400, "INVALID_POLICY");
    return { ...c, price_satang: optInt(b.price_satang, 0, 2147483647), trial_days: optInt(b.trial_days, 0, 365), grace_days: optInt(b.grace_days, 0, 90), billing_period: b.billing_period ?? "MONTHLY" };
  }
  if (kind === "FOUNDING_BENEFIT") return { ...capabilityMaps(b), notes: b.notes ? text(b.notes, 500) : "" };
  if (kind === "MARKETPLACE_FEE") {
    if (!Array.isArray(b.applies_to) || !b.applies_to.length || b.applies_to.some((c) => !FEE_CHANNELS.includes(c))) fail(400, "FEE_POLICY_INVALID_SCOPE"); // OWN and internal assignment are never fee-bearing
    const rate = optInt(b.rate_bp, 0, 10000), fixed = optInt(b.fixed_satang, 0, 2147483647);
    if (rate === null && fixed === null) fail(400, "INVALID_POLICY");
    // Optional plan scope (Fair Share schedule, e.g. free 12%, business 10%, team 8%, enterprise by contract). Empty = the generic policy for plans without their own.
    if (b.plan_codes !== undefined && (!Array.isArray(b.plan_codes) || b.plan_codes.length > 20 || b.plan_codes.some((c) => !/^[a-z0-9_-]{2,40}$/.test(String(c))))) fail(400, "INVALID_POLICY");
    return { applies_to: [...new Set(b.applies_to)], rate_bp: rate, fixed_satang: fixed, basis: "AWARDED_PRICE", plan_codes: [...new Set(b.plan_codes || [])] };
  }
  if (kind === "PROMOTION") {
    const bp = optInt(b.discount_bp, 1, 10000), amt = optInt(b.discount_satang, 1, 2147483647);
    if ((bp === null) === (amt === null)) fail(400, "INVALID_POLICY");
    if (b.requires_code === true && !/^[A-Za-z0-9_-]{4,40}$/.test(String(b.code || ""))) fail(400, "INVALID_POLICY");
    const plans = Array.isArray(b.plan_codes) ? b.plan_codes.map((c) => text(c, 40)) : [];
    return { type: "PLAN_DISCOUNT", plan_codes: plans, discount_bp: bp, discount_satang: amt, duration_days: optInt(b.duration_days, 1, 3650), requires_code: b.requires_code === true, code: b.requires_code === true ? String(b.code) : null, max_redemptions: optInt(b.max_redemptions, 1, 1000000), new_tenant_days: optInt(b.new_tenant_days, 1, 3650) };
  }
  if (kind === "FAIR_EXPOSURE") {
    // Directory ordering is configuration, never a function of payment: the only key is the ordering rule.
    if (Object.keys(b).some((k) => k !== "ordering") || !["NEWEST", "NAME", "ROTATION_DAILY"].includes(b.ordering)) fail(400, "INVALID_POLICY");
    return { ordering: b.ordering };
  }
  if (kind === "USAGE_PRICE") {
    if (!/^[a-z0-9_]{2,40}$/.test(String(b.meter || ""))) fail(400, "INVALID_POLICY");
    return { meter: b.meter, unit_price_satang: integer(b.unit_price_satang, 0, 2147483647), included_qty: integer(b.included_qty ?? 0, 0, 2147483647), note: "configuration only: no usage charge is computed or billed" };
  }
  if (!/^[A-Z_]{3,40}$/.test(String(b.trigger || ""))) fail(400, "INVALID_POLICY");
  return { trigger: b.trigger, amount_satang: integer(b.amount_satang, 0, 2147483647), note: "configuration only: no payout exists" };
}
const needScope = async (client, scope) => { if (!(await client.query("SELECT public.has_platform_scope($1) AS ok", [scope])).rows[0].ok) fail(403, "SCOPE_REQUIRED"); };
const log = (client, id, action, ctx, detail = {}) => client.query("INSERT INTO policy_events(policy_id,action,actor_id,detail) VALUES($1,$2,$3,$4)", [id, action, ctx.user_id, detail]);
const governance = async (db) => (await db.query("SELECT value FROM platform_settings WHERE key='policy_governance_active'")).rows[0]?.value === true;

// The terms a tenant is actually entitled to: pinned plan version (or the plan head when legacy) plus any founding benefits (features OR-ed, limits the larger value).
async function termsFor(db, ctx) {
  const t = (await db.query("SELECT * FROM public.tenant_plan_terms()")).rows[0] || {};
  const overlay = (await db.query("SELECT public.tenant_founding_overlay() AS o")).rows[0].o || [];
  return { pinned: t.pinned_id ? { id: t.pinned_id, version: t.pinned_version, body: t.pinned_body, effective_from: t.pinned_from } : null, in_force: t.inforce_id ? { id: t.inforce_id, version: t.inforce_version, body: t.inforce_body } : null, overlay };
}
function applyOverlay(features, limits, overlay) {
  const f = { ...(features || {}) }, l = { ...(limits || {}) };
  for (const o of overlay) {
    for (const [k, v] of Object.entries(o.features || {})) if (v === true && sub.FEATURES.includes(k)) f[k] = true;
    for (const [k, v] of Object.entries(o.limits || {})) if (sub.LIMITS.includes(k) && Number.isInteger(v)) l[k] = Number.isInteger(l[k]) ? Math.max(l[k], v) : l[k]; // an unset limit stays unlimited
  }
  return { features: f, limits: l };
}
const priceAfterPromotion = (price, snap) => {
  if (price === null || price === undefined || !snap) return price ?? null;
  const b = snap.body || {};
  return Math.max(0, b.discount_bp ? price - Math.floor((price * b.discount_bp) / 10000) : price - (b.discount_satang || 0));
};

// History snapshot of the terms a subscription is pinned to (after a plan change, an upgrade or a consented adoption).
async function recordTerms(client, tenantId, planCode, reason, consentId = null) {
  const pin = (await client.query("SELECT plan_policy_version_id AS id FROM subscriptions WHERE tenant_id=$1", [tenantId])).rows[0]?.id ?? null;
  const snap = pin ? (await client.query("SELECT public.version_snapshot($1) AS s", [pin])).rows[0].s : null;
  await client.query("INSERT INTO subscription_terms_history(tenant_id,plan_code,policy_version_id,reason,snapshot,consent_id) VALUES($1,$2,$3,$4,$5,$6)", [tenantId, planCode, pin, reason, snap ?? { legacy_plan_head: true }, consentId]);
}
// Free-to-paid: when governance is active and the target plan's terms in force carry a price, the owner must consent to exactly those terms and that price.
async function captureUpgradeConsent(db, ctx, targetPlan, body) {
  if (!(await governance(db))) return null;
  const v = (await db.query("SELECT id,body,version FROM public.policy_versions_for_plan($1)", [targetPlan.code])).rows[0];
  if (!v || !(v.body.price_satang > 0)) return null;
  const c = body.consent;
  if (!c || c.accepted !== true) fail(409, "UPGRADE_CONSENT_REQUIRED");
  if (c.policy_version_id !== v.id || c.price_satang !== v.body.price_satang) fail(409, "TERMS_CHANGED");
  const cur = (await db.query("SELECT plan_policy_version_id AS id FROM subscriptions WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
  const r = (await db.query("INSERT INTO terms_consents(tenant_id,kind,from_policy_version_id,to_policy_version_id,shown_price_satang,consent_text,consented_by) VALUES($1,'UPGRADE',$2,$3,$4,$5,$6) RETURNING id", [ctx.tenant_id, cur?.id ?? null, v.id, v.body.price_satang, text(c.consent_text, 2000), ctx.user_id])).rows[0];
  return r.id;
}

function installPlatformMonetization(proute, audit) {
  const read = ["admin", "support"], write = ["admin"];
  proute("get", "/api/platform/policy-governance", read, async (client) => ({ policy_governance_active: await governance(client), real_billing_enabled: (await client.query("SELECT value FROM platform_settings WHERE key='real_billing_enabled'")).rows[0]?.value === true, kinds: KINDS, known_features: sub.FEATURES, known_limits: sub.LIMITS,
    note: "Both switches are owner-only and cannot be changed through any API. While governance is inactive, legacy plan editing keeps working and policies are drafts only. Real billing is never performed by this application." }));
  proute("get", "/api/platform/policies", read, async (client, req) => (await client.query("SELECT id,kind,policy_key,version,status,body,note,effective_from,effective_to,rollback_of,created_by,created_at,approved_by,approved_at,activated_by,activated_at FROM policy_versions WHERE ($1::text IS NULL OR kind=$1) AND ($2::text IS NULL OR policy_key=$2) ORDER BY kind,policy_key,version DESC LIMIT 300", [req.query.kind ? String(req.query.kind) : null, req.query.key ? String(req.query.key) : null])).rows);
  proute("get", "/api/platform/policies/:id/events", read, async (client, req) => (await client.query("SELECT seq,at,action,actor_id,detail FROM policy_events WHERE policy_id=$1 ORDER BY seq", [uuid(req.params.id)])).rows);
  proute("post", "/api/platform/policies", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_EDIT");
    const body = validateBody(req.body.kind, req.body.body);
    const key = text(req.body.policy_key, 60);
    if (!/^[a-z0-9_-]{2,60}$/.test(key)) fail(400, "INVALID_POLICY");
    if (req.body.kind === "FAIR_EXPOSURE" && key !== "directory") fail(400, "INVALID_POLICY");
    if (req.body.kind === "PLAN" && !(await client.query("SELECT 1 FROM plans WHERE code=$1", [key])).rowCount) fail(404, "PLAN_NOT_FOUND"); // a plan policy extends an existing plan, never creates a second pricing store
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["policy:" + req.body.kind + ":" + key]);
    const next = (await client.query("SELECT COALESCE(max(version),0)+1 AS v FROM policy_versions WHERE kind=$1 AND policy_key=$2", [req.body.kind, key])).rows[0].v;
    const r = (await client.query("INSERT INTO policy_versions(kind,policy_key,version,body,note,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,kind,policy_key,version,status", [req.body.kind, key, next, body, req.body.note ? text(req.body.note, 500) : null, ctx.user_id])).rows[0];
    await log(client, r.id, "drafted", ctx);
    await audit(client, ctx, "policy.drafted", null, { kind: r.kind, key, version: r.version });
    return r;
  });
  proute("patch", "/api/platform/policies/:id", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_EDIT");
    const cur = (await client.query("SELECT * FROM policy_versions WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    if (cur.status !== "DRAFT") fail(409, "POLICY_NOT_DRAFT");
    const body = validateBody(cur.kind, req.body.body ?? cur.body);
    await client.query("UPDATE policy_versions SET body=$2,note=$3 WHERE id=$1", [cur.id, body, req.body.note !== undefined ? text(req.body.note, 500) : cur.note]);
    // The database records the editing actor with the draft mutation.
    return { id: cur.id, status: "DRAFT" };
  });
  const decide = (action, status) => proute("post", `/api/platform/policies/:id/${action}`, write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_APPROVE");
    const cur = (await client.query("SELECT * FROM policy_versions WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    if (cur.status !== "DRAFT") fail(409, "POLICY_NOT_DRAFT");
    await client.query("UPDATE policy_versions SET status=$2,approved_by=$3 WHERE id=$1", [cur.id, status, ctx.user_id]);
    await log(client, cur.id, action, ctx, { note: req.body.note ? text(req.body.note, 300) : undefined });
    await audit(client, ctx, "policy." + action, null, { id: cur.id });
    return { id: cur.id, status };
  });
  decide("approve", "APPROVED");
  decide("reject", "REJECTED");
  // Activation sets the window. The previous version keeps governing until the new one takes effect (no retroactive change); existing PLAN subscriptions are pinned to the version they had.
  proute("post", "/api/platform/policies/:id/activate", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_ACTIVATE");
    if (!(await governance(client))) fail(409, "POLICY_GOVERNANCE_INACTIVE");
    const cur = (await client.query("SELECT * FROM policy_versions WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    if (cur.status !== "APPROVED") fail(409, "POLICY_NOT_APPROVED");
    if (cur.kind === "PARTNER_REWARD" && (await client.query("SELECT value FROM platform_settings WHERE key='rewards_approved'")).rows[0]?.value !== true) fail(409, "REWARDS_NOT_APPROVED");
    const from = req.body.effective_from ? new Date(req.body.effective_from) : new Date();
    if (Number.isNaN(+from)) fail(400, "INVALID_DATE");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["policy:" + cur.kind + ":" + cur.policy_key]);
    const prior = (await client.query("SELECT * FROM policy_versions WHERE kind=$1 AND policy_key=$2 AND status='ACTIVE' AND (effective_to IS NULL OR effective_to>$3) ORDER BY version DESC LIMIT 1 FOR UPDATE", [cur.kind, cur.policy_key, from])).rows[0];
    let priorInForce = null;
    if (prior) {
      if (new Date(prior.effective_from) > from) fail(409, "POLICY_OVERLAP");
      await client.query("UPDATE policy_versions SET effective_to=$2 WHERE id=$1", [prior.id, from]);
      priorInForce = prior;
    }
    const wasRollback = !!cur.rollback_of;
    if (cur.kind === "PLAN") {
      // Grandfathering: subscriptions on this plan that are not pinned yet keep the previous terms (or, for legacy plans, the plan head as it stands).
      const code = cur.policy_key;
      const unpinned = (await client.query("SELECT s.tenant_id FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE p.code=$1 AND s.plan_policy_version_id IS NULL", [code])).rows;
      let baselineId = null;
      if (unpinned.length && !priorInForce) {
        // legacy plan without a governed version: freeze the plan head as it stands as a system-created baseline so subscribers' terms stay explicit and unchanged
        const head = (await client.query("SELECT features,limits,price_satang,trial_days,grace_days,billing_period FROM plans WHERE code=$1", [code])).rows[0];
        // legacy semantics (missing quota = unlimited) are written down explicitly so the grandfathered terms are unchanged AND unambiguous
        head.limits = Object.fromEntries(sub.LIMITS.map((k) => [k, Number.isInteger(head.limits?.[k]) ? head.limits[k] : "UNLIMITED"]));
        baselineId = await withEvent(client, "policy_baseline", async () => (await client.query("INSERT INTO policy_versions(kind,policy_key,version,status,body,note,effective_from,effective_to,created_by,approved_by,activated_by,activated_at,approved_at) VALUES('PLAN',$1,0,'ACTIVE',$2,'baseline of the legacy plan head before the first governed version',$3,$4,$5,$6,$6,now(),now()) RETURNING id", [code, head, new Date(0), from, "00000000-0000-0000-0000-000000000000", ctx.user_id])).rows[0].id);
      }
      for (const s of unpinned) {
        const pinId = priorInForce?.id ?? baselineId;
        await client.query("UPDATE subscriptions SET plan_policy_version_id=$2 WHERE tenant_id=$1", [s.tenant_id, pinId]);
        const snap = (await client.query("SELECT public.version_snapshot($1) AS s", [pinId])).rows[0].s;
        await client.query("INSERT INTO subscription_terms_history(tenant_id,plan_code,policy_version_id,reason,snapshot) VALUES($1,$2,$3,'GRANDFATHERED',$4)", [s.tenant_id, code, pinId, snap ?? {}]);
      }
    }
    await client.query("UPDATE policy_versions SET status='ACTIVE',effective_from=$2,activated_by=$3 WHERE id=$1", [cur.id, from, ctx.user_id]);
    if (wasRollback && priorInForce) await client.query("UPDATE policy_versions SET status='ROLLED_BACK',rollback_reason=$2 WHERE id=$1", [priorInForce.id, cur.note ? text(cur.note, 300) : "rolled back"]);
    if (cur.kind === "PLAN" && from <= new Date(Date.now() + 1000)) {
      const b = cur.body;
      await client.query("UPDATE plans SET features=$2,limits=$3,price_satang=$4,trial_days=$5,grace_days=$6,billing_period=$7,version=version+1 WHERE code=$1", [cur.policy_key, b.features, b.limits, b.price_satang, b.trial_days, b.grace_days, b.billing_period]); // the plan row mirrors the version now in force
    }
    await log(client, cur.id, "activated", ctx, { effective_from: from, supersedes: priorInForce?.id ?? null });
    await audit(client, ctx, "policy.activated", null, { id: cur.id, kind: cur.kind, key: cur.policy_key, version: cur.version });
    return { id: cur.id, status: "ACTIVE", effective_from: from, supersedes: priorInForce?.id ?? null, note: "Existing subscriptions keep the terms they were pinned to; nothing is applied retroactively." };
  });
  // Rollback = restore the previous version's content as a NEW version that goes through approval again (history is never rewritten).
  proute("post", "/api/platform/policies/:id/rollback", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_EDIT");
    const cur = (await client.query("SELECT * FROM policy_versions WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!cur || cur.status !== "ACTIVE") fail(404, "NOT_FOUND");
    const prev = (await client.query("SELECT * FROM policy_versions WHERE kind=$1 AND policy_key=$2 AND version<$3 AND status IN ('ACTIVE','ROLLED_BACK') ORDER BY version DESC LIMIT 1", [cur.kind, cur.policy_key, cur.version])).rows[0];
    if (!prev) fail(409, "NO_PREVIOUS_VERSION");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["policy:" + cur.kind + ":" + cur.policy_key]);
    const next = (await client.query("SELECT max(version)+1 AS v FROM policy_versions WHERE kind=$1 AND policy_key=$2", [cur.kind, cur.policy_key])).rows[0].v;
    const reason = text(req.body.reason, 300);
    const r = (await client.query("INSERT INTO policy_versions(kind,policy_key,version,body,note,rollback_of,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,version,status", [cur.kind, cur.policy_key, next, prev.body, reason, prev.id, ctx.user_id])).rows[0];
    await log(client, r.id, "rollback_drafted", ctx, { restores: prev.id, supersedes: cur.id, reason });
    await audit(client, ctx, "policy.rollback_drafted", null, { id: r.id });
    return { ...r, restores_version: prev.version, next: "approve then activate (a second person approves)" };
  });
  // Legacy plan edits are closed for terms once governance is active (names/flags remain editable by the existing route).
  proute("get", "/api/platform/promotions/redemptions", read, async (client) => (await client.query("SELECT r.id,r.policy_key,r.tenant_id,t.name AS tenant_name,r.status,r.redeemed_at,r.snapshot FROM promotion_redemptions r JOIN tenants t ON t.id=r.tenant_id ORDER BY r.redeemed_at DESC LIMIT 200")).rows);
  proute("post", "/api/platform/promotions/redemptions/:id/reverse", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_ACTIVATE");
    const r = await client.query("UPDATE promotion_redemptions SET status='REVERSED',reversed_by=$2,reversed_at=now(),reversal_reason=$3 WHERE id=$1 AND status='REDEEMED' RETURNING tenant_id,policy_key", [uuid(req.params.id), ctx.user_id, text(req.body.reason, 300)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(client, ctx, "promotion.reversed", r.rows[0].tenant_id, { key: r.rows[0].policy_key });
    return { reversed: true };
  });
  // Referral credit attribution: an eligibility RECORD (never a payment). One credit per referred tenant; no self referral; no referral cycles; reversible with a reason.
  proute("get", "/api/platform/referral-credits", read, async (client) => {
    await needScope(client, "MONETIZATION_EDIT");
    return (await client.query("SELECT r.referred_tenant,t.name AS referred_name,r.referrer_tenant,r.referrer_waitlist_entry IS NOT NULL AS from_waitlist,r.code,r.at,r.reversed_at,r.reversal_reason FROM referral_credits r JOIN tenants t ON t.id=r.referred_tenant ORDER BY r.at DESC LIMIT 300")).rows;
  });
  proute("post", "/api/platform/referral-credits", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_EDIT");
    const referred = uuid(req.body.referred_tenant), code = text(req.body.code, 40);
    if (!(await client.query("SELECT 1 FROM tenants WHERE id=$1", [referred])).rowCount) fail(404, "NOT_FOUND");
    let referrerTenant = null, entry = null;
    if (req.body.kind === "TENANT") {
      referrerTenant = (await client.query("SELECT id FROM tenants WHERE slug=$1", [code])).rows[0]?.id ?? fail(404, "REFERRER_NOT_FOUND");
      if (referrerTenant === referred) fail(409, "SELF_REFERRAL");
      if ((await client.query("SELECT 1 FROM referral_credits WHERE referred_tenant=$1 AND referrer_tenant=$2 AND reversed_at IS NULL", [referrerTenant, referred])).rowCount) fail(409, "REFERRAL_CYCLE");
    } else if (req.body.kind === "WAITLIST") {
      await needScope(client, "WAITLIST_ADMIN"); // attributing a waitlist referral reveals the waitlist link
      entry = (await client.query("SELECT id FROM waitlist_entries WHERE ref_code=$1 AND erased_at IS NULL", [code])).rows[0]?.id ?? fail(404, "REFERRER_NOT_FOUND");
    } else fail(400, "INVALID_KIND");
    try {
      await client.query("INSERT INTO referral_credits(referred_tenant,referrer_tenant,referrer_waitlist_entry,code,recorded_by) VALUES($1,$2,$3,$4,$5)", [referred, referrerTenant, entry, code, ctx.user_id]);
    } catch (e) {
      if (e.code === "23505") fail(409, "ALREADY_CREDITED"); // one credit per referred tenant, ever (reversal does not allow a second credit)
      throw e;
    }
    await audit(client, ctx, "referral_credit.recorded", referred, { kind: req.body.kind });
    return { referred_tenant: referred, status: "RECORDED", reward: "none: eligibility record only; rewards and payouts are disabled" };
  });
  proute("post", "/api/platform/referral-credits/:tenant/reverse", write, async (client, req, ctx) => {
    await needScope(client, "MONETIZATION_ACTIVATE");
    const r = await client.query("UPDATE referral_credits SET reversed_at=now(),reversed_by=$2,reversal_reason=$3 WHERE referred_tenant=$1 AND reversed_at IS NULL RETURNING referred_tenant", [uuid(req.params.tenant), ctx.user_id, text(req.body.reason, 300)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(client, ctx, "referral_credit.reversed", r.rows[0].referred_tenant, {});
    return { reversed: true };
  });
  proute("get", "/api/platform/usage-overview", read, async (client) => (await client.query("SELECT meter,count(DISTINCT tenant_id)::int AS tenants,sum(qty)::bigint AS total FROM usage_counters WHERE period_start>=date_trunc('month',now())::date GROUP BY 1 ORDER BY 1")).rows);
}

function installTenantMonetization(route) {
  const admins = ["owner", "admin"], viewers = ["owner", "admin", "accountant"];
  const consentText = (b) => text(b.consent_text, 2000);
  route("get", "/api/subscription/terms", viewers, async (db, req, ctx) => {
    const t = await termsFor(db, ctx);
    const e = await sub.entitlements(db, ctx);
    const history = (await db.query("SELECT seq,at,plan_code,reason,snapshot FROM subscription_terms_history WHERE tenant_id=$1 ORDER BY seq DESC LIMIT 50", [ctx.tenant_id])).rows;
    const promo = (await db.query("SELECT id,policy_key,status,redeemed_at,snapshot FROM promotion_redemptions WHERE tenant_id=$1 AND status='REDEEMED' ORDER BY redeemed_at DESC LIMIT 1", [ctx.tenant_id])).rows[0] || null;
    const base = t.pinned?.body?.price_satang ?? e.plan?.price_satang ?? null;
    return {
      managed: e.managed, plan: e.plan?.code ?? null, pinned_terms: t.pinned, newer_terms_available: !!(t.in_force && t.pinned && t.in_force.id !== t.pinned.id && t.in_force.version > t.pinned.version) ? t.in_force : null,
      founding_benefits: t.overlay.length, promotion: promo, price_satang: base, effective_price_satang: priceAfterPromotion(base, promo?.snapshot), history,
      note: "Terms stay as pinned until you consent to newer ones. Billing is manual; this page never charges.",
    };
  });
  // Explicit consent to move to newer terms (the price shown must match the terms being adopted).
  route("post", "/api/subscription/adopt-terms", admins, async (db, req, ctx) => {
    const t = await termsFor(db, ctx);
    if (!t.in_force || !t.pinned || t.in_force.version <= t.pinned.version) fail(409, "NO_NEWER_TERMS");
    if (req.body.policy_version_id !== t.in_force.id) fail(409, "TERMS_CHANGED");
    if (req.body.price_satang !== (t.in_force.body.price_satang ?? null)) fail(409, "TERMS_CHANGED");
    if (req.body.accepted !== true) fail(400, "CONSENT_REQUIRED");
    const code = (await db.query("SELECT p.code FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [ctx.tenant_id])).rows[0].code;
    const c = (await db.query("INSERT INTO terms_consents(tenant_id,kind,from_policy_version_id,to_policy_version_id,shown_price_satang,consent_text,consented_by) VALUES($1,'ADOPT_TERMS',$2,$3,$4,$5,$6) RETURNING id", [ctx.tenant_id, t.pinned.id, t.in_force.id, t.in_force.body.price_satang ?? null, consentText(req.body), ctx.user_id])).rows[0];
    if (!(await db.query("SELECT public.adopt_plan_terms($1) AS ok", [t.in_force.id])).rows[0].ok) fail(409, "NO_NEWER_TERMS");
    await db.query("INSERT INTO subscription_terms_history(tenant_id,plan_code,policy_version_id,reason,snapshot,consent_id) VALUES($1,$2,$3,'ADOPT_TERMS',$4,$5)", [ctx.tenant_id, code, t.in_force.id, { version: t.in_force.version, body: t.in_force.body }, c.id]);
    await db.query("INSERT INTO subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES($1,'tenant',$2,'terms_adopted',$3)", [ctx.tenant_id, ctx.user_id, { version: t.in_force.version }]);
    return { adopted: t.in_force.version, consent_id: c.id };
  });
  route("get", "/api/subscription/plan-terms/:code", viewers, async (db, req) => {
    const code = text(req.params.code, 40);
    const v = (await db.query("SELECT id,version,body FROM public.policy_versions_for_plan($1)", [code])).rows[0];
    return v ? { governed: true, policy_version_id: v.id, version: v.version, price_satang: v.body.price_satang ?? null, billing_period: v.body.billing_period ?? "MONTHLY", features: v.body.features, limits: v.body.limits } : { governed: false };
  });
  route("get", "/api/promotions", viewers, async (db, req, ctx) => {
    const plan = (await db.query("SELECT p.code,t.created_at FROM subscriptions s JOIN plans p ON p.id=s.plan_id JOIN tenants t ON t.id=s.tenant_id WHERE s.tenant_id=$1", [ctx.tenant_id])).rows[0];
    const rows = (await db.query("SELECT * FROM public.promotions_in_force()")).rows;
    const mine = new Set((await db.query("SELECT policy_key FROM promotion_redemptions WHERE tenant_id=$1", [ctx.tenant_id])).rows.map((r) => r.policy_key));
    return rows.filter((p) => !mine.has(p.policy_key) && (!p.body.plan_codes.length || (plan && p.body.plan_codes.includes(plan.code)))).map((p) => ({ policy_key: p.policy_key, version: p.version, requires_code: p.body.requires_code, discount_bp: p.body.discount_bp, discount_satang: p.body.discount_satang, duration_days: p.body.duration_days }));
  });
  route("post", "/api/promotions/redeem", admins, async (db, req, ctx) => {
    const key = text(req.body.policy_key, 60);
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["promo:" + key]); // serializes redemption counting per promotion
    const p = (await db.query("SELECT * FROM public.promotion_in_force($1)", [key])).rows[0];
    if (!p) fail(404, "PROMOTION_NOT_AVAILABLE");
    const b = p.body;
    if ((await db.query("SELECT 1 FROM promotion_redemptions WHERE tenant_id=$1 AND policy_key=$2", [ctx.tenant_id, key])).rowCount) fail(409, "PROMOTION_ALREADY_REDEEMED"); // reversal does not allow redeeming the same promotion again
    const row = (await db.query("SELECT p.code,t.created_at FROM subscriptions s JOIN plans p ON p.id=s.plan_id JOIN tenants t ON t.id=s.tenant_id WHERE s.tenant_id=$1", [ctx.tenant_id])).rows[0];
    if (!row) fail(409, "NO_SUBSCRIPTION");
    if (b.plan_codes.length && !b.plan_codes.includes(row.code)) fail(409, "PROMOTION_NOT_ELIGIBLE");
    if (b.new_tenant_days && Date.now() - new Date(row.created_at).getTime() > b.new_tenant_days * 86400000) fail(409, "PROMOTION_NOT_ELIGIBLE");
    if (b.requires_code && req.body.code !== b.code) fail(409, "PROMOTION_CODE_INVALID");
    if (b.max_redemptions !== null && (await db.query("SELECT public.promotion_redemption_count($1) AS n", [key])).rows[0].n >= b.max_redemptions) fail(409, "PROMOTION_EXHAUSTED");
    const snapshot = { policy_version_id: p.id, version: p.version, body: b, plan: row.code };
    let r;
    try {
      r = (await db.query("INSERT INTO promotion_redemptions(policy_key,policy_version_id,tenant_id,redeemed_by,snapshot) VALUES($1,$2,$3,$4,$5) RETURNING id", [key, p.id, ctx.tenant_id, ctx.user_id, snapshot])).rows[0];
    } catch (e) {
      if (e.code === "23505") fail(409, "PROMOTION_ALREADY_REDEEMED");
      throw e;
    }
    await db.query("INSERT INTO subscription_terms_history(tenant_id,plan_code,policy_version_id,reason,snapshot) VALUES($1,$2,$3,'PROMOTION',$4)", [ctx.tenant_id, row.code, p.id, snapshot]);
    return { id: r.id, snapshot, note: "Recorded for the next manual invoice; nothing was charged." };
  });
  // Quote-preview foundation: shows what the policy in force WOULD compute. It never charges, invoices or records a fee.
  route("post", "/api/fee-preview", ["owner", "admin", "dispatcher", "accountant"], async (db, req, ctx) => {
    const price = integer(req.body.price_satang, 0, 2147483647);
    const policies = (await db.query("SELECT * FROM public.fee_policies_in_force()")).rows;
    const e = await sub.entitlements(db, ctx); // the provider's own plan selects its commission schedule
    return previewFee(policies, String(req.body.channel), price, e.plan?.code ?? null);
  });
  route("get", "/api/usage", viewers, async (db, req, ctx) => ({
    counters: (await db.query("SELECT meter,period_start::text,qty::int FROM usage_counters WHERE tenant_id=$1 ORDER BY period_start DESC,meter LIMIT 120", [ctx.tenant_id])).rows,
    current: await sub.usage(db, ctx.tenant_id),
    note: "Meters count real, idempotent events per local month. Limits come from the plan terms in force for this subscription.",
  }));
}
// Deterministic fee calculation (integer satang, round half up). OWN jobs and internal assignment are exempt by construction; a channel without an active policy yields no fee amount, not a zero authorization.
const EXEMPT = ["OWN", "INTERNAL_ASSIGNMENT"];
function calcFee(body, priceSatang) {
  const rate = body.rate_bp === null || body.rate_bp === undefined ? 0 : Math.floor((priceSatang * body.rate_bp + 5000) / 10000);
  return rate + (body.fixed_satang || 0);
}
// The provider's plan selects a plan-specific policy when one is in force; otherwise the generic one (no plan_codes). Two candidates at the same level is a
// configuration error, never a guess. Managed Service and Job Exchange only match policies that name those channels (Marketplace rates never spill over).
function selectFeePolicy(policies, channel, planCode) {
  const match = policies.filter((p) => p.body.applies_to.includes(channel));
  const specific = planCode ? match.filter((p) => (p.body.plan_codes || []).includes(planCode)) : [];
  const pool = specific.length ? specific : match.filter((p) => !(p.body.plan_codes || []).length);
  if (pool.length > 1) fail(409, "FEE_POLICY_AMBIGUOUS");
  return pool[0] || null;
}
function previewFee(policies, channel, priceSatang, planCode = null) {
  if (EXEMPT.includes(channel)) return { channel, price_satang: priceSatang, fee_satang: 0, exempt: true, reason: channel === "OWN" ? "OWN_JOBS_ARE_COMMISSION_FREE" : "INTERNAL_ASSIGNMENT_HAS_NO_FEE", policy_version_id: null };
  if (!FEE_CHANNELS.includes(channel)) fail(400, "INVALID_CHANNEL");
  const p = selectFeePolicy(policies, channel, planCode);
  if (!p) return { channel, price_satang: priceSatang, fee_satang: null, exempt: false, reason: "NO_FEE_POLICY_ACTIVE", policy_version_id: null, plan_code: planCode };
  const fee = calcFee(p.body, priceSatang);
  return { channel, price_satang: priceSatang, fee_satang: fee, provider_proceeds_satang: priceSatang - fee, exempt: false, reason: "POLICY_APPLIED", policy_key: p.policy_key, policy_version: p.version, policy_version_id: p.id,
    rate_bp: p.body.rate_bp, fixed_satang: p.body.fixed_satang, plan_code: planCode, plan_scoped: (p.body.plan_codes || []).length > 0, preview_only: true, charged: false };
}
// Commercial terms fixed at the agreement point (award / instant confirmation) and stored with the engagement snapshot, so a later plan upgrade or
// policy change never alters an accepted job. Proceeds are before the provider's own labour, material and travel costs (not profit). Nothing is charged here.
async function feeTermsAt(db, channel, priceSatang, planCode) {
  const policies = (await db.query("SELECT * FROM public.fee_policies_in_force()")).rows;
  const f = previewFee(policies, channel, priceSatang, planCode);
  return { fee_policy_version_id: f.policy_version_id, fee_policy_version: f.policy_version ?? null, plan_code: planCode, rate_bp: f.rate_bp ?? null, fixed_satang: f.fixed_satang ?? null,
    fee_satang: f.fee_satang, provider_proceeds_satang: f.provider_proceeds_satang ?? null, reason: f.reason, basis: "AWARDED_PRICE", charged: false };
}
module.exports = { calcFee, previewFee, selectFeePolicy, feeTermsAt, recordTerms, captureUpgradeConsent, installPlatformMonetization, installTenantMonetization, validateBody, termsFor, applyOverlay, governance, priceAfterPromotion };
