"use strict";
// FINDFIX-FINAL-COMMERCIAL-LAUNCH-001 Track A: the Founder-approved initial commercial catalogue (Fair Share Economy) as DATA, provisioned only through
// the existing governed platform APIs (plans + PLAN / MARKETPLACE_FEE policy versions: draft by one admin, approve by a second, then activate).
// Nothing here is read by application screens: what a tenant gets always comes from its pinned policy version. Real billing stays disabled.
//
// Values from the mandate (V4.0 §5, §8). Deliberately NOT set here (Founder decision required before commercial publication):
//  - max_storage_mb (storage quota): not enforced on any write path yet; value not approved.
//  - notification_settings (external messaging channels): allowances not approved; in-app notifications are always available.
//  - ENTERPRISE: individually agreed contract terms (granted per tenant by an authorized platform admin), so no public plan is provisioned.
//  - Category / material exceptions to commission: none approved, so the standard schedule applies.
const FREE_FEATURES = { finance: true, profitability: false, warranty: true, storefront: true, booking_link: true, public_profile: true, provider_network: true, claims: true };
const BUSINESS_FEATURES = { ...FREE_FEATURES, profitability: true, inventory: true, retention: true, growth: true, analytics: true, branding: true };
const TEAM_FEATURES = { ...BUSINESS_FEATURES, multi_branch: true, workforce_skills: true };
const OFF = { multi_branch: false, inventory: false, retention: false, growth: false, analytics: false, branding: false, workforce_skills: false, custom_domain: false, b2b_contracts: false, notification_settings: false };
const features = (f) => ({ ...OFF, ...f });

const PLANS = [
  { code: "free", name: "FindFix Free", price_satang: 0, self_service: true, features: features(FREE_FEATURES), limits: { max_branches: 1, max_technicians: 3, max_jobs_per_month: 100, max_customers: "UNLIMITED" } },
  { code: "business", name: "FindFix Business", price_satang: 39900, self_service: true, features: features(BUSINESS_FEATURES), limits: { max_branches: 1, max_technicians: 5, max_jobs_per_month: 300, max_customers: "UNLIMITED" } },
  { code: "team", name: "FindFix Team", price_satang: 89900, self_service: true, features: features(TEAM_FEATURES), limits: { max_branches: 3, max_technicians: 15, max_jobs_per_month: 1000, max_customers: "UNLIMITED" } },
];
// Marketplace commission on the awarded price of eligible MARKETPLACE jobs only (OWN and internal assignment are exempt by construction).
// The generic policy (no plan_codes) covers Free and independent technicians; plan-specific policies take precedence for their plans.
const FEES = [
  { policy_key: "marketplace-standard", body: { applies_to: ["MARKETPLACE"], rate_bp: 1200 }, note: "Fair Share standard: Free plan and independent technicians 12%" },
  { policy_key: "marketplace-business", body: { applies_to: ["MARKETPLACE"], rate_bp: 1000, plan_codes: ["business"] }, note: "Fair Share: Business plan 10%" },
  { policy_key: "marketplace-team", body: { applies_to: ["MARKETPLACE"], rate_bp: 800, plan_codes: ["team"] }, note: "Fair Share: Team plan 8%" },
];

// call(method, path, body, session) -> data (throws on error). editor: MONETIZATION_EDIT + platform admin; approver: a DIFFERENT admin with APPROVE/ACTIVATE.
async function provision(call, editor, approver, { activate = true } = {}) {
  const out = { plans: [], policies: [] };
  for (const p of PLANS) {
    const plan = await call("POST", "/api/platform/plans", { code: p.code, name: p.name, description: p.name, billing_period: "MONTHLY", price_satang: p.price_satang, self_service: p.self_service, active: true,
      features: p.features, limits: Object.fromEntries(Object.entries(p.limits).filter(([, v]) => Number.isInteger(v))) }, editor);
    out.plans.push(plan.code);
    out.policies.push(await governed(call, editor, approver, "PLAN", p.code, { features: p.features, limits: p.limits, price_satang: p.price_satang, billing_period: "MONTHLY" }, `${p.name} launch terms`, activate));
  }
  for (const f of FEES) out.policies.push(await governed(call, editor, approver, "MARKETPLACE_FEE", f.policy_key, f.body, f.note, activate));
  return out;
}
async function governed(call, editor, approver, kind, key, body, note, activate) {
  const d = await call("POST", "/api/platform/policies", { kind, policy_key: key, body, note }, editor);
  await call("POST", `/api/platform/policies/${d.id}/approve`, { note: "approved per Founder mandate V4.0" }, approver);
  if (activate) await call("POST", `/api/platform/policies/${d.id}/activate`, {}, approver);
  return { kind, key, version: d.version, id: d.id };
}
module.exports = { PLANS, FEES, provision };
