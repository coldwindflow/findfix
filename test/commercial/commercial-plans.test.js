"use strict";
// FF-V5-02: public instant booking is paused by default (server/booking-policy.js); this suite tests the engine kept for FF-V5-03, so it opens it explicitly.
process.env.FINDFIX_PUBLIC_INSTANT_BOOKING = "open";
// FINDFIX-FINAL-COMMERCIAL-LAUNCH-001 Track A: approved commercial catalogue through the governed policy flow, automatic Free-plan onboarding,
// Free entitlements (basic finance vs profitability), quotas on every job channel, plan-specific Marketplace commission (12/10/8) fixed at the
// agreement point, OWN exemption, no self-upgrade. Runs in its own database phase (it changes platform-wide settings and activates policies).
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET, png } = require("../../scripts/lib/mp-fixture");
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
      // Public Free Beta cannot start without an approved, enforceable storage value (the catalogue deliberately has none yet).
      const pub = await req("POST", "/api/register", { email: `cm-pub-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "x", tenant_name: "x", slug: `cm-pub-${randomUUID().slice(0, 6)}` });
      assert.deepEqual([pub.status, pub.data.error], [409, "STORAGE_POLICY_REQUIRED"], "fails closed: no public Free Beta without a storage policy");
      await setting("free_onboarding_restricted_uat", true); // restricted UAT (access-controlled) may run to collect real storage evidence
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
      const bs = (await admin.query("SELECT activation_basis,period_end='infinity'::timestamptz AS open_ended,period_end<now()+interval '32 days' AS one_period FROM subscriptions WHERE tenant_id=$1", [B.tenant_id])).rows[0];
      assert.deepEqual(bs, { activation_basis: "GRANT", open_ended: false, one_period: true }, "a paid plan granted from Free gets a finite period");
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
      // FF-V5-03: the earlier Marketplace booking is a request; the provider accepts it, so this month now holds one real job
      for (const p of await call("GET", "/api/booking-requests", undefined, P1.tenant.owner, 200)) if ((await req("POST", `/api/jobs/${p.id}/request/accept`, {}, P1.tenant.owner)).status === 201) break;
      assert.ok((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND (request_status IS NULL OR request_status='ACCEPTED')", [P1.tenant.id])).rows[0].n >= 1);
      const c = (await req("POST", "/api/network/register", { email: `cm-q-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "ลูกค้า", role: "consumer" }));
      const C = { cookie: c.cookie, csrf: c.data.csrf_token };
      const s = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services[0];
      const date = day(6), av = await call("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date, quantity: 1 }, C, NET);
      const r = await req("POST", "/api/consumer/instant/book", { provider_slug: P1.slug, service: s.id, date, quantity: 1, minute: av.slots[1].minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: av.slots[1].after_hours_satang, config_hash: s.config_hash, contact_name: "ลูกค้า", contact_phone: "0811110001", address: "2 ถนนสมมติ" }, C, NET);
      assert.equal(r.data.error, "PLAN_LIMIT_REACHED", "the Marketplace path cannot bypass the plan's job quota (1 job already this month)");
    });

    await t.test("quota boundary: concurrent OWN and Marketplace bookings take the last slot once, without deadlock; an idempotent replay returns the original", async () => {
      // jobs that count against the plan: staff-recorded work and requests the shop accepted (FF-V5-03)
      const count = async () => (await admin.query("SELECT count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone) AND (j.request_status IS NULL OR j.request_status='ACCEPTED')", [P1.tenant.id])).rows[0].n;
      const k = await count();
      await call("POST", "/api/platform/plans", { code: "quota-edge", name: "Quota edge", description: "synthetic", billing_period: "MONTHLY", price_satang: 0, self_service: false, active: true, features: {}, limits: {} }, editor);
      const d = await call("POST", "/api/platform/policies", { kind: "PLAN", policy_key: "quota-edge", body: { features: { finance: true }, limits: { max_branches: 5, max_technicians: 5, max_jobs_per_month: k + 2, max_customers: "UNLIMITED" }, price_satang: 0 } }, editor);
      await call("POST", `/api/platform/policies/${d.id}/approve`, {}, approver); await call("POST", `/api/platform/policies/${d.id}/activate`, {}, approver);
      await call("POST", `/api/platform/tenants/${P1.tenant.id}/subscription`, { action: "change_plan", plan_code: "quota-edge", reason: "synthetic quota boundary" }, approver);
      const owner = P1.tenant.owner, items = [{ service_id: P1.tenant.service.id, quantity: 1 }];
      const cust = await call("POST", "/api/customers", { name: "ลูกค้าหน้าร้าน" }, owner);
      const site = await call("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: cust.id }, owner);
      const ownBody = async (date, minute) => ({ date, minute, site_id: site.id, customer_id: cust.id, items, quote_fingerprint: (await call("POST", "/api/availability", { date, items }, owner)).quote_fingerprint });
      const key = randomUUID(), first = await ownBody(day(8), 600);
      const accepted = await req("POST", "/api/jobs", first, owner, { "Idempotency-Key": key });
      assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
      const c = await req("POST", "/api/network/register", { email: `cm-r-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "ลูกค้า", role: "consumer" });
      const C = { cookie: c.cookie, csrf: c.data.csrf_token };
      const s = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services[0];
      const av = await call("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: s.id, date: day(9), quantity: 1 }, C, NET);
      const own2 = await ownBody(day(10), 600);
      const race = await Promise.all([
        req("POST", "/api/jobs", own2, owner),
        req("POST", "/api/consumer/instant/book", { provider_slug: P1.slug, service: s.id, date: day(9), quantity: 1, minute: av.slots[0].minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: av.slots[0].after_hours_satang, config_hash: s.config_hash, contact_name: "ลูกค้า", contact_phone: "0811110002", address: "3 ถนนสมมติ" }, C, NET),
      ]);
      // FF-V5-03: the staff job takes the last unit. The Marketplace request is either refused at once (quota already full when it was checked)
      // or created as a request that the shop then cannot accept; either way never a deadlock or a calendar error, and never over the quota.
      assert.equal(race[0].status, 201, JSON.stringify(race[0].data));
      assert.equal(await count(), k + 2, "exactly the quota");
      if (race[1].status === 402) assert.equal(race[1].data.error, "PLAN_LIMIT_REACHED");
      else {
        assert.equal(race[1].status, 201, JSON.stringify(race[1].data));
        const reqJob = (await admin.query("SELECT id FROM jobs WHERE engagement_id=$1", [race[1].data.engagement_id])).rows[0].id;
        const acceptFull = await req("POST", `/api/jobs/${reqJob}/request/accept`, {}, owner);
        assert.deepEqual([acceptFull.status, acceptFull.data.error], [402, "PLAN_LIMIT_REACHED"], "the shop cannot take the request beyond the quota");
      }
      assert.equal(await count(), k + 2, "still exactly the quota");
      const replay = await req("POST", "/api/jobs", first, owner, { "Idempotency-Key": key });
      assert.deepEqual([replay.status, replay.data.id], [201, accepted.data.id], "replaying an accepted booking returns the original even when the quota is now full");
      assert.equal(await count(), k + 2, "a replay consumes no quota");
      assert.equal((await req("POST", "/api/jobs", await ownBody(day(11), 600), owner)).data.error, "PLAN_LIMIT_REACHED");
    });

    await t.test("manual billing: Free-to-paid is finite and bound to the consented terms; renewal, expiry, lapsed renewal, downgrade to Free; duplicates refused", async () => {
      const G = await h.register("cm-pay");
      const sub = async (tenant = G.tenant_id) => (await admin.query("SELECT s.*,p.code,s.period_end='infinity'::timestamptz AS open_ended FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [tenant])).rows[0];
      const issue = (body, tenant = G.tenant_id) => req("POST", `/api/platform/tenants/${tenant}/billing-invoices`, body, editor);
      const confirm = (id, reference, who = approver, extra = { funds_verified: true }) => req("POST", `/api/platform/billing-invoices/${id}/confirm-payment`, { reference, ...extra }, who);
      const consent = async (S) => {
        const terms = await call("GET", "/api/subscription/plan-terms/business", undefined, S);
        await call("POST", "/api/subscription/change", { plan_code: "business", consent: { accepted: true, policy_version_id: terms.policy_version_id, price_satang: 39900, consent_text: "ยอมรับราคา 399 บาท/เดือน" } }, S);
        return terms.policy_version_id;
      };
      assert.equal((await issue({})).data.error, "NOTHING_TO_BILL", "Free is never invoiced");
      assert.equal((await issue({ plan_code: "business" })).data.error, "UPGRADE_CONSENT_REQUIRED", "a paid plan is billed only after the owner accepted exactly its terms");
      const v1 = await consent(G);
      assert.equal((await issue({ plan_code: "business", amount_satang: 29900 })).data.error, "AMOUNT_NOT_AUTHORIZED", "no unapproved discount");
      const inv = (await issue({ plan_code: "business" })).data;
      assert.deepEqual([inv.amount_satang, inv.plan_policy_version_id, !!inv.consent_id], [39900, v1, true]);
      assert.ok(new Date(inv.period_end) - new Date(inv.period_start) <= 31 * 86400000, "one finite monthly period");
      assert.equal((await sub()).code, "free", "an unpaid invoice activates nothing");
      assert.equal((await confirm(inv.id, "SYN-PAY-1", approver, {})).data.error, "FUNDS_NOT_VERIFIED", "a submitted reference alone is not verified funds");
      assert.equal((await confirm(inv.id, "SYN-PAY-1", editor)).data.error, "SECOND_ADMIN_REQUIRED", "issuer and confirmer are different people");
      const race = await Promise.all([confirm(inv.id, "SYN-PAY-1"), confirm(inv.id, "SYN-PAY-1B")]);
      assert.deepEqual(race.map((r) => r.status).sort(), [201, 409], "duplicate confirmation: exactly one wins");
      const used = (await admin.query("SELECT payment_reference FROM billing_invoices WHERE id=$1", [inv.id])).rows[0].payment_reference;
      const s1 = await sub();
      assert.deepEqual([s1.code, s1.activation_basis, s1.open_ended, s1.plan_policy_version_id], ["business", "PAYMENT", false, v1], "Free-to-paid: finite, exactly the consented terms");
      assert.deepEqual([+s1.period_start, +s1.period_end], [+new Date(inv.period_start), +new Date(inv.period_end)], "the paid period is the invoice's own period");
      const hist = (await admin.query("SELECT reason,consent_id FROM subscription_terms_history WHERE tenant_id=$1 ORDER BY seq DESC LIMIT 1", [G.tenant_id])).rows[0];
      assert.deepEqual([hist.reason, hist.consent_id], ["UPGRADE_CONSENT", inv.consent_id]);
      assert.notEqual((await call("GET", "/api/subscription", undefined, G)).period_end, "infinity");
      await assert.rejects(admin.query("UPDATE subscriptions SET period_end='infinity',activation_basis='GRANT',activation_reason='synthetic open-ended grant',activated_by=gen_random_uuid(),activated_at=clock_timestamp() WHERE tenant_id=$1", [G.tenant_id]), /OPEN_ENDED_PERIOD_FREE_ONLY/, "only Free may be open-ended");

      // Another tenant is invoiced under Business v1; the platform then activates newer Business terms.
      const H = await h.register("cm-pay2");
      await consent(H);
      const invH = (await issue({ plan_code: "business" }, H.tenant_id)).data;
      const business = catalogue.PLANS.find((p) => p.code === "business");
      const d = await call("POST", "/api/platform/policies", { kind: "PLAN", policy_key: "business", body: { features: business.features, limits: business.limits, price_satang: 45900, billing_period: "MONTHLY" }, note: "synthetic later terms" }, editor);
      await call("POST", `/api/platform/policies/${d.id}/approve`, {}, approver); await call("POST", `/api/platform/policies/${d.id}/activate`, {}, approver);
      assert.equal((await confirm(invH.id, "SYN-PAY-H")).data.error, "PLAN_TERMS_CHANGED", "a payment cannot activate terms other than the ones billed");
      assert.deepEqual([(await sub(H.tenant_id)).code, (await admin.query("SELECT status FROM billing_invoices WHERE id=$1", [invH.id])).rows[0].status], ["free", "OPEN"]);

      // Renewal bills the PINNED terms (not the newer version) and continues the same period.
      const ren = (await issue({})).data;
      assert.deepEqual([ren.amount_satang, ren.plan_policy_version_id, +new Date(ren.period_start)], [39900, v1, +s1.period_end], "renewal: pinned price, contiguous period");
      assert.equal((await confirm(ren.id, ` ${used.toLowerCase().replace("-", " - ")} `)).data.error, "PAYMENT_REFERENCE_USED", "one receipt confirms one invoice (case and whitespace do not matter)");
      assert.equal((await confirm(ren.id, "SYN-PAY-2")).status, 201);
      const s2 = await sub();
      assert.deepEqual([+s2.period_start, +s2.period_end, s2.plan_policy_version_id, s2.code], [+s1.period_start, +new Date(ren.period_end), v1, "business"], "pinned commercial terms preserved");

      // Expiry, then a late renewal: the paid period is finite and lapses; paying again restores a finite period.
      await admin.query("UPDATE subscriptions SET period_start=now()-interval '40 days',period_end=now()-interval '10 days' WHERE tenant_id=$1", [G.tenant_id]);
      assert.notEqual((await call("GET", "/api/subscription", undefined, G)).state, "ACTIVE", "a paid period expires");
      const late = (await issue({})).data;
      assert.equal((await confirm(late.id, "SYN-PAY-3")).status, 201);
      const s3 = await sub();
      assert.deepEqual([+s3.period_start, +s3.period_end, s3.open_ended], [+new Date(late.period_start), +new Date(late.period_end), false]);
      assert.equal((await call("GET", "/api/subscription", undefined, G)).state, "ACTIVE");

      // Downgrade back to Free: open-ended again under the Free basis, recorded as a downgrade; Free has nothing to renew.
      await call("POST", `/api/platform/tenants/${G.tenant_id}/subscription`, { action: "change_plan", plan_code: "free", reason: "synthetic downgrade to Free" }, approver);
      const s4 = await sub();
      assert.deepEqual([s4.code, s4.activation_basis, s4.open_ended, s4.status], ["free", "FREE_PLAN", true, "ACTIVE"]);
      assert.equal((await admin.query("SELECT reason FROM subscription_terms_history WHERE tenant_id=$1 ORDER BY seq DESC LIMIT 1", [G.tenant_id])).rows[0].reason, "DOWNGRADE");
      assert.equal((await call("GET", "/api/subscription", undefined, G)).period_end, "infinity");
      assert.equal((await req("POST", `/api/platform/tenants/${G.tenant_id}/subscription`, { action: "renew", reason: "synthetic renewal" }, approver)).data.error, "OPEN_ENDED_NO_RENEWAL");
      assert.equal((await issue({})).data.error, "NOTHING_TO_BILL");

      // Consent must be fresh for a plan change, and a plan granted without consent cannot be billed on its own.
      const K = await h.register("cm-stale");
      const v2 = (await call("GET", "/api/subscription/plan-terms/business", undefined, K)).policy_version_id;
      await call("POST", "/api/subscription/change", { plan_code: "business", consent: { accepted: true, policy_version_id: v2, price_satang: 45900, consent_text: "ยอมรับราคา 459 บาท/เดือน" } }, K);
      await call("POST", `/api/platform/tenants/${K.tenant_id}/subscription`, { action: "change_plan", plan_code: "team", reason: "synthetic grant after the consent" }, approver);
      await call("POST", `/api/platform/tenants/${K.tenant_id}/subscription`, { action: "change_plan", plan_code: "free", reason: "synthetic return to Free" }, approver);
      assert.equal((await issue({ plan_code: "business" }, K.tenant_id)).data.error, "UPGRADE_CONSENT_REQUIRED", "a consent older than the current activation is stale");
      await call("POST", `/api/platform/tenants/${K.tenant_id}/subscription`, { action: "change_plan", plan_code: "team", reason: "synthetic complimentary grant" }, approver);
      assert.equal((await issue({}, K.tenant_id)).data.error, "UPGRADE_CONSENT_REQUIRED", "a granted paid plan is not billed without the owner's consent to its terms");
    });

    await t.test("database boundaries under the runtime role: owner-only switches, invoice terms, storage growth by UPDATE", async () => {
      const { signedContext } = require("../../server/security-context");
      const { hash } = require("../../server/lib");
      const platformTx = (session, work) => h.db.tx(null, async (c) => {
        const sessionHash = hash(session.cookie.split("=").slice(1).join("="));
        await signedContext(c, { session_hash: sessionHash }, { kind: "auth", scope: "platform-session-read" });
        const s = (await c.query("SELECT user_id FROM platform_sessions WHERE token_hash=$1", [sessionHash])).rows[0];
        await signedContext(c, { user_id: s.user_id, session_hash: sessionHash }, { kind: "platform", scope: "request" });
        return work(c, s.user_id);
      });
      for (const key of ["free_onboarding_restricted_uat", "free_onboarding_plan_code"])
        assert.equal((await platformTx(approver, (c) => c.query("UPDATE platform_settings SET value='true' WHERE key=$1", [key]))).rowCount, 0, `${key} is owner-only`);
      assert.equal((await platformTx(approver, (c) => c.query("UPDATE platform_settings SET value=value WHERE key='default_grace_days'"))).rowCount, 1, "control: an ordinary setting is writable by a platform admin");
      const D = await h.register("cm-direct");
      const business = (await admin.query("SELECT id FROM plans WHERE code='business'")).rows[0].id;
      const insert = (version, amount) => platformTx(editor, (c, uid) => c.query("INSERT INTO billing_invoices(tenant_id,number,plan_id,period_start,period_end,amount_satang,due_date,issued_by,plan_policy_version_id) VALUES($1,$2,$3,now(),now()+interval '1 month',$4,now()::date,$5,$6)", [D.tenant_id, "SYN-" + randomUUID().slice(0, 8), business, amount, uid, version]));
      await assert.rejects(insert(null, 100), /PLAN_TERMS_REQUIRED/, "a direct insert cannot bill unbound terms");
      const inForce = (await admin.query("SELECT public.plan_version_in_force('business') AS id")).rows[0].id;
      await assert.rejects(insert(inForce, 100), /AMOUNT_NOT_AUTHORIZED/, "a direct insert cannot discount");
      await assert.rejects(insert(inForce, 45900), /UPGRADE_CONSENT_REQUIRED/, "a direct insert cannot bill a paid plan without consent");
    });

    await t.test("storage: one central enforcement point for every upload table, measured once; a stated value enables public Free onboarding", async () => {
      const S = await h.register("cm-store");
      await call("POST", "/api/platform/plans", { code: "storage-test", name: "Storage test", description: "synthetic", billing_period: "MONTHLY", price_satang: 0, self_service: false, active: true, features: {}, limits: {} }, editor);
      const d = await call("POST", "/api/platform/policies", { kind: "PLAN", policy_key: "storage-test", body: { features: { branding: true }, limits: { max_branches: 1, max_technicians: 1, max_jobs_per_month: 1, max_customers: "UNLIMITED", max_storage_mb: 1 }, price_satang: 0 } }, editor);
      await call("POST", `/api/platform/policies/${d.id}/approve`, {}, approver); await call("POST", `/api/platform/policies/${d.id}/activate`, {}, approver);
      await call("POST", `/api/platform/tenants/${S.tenant_id}/subscription`, { action: "change_plan", plan_code: "storage-test", reason: "synthetic storage test (1 MB, not a commercial value)" }, approver);
      const logo = (n) => ({ content_type: "image/png", data_base64: Buffer.concat([png(64, 64, [10, 120, 200]), Buffer.alloc(n)]).toString("base64") });
      assert.equal((await req("POST", "/api/branding/logo", logo(500000), S)).status, 201);
      const owner = (await admin.query("SELECT user_id FROM memberships WHERE tenant_id=$1 AND role='owner'", [S.tenant_id])).rows[0].user_id;
      await admin.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'LOGO','image/png',500000,64,64,repeat('a',64),decode(repeat('00',500000),'hex'),$2)", [S.tenant_id, owner]);
      assert.equal((await call("GET", "/api/subscription", undefined, S)).usage.storage_mb, 1, "usage counts evidence photos and tenant assets");
      const over = await req("POST", "/api/branding/logo", logo(500000), S);
      assert.deepEqual([over.status, over.data.error], [409, "STORAGE_LIMIT_REACHED"], "an upload over the stated limit is refused");
      await assert.rejects(admin.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'LOGO','image/png',100000,64,64,repeat('b',64),decode(repeat('00',100000),'hex'),$2)", [S.tenant_id, owner]), /STORAGE_LIMIT_REACHED/, "enforced in the database for every write path");
      const small = (await admin.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'LOGO','image/png',40000,64,64,repeat('c',64),decode(repeat('00',40000),'hex'),$2) RETURNING id", [S.tenant_id, owner])).rows[0].id;
      await assert.rejects(h.tenantTx(S, (c) => c.query("UPDATE tenant_assets SET size_bytes=100000,data=decode(repeat('00',100000),'hex') WHERE tenant_id=$1 AND id=$2", [S.tenant_id, small])), /STORAGE_LIMIT_REACHED/, "growing stored bytes by UPDATE (as the runtime role under RLS) is checked too");
      assert.equal((await admin.query("SELECT size_bytes FROM tenant_assets WHERE id=$1", [small])).rows[0].size_bytes, 40000);
      // A Free version that states a storage value lets public onboarding start without the restricted-UAT switch.
      const free = catalogue.PLANS.find((p) => p.code === "free");
      const fv = await call("POST", "/api/platform/policies", { kind: "PLAN", policy_key: "free", body: { features: free.features, limits: { ...free.limits, max_storage_mb: 1 }, price_satang: 0, billing_period: "MONTHLY" }, note: "synthetic storage value (test only)" }, editor);
      await call("POST", `/api/platform/policies/${fv.id}/approve`, {}, approver); await call("POST", `/api/platform/policies/${fv.id}/activate`, {}, approver);
      await setting("free_onboarding_restricted_uat", false);
      const pub = await h.register("cm-public");
      assert.equal((await admin.query("SELECT activation_basis FROM subscriptions WHERE tenant_id=$1", [pub.tenant_id])).rows[0].activation_basis, "FREE_PLAN");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
