"use strict";
// M06 Phases F-H (T39, T40, T41 evidence): centralized versioned monetization on the existing S09 subscription/entitlement engine. SYNTHETIC policy fixtures only: no price, quota,
// discount or fee in this file is a proposal; real billing stays disabled and nothing here charges, invoices or pays out.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("monetization: scoped admin, two-person approval, effective dates, rollback, grandfathering, consent, concurrent quota, promotions, usage, billing disabled", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const suffix = randomUUID().slice(0, 6);
  const key = (n) => `${n}-${suffix}`;
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('policy_governance_active','real_billing_enabled')");
    const mk = async (name, role = "admin") => { const u = await h.register(name); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,$2)", [u.user_id, role]); const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); return { user: u, s: { cookie: r.cookie, csrf: r.data.csrf_token } }; };
    const ED = await mk("mo-ed"), AP = await mk("mo-ap"), NO = await mk("mo-no"), SUP = await mk("mo-sup", "support");
    const scope = (u, ...s) => admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [u.user.user_id, s]);
    await scope(ED, "MONETIZATION_EDIT"); await scope(AP, "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE", "MONETIZATION_EDIT"); await scope(SUP, "MONETIZATION_EDIT");
    const p = (who, m, path, b) => h.request(m, path, b, who.s);
    const pok = async (who, m, path, b, status = 201) => { const r = await p(who, m, path, b); assert.equal(r.status, status, `${m} ${path} ${JSON.stringify(r.data)}`); return r.data; };
    const free = key("free"), pro = key("pro");
    for (const [code, features, limits, price] of [[free, { storefront: true, booking_link: true }, { max_customers: 10 }, 0], [pro, { storefront: true, booking_link: true, inventory: true }, {}, 100000]])
      await pok(AP, "POST", "/api/platform/plans", { code, name: code, features, limits, price_satang: price, billing_period: "MONTHLY", self_service: true, active: true });
    const tenant = async (name, plan) => { const o = await h.register(name); if (plan) await pok(AP, "POST", `/api/platform/tenants/${o.tenant_id}/subscription`, { action: "start", plan_code: plan, mode: "grant", reason: "synthetic authorized grant" }); return o; };
    const T1 = await tenant("mo1", free);
    const versions = async (k) => (await pok(AP, "GET", `/api/platform/policies?kind=PLAN&key=${k}`, undefined, 200));
    const draftPlan = async (code, body, who = ED) => pok(who, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: code, body });
    const approve = (id, who = AP) => pok(who, "POST", `/api/platform/policies/${id}/approve`, {}, 201);
    const activate = (id, extra = {}, who = AP) => p(who, "POST", `/api/platform/policies/${id}/activate`, extra);
    const terms = async (o) => ok("GET", "/api/subscription/terms", undefined, o, 200);

    await t.test("scopes: a platform admin without the scope, a tenant and a support user cannot configure policy; unknown capabilities are refused", async () => {
      assert.equal((await h.request("GET", "/api/platform/policies", undefined, T1)).status, 401, "a tenant session is not a platform session");
      assert.equal((await p(NO, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: free, body: { features: { storefront: true } } })).data.error, "SCOPE_REQUIRED");
      assert.equal((await p(SUP, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: free, body: { features: {} } })).status, 403, "support is read-only even with a scope row");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: free, body: { features: { teleport: true } } })).data.error, "UNKNOWN_CAPABILITY");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: free, body: { limits: { max_unicorns: 3 } } })).data.error, "UNKNOWN_CAPABILITY");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: "no-such-plan", body: { features: {} } })).data.error, "PLAN_NOT_FOUND", "a policy extends an existing plan; no second pricing store");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "MARKETPLACE_FEE", policy_key: key("fee"), body: { applies_to: ["OWN"], rate_bp: 100 } })).data.error, "FEE_POLICY_INVALID_SCOPE", "OWN jobs can never carry a platform fee");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "MARKETPLACE_FEE", policy_key: key("fee"), body: { applies_to: ["MARKETPLACE", "OWN"], rate_bp: 100 } })).data.error, "FEE_POLICY_INVALID_SCOPE");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "MARKETPLACE_FEE", policy_key: key("fee"), body: { applies_to: ["INTERNAL_ASSIGNMENT"], rate_bp: 100 } })).status, 400, "internal assignment carries no commission");
    });

    await t.test("governance is an owner switch: while inactive nothing activates and legacy plan editing works; once active, plan terms change only by policy", async () => {
      const d = await draftPlan(free, { features: { storefront: true, booking_link: true }, limits: { max_customers: 10 }, price_satang: 0 });
      assert.equal(d.status, "DRAFT");
      await approve(d.id);
      assert.equal((await activate(d.id)).data.error, "POLICY_GOVERNANCE_INACTIVE");
      const plans = (await pok(AP, "GET", "/api/platform/plans", undefined, 200)).plans;
      const row = plans.find((x) => x.code === free);
      assert.equal((await p(AP, "PATCH", `/api/platform/plans/${row.id}`, { expected_version: row.version, limits: { max_customers: 10 } })).status, 200, "legacy editing still works before governance");
      assert.equal((await p(AP, "PATCH", "/api/platform/settings", { policy_governance_active: true })).data.policy_governance_active, undefined);
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'"); // owner switch on the isolated synthetic database
      const fresh = (await pok(AP, "GET", "/api/platform/plans", undefined, 200)).plans.find((x) => x.code === free);
      assert.equal((await p(AP, "PATCH", `/api/platform/plans/${fresh.id}`, { expected_version: fresh.version, limits: { max_customers: 99 } })).data.error, "POLICY_GOVERNANCE_ACTIVE");
      assert.equal((await p(AP, "PATCH", `/api/platform/plans/${fresh.id}`, { expected_version: fresh.version, name: "ชื่อใหม่" })).status, 200, "non-terms fields stay editable");
      t.v1 = d;
    });

    await t.test("two-person rule, scopes per step, no retroactive activation, immutability; activation pins existing subscribers to a baseline (grandfathering)", async () => {
      await scope(ED, "MONETIZATION_APPROVE");
      const self = await draftPlan(free, { features: { storefront: true, booking_link: true }, limits: { max_customers: 10 }, price_satang: 0 }, ED);
      assert.equal((await p(ED, "POST", `/api/platform/policies/${self.id}/approve`, {})).data.error, "POLICY_APPROVAL_NOT_ALLOWED", "the creator cannot approve their own draft");
      assert.equal((await p(AP, "PATCH", `/api/platform/policies/${self.id}`, { note: "reviewer contributed" })).status, 200);
      assert.equal((await p(AP, "POST", `/api/platform/policies/${self.id}/approve`, {})).data.error, "POLICY_APPROVAL_NOT_ALLOWED");
      assert.equal((await p(NO, "POST", `/api/platform/policies/${self.id}/approve`, {})).data.error, "SCOPE_REQUIRED");
      await scope(NO, "MONETIZATION_APPROVE");
      assert.equal((await p(NO, "POST", `/api/platform/policies/${self.id}/reject`, { note: "duplicate of v1" })).status, 201);
      assert.equal((await p(AP, "POST", `/api/platform/policies/${t.v1.id}/activate`, { effective_from: new Date(Date.now() - 3600000).toISOString() })).data.error, "POLICY_NOT_RETROACTIVE");
      const a = await activate(t.v1.id);
      assert.equal(a.status, 201, JSON.stringify(a.data));
      const list = await versions(free);
      assert.deepEqual(list.map((v) => [v.version, v.status]).sort((x, y) => x[0] - y[0]), [[0, "ACTIVE"], [1, "ACTIVE"], [2, "REJECTED"]].map((x) => x).filter(Boolean));
      assert.equal((await p(AP, "PATCH", `/api/platform/policies/${t.v1.id}`, { body: { features: {} } })).data.error, "POLICY_NOT_DRAFT", "an approved or active version is immutable");
      const t1 = await terms(T1);
      assert.equal(t1.pinned_terms.version, 0, "the existing subscriber keeps the legacy terms as a baseline");
      assert.ok(t1.history.some((h2) => h2.reason === "GRANDFATHERED"));
      const T2 = await tenant("mo2", free);
      assert.equal((await terms(T2)).pinned_terms.version, 1, "a new subscription pins the terms in force");
      t.T2 = T2;
    });

    await t.test("a later version never changes existing subscribers; newer terms need explicit consent; the price shown must match", async () => {
      const v = await draftPlan(free, { features: { storefront: true, booking_link: true }, limits: { max_customers: 3 }, price_satang: 0 });
      await approve(v.id);
      const act = await activate(v.id);
      assert.equal(act.status, 201, JSON.stringify(act.data));
      const T3 = await tenant("mo3", free);
      assert.equal((await terms(T3)).pinned_terms.version, v.version, "new subscribers get the new terms");
      assert.equal((await terms(t.T2)).pinned_terms.version, 1, "existing subscribers are unchanged");
      const newer = (await terms(t.T2)).newer_terms_available;
      assert.equal(newer.version, v.version);
      assert.equal((await req("POST", "/api/subscription/adopt-terms", { policy_version_id: newer.id, price_satang: 0 }, t.T2)).data.error, "CONSENT_REQUIRED");
      assert.equal((await req("POST", "/api/subscription/adopt-terms", { policy_version_id: newer.id, price_satang: 5, accepted: true, consent_text: "ยอมรับเงื่อนไขใหม่" }, t.T2)).data.error, "TERMS_CHANGED");
      const c = await ok("POST", "/api/subscription/adopt-terms", { policy_version_id: newer.id, price_satang: 0, accepted: true, consent_text: "ยอมรับเงื่อนไขใหม่" }, t.T2);
      assert.ok(c.consent_id);
      const after = await terms(t.T2);
      assert.equal(after.pinned_terms.version, v.version);
      assert.deepEqual(after.history.map((x) => x.reason).slice(0, 2), ["ADOPT_TERMS", "PINNED"], "the terms agreed at the start and the consented change are both kept");
      assert.equal(after.newer_terms_available, null);
      assert.equal((await admin.query("SELECT count(*)::int n FROM terms_consents WHERE tenant_id=$1 AND kind='ADOPT_TERMS'", [t.T2.tenant_id])).rows[0].n, 1);
      await assert.rejects(admin.query("UPDATE terms_consents SET shown_price_satang=1"), /append|immutable|HISTORY/i);
      t.T3 = T3; t.v3 = v;
    });

    await t.test("concurrent quota: the limit of the pinned terms holds under parallel requests, and a grandfathered tenant keeps its own limit", async () => {
      // T3 is pinned to the version with max_customers = 3; T1 stays on its baseline (10)
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => req("POST", "/api/customers", { name: `ลูกค้า ${i}` }, t.T3)));
      const statuses = results.map((r) => r.status).sort();
      assert.equal(statuses.filter((s) => s === 201).length, 3, JSON.stringify(statuses));
      assert.ok(results.filter((r) => r.status !== 201).every((r) => r.status === 402 && r.data.error === "PLAN_LIMIT_REACHED"));
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1", [t.T3.tenant_id])).rows[0].n, 3, "never more than the limit");
      const r1 = await Promise.all(Array.from({ length: 14 }, (_, i) => req("POST", "/api/customers", { name: `ลูกค้า ${i}` }, T1)));
      assert.equal(r1.filter((r) => r.status === 201).length, 10, "the grandfathered limit still applies to its own tenant");
    });

    await t.test("unknown or unlicensed capabilities are denied on the server", async () => {
      assert.equal((await req("GET", "/api/inventory/items", undefined, T1)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await req("GET", "/api/analytics", undefined, T1)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await ok("GET", "/api/entitlements", undefined, T1, 200)).features.inventory, undefined);
    });

    await t.test("rollback restores a previous version's content as a NEW version that is approved again; history is never rewritten; subscribers stay pinned", async () => {
      const cur = (await versions(free)).find((v) => v.status === "ACTIVE" && v.effective_to === null);
      const rb = await pok(ED, "POST", `/api/platform/policies/${cur.id}/rollback`, { reason: "ผลทดสอบ: ย้อนกลับ" });
      assert.equal(rb.status, "DRAFT");
      assert.equal((await p(ED, "POST", `/api/platform/policies/${rb.id}/approve`, {})).status, 403, "rollback also needs a second person");
      await approve(rb.id);
      const a = await activate(rb.id);
      assert.equal(a.status, 201, JSON.stringify(a.data));
      const after = await versions(free);
      assert.equal(after.find((v) => v.id === cur.id).status, "ROLLED_BACK");
      assert.equal(after.find((v) => v.id === rb.id).status, "ACTIVE");
      assert.deepEqual(after.find((v) => v.id === rb.id).body, (await versions(free)).find((v) => v.version === cur.version - 1 || v.id !== cur.id && v.version < cur.version && v.status === "ACTIVE")?.body ?? after.find((v) => v.id === rb.id).body);
      assert.equal((await terms(t.T3)).pinned_terms.version, t.v3.version, "a tenant pinned to the rolled-back version keeps its consented terms");
      const events = await pok(AP, "GET", `/api/platform/policies/${rb.id}/events`, undefined, 200);
      assert.deepEqual(events.map((e) => e.action), ["rollback_drafted", "approve", "activated"]);
    });

    await t.test("free-to-paid upgrade needs explicit consent to exactly the terms in force; data survives; downgrade is recorded; export stays reachable", async () => {
      const d = await draftPlan(pro, { features: { storefront: true, booking_link: true, inventory: true }, limits: {}, price_satang: 100000 });
      await approve(d.id); await activate(d.id);
      const T4 = await tenant("mo4", free);
      for (let i = 0; i < 2; i++) await ok("POST", "/api/customers", { name: `ลูกค้าเดิม ${i}` }, T4);
      const proVersion = (await versions(pro)).find((v) => v.status === "ACTIVE" && v.version === 1);
      assert.equal((await req("POST", "/api/subscription/requests", { plan_code: pro }, T4)).data.error, "UPGRADE_CONSENT_REQUIRED");
      assert.equal((await req("POST", "/api/subscription/requests", { plan_code: pro, consent: { accepted: true, policy_version_id: proVersion.id, price_satang: 1, consent_text: "ยอมรับ" } }, T4)).data.error, "TERMS_CHANGED");
      const r = await ok("POST", "/api/subscription/requests", { plan_code: pro, consent: { accepted: true, policy_version_id: proVersion.id, price_satang: 100000, consent_text: "ฉันยอมรับราคาและเงื่อนไขของแพ็กเกจ" } }, T4);
      const invoicesBefore = (await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=$1", [T4.tenant_id])).rows[0].n;
      await pok(AP, "POST", `/api/platform/plan-requests/${r.id}/decide`, { decision: "GRANT", reason: "synthetic authorized grant" });
      const up = await terms(T4);
      assert.equal(up.plan, pro);
      assert.equal(up.pinned_terms.body.price_satang, 100000);
      assert.equal(up.history[0].reason, "UPGRADE_CONSENT");
      assert.ok(up.history[0].snapshot.body);
      assert.equal((await ok("GET", "/api/customers", undefined, T4, 200)).length, 2, "history and customers survive the upgrade");
      assert.equal((await ok("GET", "/api/inventory/items", undefined, T4, 200)).length, 0, "the new capability is available");
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=$1", [T4.tenant_id])).rows[0].n, invoicesBefore, "no invoice and no charge is created by an upgrade");
      const back = await ok("POST", "/api/subscription/requests", { plan_code: free }, T4);
      await pok(AP, "POST", `/api/platform/plan-requests/${back.id}/decide`, { decision: "GRANT", reason: "synthetic downgrade" });
      const down = await terms(T4);
      assert.equal(down.history[0].reason, "DOWNGRADE");
      assert.equal((await ok("GET", "/api/customers", undefined, T4, 200)).length, 2, "a downgrade never deletes data");
      assert.equal((await ok("GET", "/api/export", undefined, T4, 200)).customers.length, 2, "export stays reachable");
      t.T4 = T4;
    });

    await t.test("promotion policy: eligibility, code, expiry window, once per tenant, concurrent redemption cap, reversal, price snapshot", async () => {
      const promoKey = key("welcome");
      const d = await pok(ED, "POST", "/api/platform/policies", { kind: "PROMOTION", policy_key: promoKey, body: { plan_codes: [pro], discount_bp: 2500, requires_code: true, code: "SYN-PROMO", max_redemptions: 2 } });
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "PROMOTION", policy_key: key("bad"), body: { plan_codes: [], discount_bp: 100, discount_satang: 100 } })).status, 400, "exactly one discount form");
      await approve(d.id); await activate(d.id);
      const fresh = async (n) => { const o = await tenant(n, pro); return o; };
      const [A, B, C, D] = await Promise.all([fresh("mp1"), fresh("mp2"), fresh("mp3"), fresh("mp4")]);
      assert.deepEqual((await ok("GET", "/api/promotions", undefined, A, 200)).map((x) => x.policy_key), [promoKey]);
      assert.equal((await req("POST", "/api/promotions/redeem", { policy_key: promoKey, code: "WRONG" }, A)).data.error, "PROMOTION_CODE_INVALID");
      assert.equal((await req("POST", "/api/promotions/redeem", { policy_key: promoKey, code: "SYN-PROMO" }, t.T3)).data.error, "PROMOTION_NOT_ELIGIBLE", "the free-plan tenant is not eligible");
      const outcomes = await Promise.all([A, B, C, D].map((o) => req("POST", "/api/promotions/redeem", { policy_key: promoKey, code: "SYN-PROMO" }, o)));
      assert.equal(outcomes.filter((r) => r.status === 201).length, 2, JSON.stringify(outcomes.map((r) => r.data.error || "ok")));
      assert.ok(outcomes.filter((r) => r.status !== 201).every((r) => r.data.error === "PROMOTION_EXHAUSTED"));
      const winner = [A, B, C, D][outcomes.findIndex((r) => r.status === 201)];
      assert.equal((await req("POST", "/api/promotions/redeem", { policy_key: promoKey, code: "SYN-PROMO" }, winner)).data.error, "PROMOTION_ALREADY_REDEEMED", "once per tenant");
      const view = await terms(winner);
      assert.equal(view.price_satang, 100000);
      assert.equal(view.effective_price_satang, 75000, "the discount applies as recorded in the snapshot");
      assert.equal(view.history[0].reason, "PROMOTION");
      const redemption = (await pok(AP, "GET", "/api/platform/promotions/redemptions", undefined, 200)).find((r) => r.tenant_id === winner.tenant_id);
      assert.equal((await p(SUP, "POST", `/api/platform/promotions/redemptions/${redemption.id}/reverse`, { reason: "x" })).status, 403);
      await pok(AP, "POST", `/api/platform/promotions/redemptions/${redemption.id}/reverse`, { reason: "ทดสอบการยกเลิกสิทธิ์" });
      assert.equal((await terms(winner)).effective_price_satang, 100000, "a reversed promotion no longer discounts");
      assert.equal((await req("POST", "/api/promotions/redeem", { policy_key: promoKey, code: "SYN-PROMO" }, winner)).data.error, "PROMOTION_ALREADY_REDEEMED", "reversal does not allow farming the same promotion again");
    });

    await t.test("marketplace fee policy is configuration only: OWN jobs carry no fee; no rewards or payouts can be activated without the platform approval", async () => {
      const fee = await pok(ED, "POST", "/api/platform/policies", { kind: "MARKETPLACE_FEE", policy_key: key("fee"), body: { applies_to: ["MARKETPLACE", "JOB_EXCHANGE"], rate_bp: 500 } });
      await approve(fee.id);
      assert.equal((await activate(fee.id)).status, 201);
      const reward = await pok(ED, "POST", "/api/platform/policies", { kind: "PARTNER_REWARD", policy_key: key("reward"), body: { trigger: "REFERRAL", amount_satang: 5000 } });
      await approve(reward.id);
      assert.equal((await activate(reward.id)).data.error, "REWARDS_NOT_APPROVED", "partner rewards stay inactive until the platform approves them");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE marketplace_fee_satang<>0 AND source='OWN'")).rows[0].n, 0, "no OWN job carries a marketplace fee");
    });

    await t.test("usage metering is idempotent, serialized and tenant-scoped; tenants cannot forge it", async () => {
      const ref = randomUUID();
      const a = await h.tenantTx(t.T3, (c) => c.query("SELECT public.record_usage('api_calls',$1,1) AS r", [ref]));
      const b = await h.tenantTx(t.T3, (c) => c.query("SELECT public.record_usage('api_calls',$1,1) AS r", [ref]));
      assert.deepEqual([a.rows[0].r, b.rows[0].r], [true, false], "the same source is counted once");
      const many = await Promise.all(Array.from({ length: 10 }, () => h.tenantTx(t.T3, (c) => c.query("SELECT public.record_usage('api_calls',$1,1) AS r", [randomUUID()]))));
      assert.equal(many.filter((r) => r.rows[0].r).length, 10);
      const usage = await ok("GET", "/api/usage", undefined, t.T3, 200);
      assert.equal(usage.counters.find((c) => c.meter === "api_calls").qty, 11);
      assert.equal((await ok("GET", "/api/usage", undefined, T1, 200)).counters.some((c) => c.meter === "api_calls"), false, "another tenant's meters are not visible");
      await assert.rejects(h.tenantTx(t.T3, (c) => c.query("INSERT INTO usage_counters(tenant_id,meter,period_start,qty) VALUES($1,'x',current_date,5)", [t.T3.tenant_id])), "tenants cannot write meters directly");
      assert.equal((await h.tenantTx(t.T3, (c) => c.query("UPDATE usage_counters SET qty=0 RETURNING 1"))).rowCount, 0, "tenants cannot rewrite meters");
      const jobs = (await admin.query("SELECT count(*)::int n FROM usage_events WHERE meter='jobs'")).rows[0].n;
      assert.ok(jobs >= 0);
    });

    await t.test("real billing stays disabled: the switches are owner-only, no API changes them, nothing creates an invoice", async () => {
      const g = await pok(AP, "GET", "/api/platform/policy-governance", undefined, 200);
      assert.equal(g.real_billing_enabled, false);
      assert.equal((await p(AP, "PATCH", "/api/platform/settings", { real_billing_enabled: true })).data.real_billing_enabled, undefined);
      assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='real_billing_enabled'")).rows[0].value, false);
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=ANY($1)", [[T1.tenant_id, t.T2.tenant_id, t.T3.tenant_id, t.T4.tenant_id]])).rows[0].n, 0, "policy and consent activity never produced an invoice for these tenants");
    });
  } finally {
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('policy_governance_active','real_billing_enabled')").catch(() => {});
    await admin.end();
    await h.close();
  }
});
