"use strict";
// FINDFIX-FINAL-COMMERCIAL-LAUNCH-001 Track A: approved commercial catalogue through the governed policy flow, automatic Free-plan onboarding,
// Free entitlements (basic finance vs profitability), quotas on every job channel, plan-specific Marketplace commission (12/10/8) fixed at the
// agreement point, OWN exemption, no self-upgrade. Runs in its own database phase (it changes platform-wide settings and activates policies).
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");
const catalogue = require("../../scripts/lib/commercial-catalogue");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("commercial catalogue: free onboarding, entitlements, quotas on every channel, plan commission at the agreement point", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const call = async (m, p, b, s, hdr) => { const r = await req(m, p, b, s, hdr); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  const setting = (k, v) => admin.query("INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [k, JSON.stringify(v)]);
  try {
    await admin.query("DELETE FROM auth_limits");
    // Marketplace providers registered BEFORE the Free plan exists (legacy/unmanaged), so the fixture's branches are unaffected.
    const fx = await seedMarketplace({ req, admin, tag: "cm", second: true });
    const P1 = fx.providers.find((p) => p.key === "p1");
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration')", [P1.tenant.id]);
    const platformAdmin = async (name, scopes) => {
      const u = await h.register(name);
      await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [u.user_id]);
      for (const s of scopes) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,$2)", [u.user_id, s]);
      const r = await h.request("POST", "/api/platform/login", { email: u.email, password: PASSWORD });
      return { cookie: r.cookie, csrf: r.data.csrf_token };
    };
    const editor = await platformAdmin("cm-editor", ["MONETIZATION_EDIT"]), approver = await platformAdmin("cm-approver", ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]);
    await setting("policy_governance_active", true);

    await t.test("without a configured Free plan, registration is unchanged (no subscription granted)", async () => {
      const r = await h.register("cm-before");
      assert.equal((await admin.query("SELECT count(*)::int n FROM subscriptions WHERE tenant_id=$1", [r.tenant_id])).rows[0].n, 0);
    });

    await t.test("the catalogue is provisioned only through the governed flow (draft, second-person approval, activation)", async () => {
      const out = await catalogue.provision(call, editor, approver);
      assert.deepEqual(out.plans, ["free", "business", "team"]);
      const active = (await admin.query("SELECT kind,policy_key,status,created_by<>approved_by AS four_eyes FROM policy_versions WHERE id=ANY($1)", [out.policies.map((p) => p.id)])).rows;
      assert.equal(active.length, 6);
      assert.ok(active.every((p) => p.status === "ACTIVE" && p.four_eyes), "every version active and approved by a different person");
      await setting("free_onboarding_plan_code", "free");
    });

    let F;
    await t.test("a new business gets the Free plan automatically: no card, no trial, no expiry, pinned terms; the request body cannot choose a plan", async () => {
      F = await h.register("cm-free");
      const raw = await req("POST", "/api/register", { email: `cm-sneaky-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "x", tenant_name: "x", slug: `cm-sneaky-${randomUUID().slice(0, 6)}`, plan_code: "team", activation_basis: "GRANT" });
      assert.equal(raw.status, 201);
      for (const tenant of [F.tenant_id, raw.data.tenant_id]) {
        const s = (await admin.query("SELECT p.code,s.status,s.activation_basis,s.period_end='infinity'::timestamptz AS open_ended,s.plan_policy_version_id IS NOT NULL AS pinned FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [tenant])).rows[0];
        assert.deepEqual(s, { code: "free", status: "ACTIVE", activation_basis: "FREE_PLAN", open_ended: true, pinned: true });
      }
      const sub = await call("GET", "/api/subscription", undefined, F);
      assert.deepEqual([sub.managed, sub.state, sub.plan.code, sub.plan.price_satang, sub.period_end], [true, "ACTIVE", "free", 0, "infinity"], "open-ended: no scheduled expiry");
      assert.equal(sub.limits.max_customers, "UNLIMITED", "unlimited is written down explicitly");
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=$1", [F.tenant_id])).rows[0].n, 0, "nothing is invoiced");
    });

    await t.test("Free entitlements: basic financial documents yes, profitability analysis no; quotas block new records only", async () => {
      assert.equal((await req("GET", "/api/documents", undefined, F)).status, 200, "basic financial documents stay on Free");
      assert.equal((await req("GET", "/api/finance/summary", undefined, F)).status, 200, "basic income summary stays on Free");
      assert.equal((await req("GET", "/api/finance/jobs/" + randomUUID() + "/profit", undefined, F)).data.error, "PLAN_FEATURE_REQUIRED", "per-job profitability is a Business capability");
      assert.equal((await req("GET", "/api/job-costs", undefined, F)).data.error, "PLAN_FEATURE_REQUIRED", "job-cost profitability is a Business capability");
      assert.equal((await req("GET", "/api/inventory/items", undefined, F)).data.error, "PLAN_FEATURE_REQUIRED");
      await call("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, F);
      assert.equal((await req("POST", "/api/branches", { name: "สาขาสอง", address: "Synthetic" }, F)).data.error, "PLAN_LIMIT_REACHED", "Free: one branch");
      assert.equal((await req("GET", "/api/export", undefined, F)).status < 400, true, "export always reachable");
    });

    await t.test("a paid plan is never activated by the tenant; misconfiguration cannot grant a paid plan at registration", async () => {
      const terms = await call("GET", "/api/subscription/plan-terms/business", undefined, F);
      const reqd = await call("POST", "/api/subscription/change", { plan_code: "business", consent: { accepted: true, policy_version_id: terms.policy_version_id, price_satang: 39900, consent_text: "ยอมรับราคา 399 บาท/เดือน" } }, F);
      assert.equal(reqd.activation, "PLATFORM_ACTIVATION_REQUIRED");
      assert.equal((await call("GET", "/api/subscription", undefined, F)).plan.code, "free", "still Free until verified payment or an authorized grant");
      await assert.rejects(admin.query("UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='team'),activation_basis='FREE_PLAN',activated_at=now() WHERE tenant_id=$1", [F.tenant_id]), /FREE_PLAN_INVALID/, "the FREE_PLAN basis can never carry a paid plan");
      await setting("free_onboarding_plan_code", "team");
      const bad = await req("POST", "/api/register", { email: `cm-bad-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "x", tenant_name: "x", slug: `cm-bad-${randomUUID().slice(0, 6)}` });
      assert.ok(bad.status >= 400, "fails closed");
      await setting("free_onboarding_plan_code", "free");
      await assert.rejects(h.tenantTx(F, (c) => c.query("SELECT public.start_free_plan($1)", [P1.tenant.id])), /FREE_PLAN_NOT_ALLOWED/, "only the registering tenant, in its own registration");
    });

    await t.test("Marketplace commission follows the provider's plan (12/10/8), OWN is exempt, rounding is integer satang", async () => {
      const preview = async (s, channel, price) => call("POST", "/api/fee-preview", { channel, price_satang: price }, s);
      const f = await preview(F, "MARKETPLACE", 12345);
      assert.deepEqual([f.rate_bp, f.fee_satang, f.provider_proceeds_satang, f.charged], [1200, 1481, 12345 - 1481, false], "Free 12%, round half up");
      assert.deepEqual([(await preview(F, "OWN", 50000)).fee_satang, (await preview(F, "OWN", 50000)).exempt], [0, true]);
      assert.equal((await preview(F, "FINDFIX_MANAGED", 50000)).reason, "NO_FEE_POLICY_ACTIVE", "Marketplace rates never apply to Managed Service");
      const grant = (tenant, code) => call("POST", `/api/platform/tenants/${tenant}/subscription`, { action: "start", plan_code: code, mode: "grant", reason: "synthetic test grant" }, approver);
      const B = await h.register("cm-biz"); // starts on Free automatically
      await call("POST", `/api/platform/tenants/${B.tenant_id}/subscription`, { action: "change_plan", plan_code: "business", reason: "synthetic authorized grant" }, approver);
      assert.equal((await call("GET", "/api/subscription", undefined, B)).plan.code, "business");
      assert.equal((await preview(B, "MARKETPLACE", 100000)).fee_satang, 10000, "Business 10%");
      await grant(P1.tenant.id, "team"); // the fixture provider was registered before the Free plan existed (no subscription yet)
      assert.equal((await preview(P1.tenant.owner, "MARKETPLACE", 100000)).fee_satang, 8000, "Team 8%");
    });

    await t.test("instant booking stores the commercial terms at the agreement point; a later plan change does not alter them", async () => {
      const c = (await req("POST", "/api/network/register", { email: `cm-c-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "ลูกค้า", role: "consumer" }));
      const C = { cookie: c.cookie, csrf: c.data.csrf_token };
      await call("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "BOTH", published: true, category_id: fx.categories.aircon, price_kind: "FIXED" }, P1.tenant.owner);
      const s = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services[0];
      const date = day(5), av = await call("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: 1 }, C, NET);
      const slot = av.slots[0];
      const b = await call("POST", "/api/consumer/instant/book", { provider_slug: P1.slug, service: s.id, date, quantity: 1, minute: slot.minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: slot.after_hours_satang, config_hash: s.config_hash, contact_name: "ลูกค้า", contact_phone: "0811110000", address: "1 ถนนสมมติ" }, C, NET);
      const terms = (await admin.query("SELECT terms FROM responsibility_snapshots WHERE engagement_id=$1 AND version=1", [b.engagement_id])).rows[0].terms;
      assert.deepEqual([terms.fee.plan_code, terms.fee.rate_bp, terms.fee.fee_satang, terms.fee.charged], ["team", 800, Math.floor((b.price_satang * 800 + 5000) / 10000), false]);
      assert.equal(terms.fee.provider_proceeds_satang, b.price_satang - terms.fee.fee_satang);
      await call("POST", `/api/platform/tenants/${P1.tenant.id}/subscription`, { action: "change_plan", plan_code: "business", reason: "synthetic downgrade" }, approver);
      assert.equal((await admin.query("SELECT terms FROM responsibility_snapshots WHERE engagement_id=$1 AND version=1", [b.engagement_id])).rows[0].terms.fee.rate_bp, 800, "accepted job terms are never re-priced");
      const own = (await admin.query("SELECT a.commission_exempt FROM attribution_events a JOIN jobs j ON j.id=a.job_id WHERE j.engagement_id=$1", [b.engagement_id])).rows[0];
      assert.equal(own.commission_exempt, false, "a Marketplace job is not OWN");
    });

    await t.test("the monthly job quota is enforced by the booking engine on the Marketplace channel too", async () => {
      await call("POST", "/api/platform/plans", { code: "quota-test", name: "Quota test", description: "synthetic", billing_period: "MONTHLY", price_satang: 0, self_service: false, active: true, features: {}, limits: {} }, editor);
      const d = await call("POST", "/api/platform/policies", { kind: "PLAN", policy_key: "quota-test", body: { features: { finance: true }, limits: { max_branches: 5, max_technicians: 5, max_jobs_per_month: 1, max_customers: "UNLIMITED" }, price_satang: 0 } }, editor);
      await call("POST", `/api/platform/policies/${d.id}/approve`, {}, approver); await call("POST", `/api/platform/policies/${d.id}/activate`, {}, approver);
      await call("POST", `/api/platform/tenants/${P1.tenant.id}/subscription`, { action: "change_plan", plan_code: "quota-test", reason: "synthetic quota test" }, approver);
      const c = (await req("POST", "/api/network/register", { email: `cm-q-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "ลูกค้า", role: "consumer" }));
      const C = { cookie: c.cookie, csrf: c.data.csrf_token };
      const s = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services[0];
      const date = day(6), av = await call("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: 1 }, C, NET);
      const r = await req("POST", "/api/consumer/instant/book", { provider_slug: P1.slug, service: s.id, date, quantity: 1, minute: av.slots[1].minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: av.slots[1].after_hours_satang, config_hash: s.config_hash, contact_name: "ลูกค้า", contact_phone: "0811110001", address: "2 ถนนสมมติ" }, C, NET);
      assert.equal(r.data.error, "PLAN_LIMIT_REACHED", "the Marketplace path cannot bypass the plan's job quota (1 job already this month)");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
