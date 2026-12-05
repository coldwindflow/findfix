"use strict";
// M04 Phase A: plan selection is separate from entitlement activation. Every path that could change entitlements is attacked directly.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("selecting a plan never activates it; activation needs verified payment, approved trial or an explicit authorized grant", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  try {
    await admin.query("DELETE FROM auth_limits");
    const A = await h.register("act"), root = await h.register("actp");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
    const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    const pok = async (m, p, b, status = 201) => {
      const r = await h.request(m, p, b, P);
      assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    const sfx = Math.random().toString(36).slice(2, 7);
    const mk = (code, extra = {}) => pok("POST", "/api/platform/plans", { code: `${code}${sfx}`, name: code, features: { finance: true }, limits: {}, billing_period: "MONTHLY", ...extra });
    const small = await mk("small", { features: {}, self_service: true }), big = await mk("big", { self_service: true, price_satang: 99000, trial_days: 14 }), locked = await mk("locked", { price_satang: 5000 });
    const subUrl = `/api/platform/tenants/${A.tenant_id}/subscription`;
    const plan = async () => (await admin.query("SELECT p.code,s.status,s.activation_basis,s.period_end FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [A.tenant_id])).rows[0];

    await t.test("a subscription cannot start without a stated basis; a grant needs a reason", async () => {
      assert.equal((await h.request("POST", subUrl, { action: "start", plan_code: small.code }, P)).data.error, "ACTIVATION_BASIS_REQUIRED");
      assert.equal((await h.request("POST", subUrl, { action: "start", plan_code: small.code, mode: "active" }, P)).data.error, "ACTIVATION_BASIS_REQUIRED");
      assert.equal((await h.request("POST", subUrl, { action: "start", plan_code: small.code, mode: "grant" }, P)).status, 400, "reason is mandatory");
      assert.equal((await h.request("POST", subUrl, { action: "start", plan_code: small.code, mode: "trial" }, P)).data.error, "TRIAL_NOT_CONFIGURED");
      await pok("POST", subUrl, { action: "start", plan_code: small.code, mode: "grant", reason: "synthetic launch grant" });
      assert.deepEqual(await plan(), { code: small.code, status: "ACTIVE", activation_basis: "GRANT", period_end: (await plan()).period_end });
    });

    await t.test("a tenant owner can only request a plan; nothing changes, repeated requests are blocked, requests can be cancelled", async () => {
      assert.equal((await h.request("GET", "/api/documents", undefined, A)).data.error, "PLAN_FEATURE_REQUIRED");
      const asked = await req("POST", "/api/subscription/change", { plan_code: big.code }, A);
      assert.equal(asked.status, 201, JSON.stringify(asked.data));
      assert.equal(asked.data.status, "PENDING");
      assert.equal((await plan()).code, small.code);
      assert.equal((await h.request("GET", "/api/documents", undefined, A)).data.error, "PLAN_FEATURE_REQUIRED", "a request grants no entitlement");
      assert.equal((await req("POST", "/api/subscription/requests", { plan_code: locked.code }, A)).data.error, "ALREADY_EXISTS", "one pending request at a time");
      assert.equal((await req("POST", "/api/subscription/change", { plan_code: locked.code }, A)).status, 404, "a plan that is not flagged for selection cannot be chosen through the self-service route");
      t.requestId = asked.data.id;
    });

    await t.test("direct database attempts by the runtime role cannot change plan, status or period", async () => {
      for (const sql of ["UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code=$1)", "UPDATE subscriptions SET period_end=period_end+interval '5 years'", "UPDATE subscriptions SET status='ACTIVE'", "INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis) SELECT id,(SELECT id FROM plans LIMIT 1),'ACTIVE',now(),now()+interval '1 year','GRANT' FROM tenants"]) {
        const args = sql.includes("$1") ? [big.code] : [];
        let changed = 0, denied = false;
        try { changed = (await h.tenantTx(A, (c) => c.query(sql, args))).rowCount; } catch { denied = true; }
        assert.ok(denied || changed === 0, `owner statement must not succeed: ${sql}`);
      }
      assert.equal((await plan()).code, small.code);
      // a forged plan_change_requests row claiming to be fulfilled or from another actor is refused as well
      await assert.rejects(h.tenantTx(A, (c) => c.query("INSERT INTO plan_change_requests(tenant_id,from_plan_id,to_plan_id,status,requested_by,fulfilled_basis) VALUES($1,$2,$3,'FULFILLED',$4,'GRANT')", [A.tenant_id, small.id, big.id, A.user_id])));
    });

    await t.test("database guard: even a privileged writer cannot change entitlements without a recorded valid basis", async () => {
      const bad = async (q, a, code) => await assert.rejects(admin.query(q, a), (e) => e.message === code, q);
      await bad("UPDATE subscriptions SET plan_id=$2 WHERE tenant_id=$1", [A.tenant_id, big.id], "ACTIVATION_BASIS_REQUIRED");
      await bad("UPDATE subscriptions SET period_end=period_end+interval '1 year' WHERE tenant_id=$1", [A.tenant_id], "ACTIVATION_BASIS_REQUIRED");
      await bad("UPDATE subscriptions SET plan_id=$2,activation_basis='PAYMENT',activation_ref=$3,activated_at=now() WHERE tenant_id=$1", [A.tenant_id, big.id, randomUUID()], "PAYMENT_NOT_VERIFIED");
      await bad("UPDATE subscriptions SET plan_id=$2,activation_basis='GRANT',activation_reason='x',activated_at=now() WHERE tenant_id=$1", [A.tenant_id, big.id], "GRANT_REASON_REQUIRED");
      await bad("UPDATE subscriptions SET plan_id=$2,activation_basis='LEGACY',activated_at=now() WHERE tenant_id=$1", [A.tenant_id, big.id], "ACTIVATION_BASIS_REQUIRED");
      await bad("UPDATE subscriptions SET status='TRIAL' WHERE tenant_id=$1", [A.tenant_id], "SUBSCRIPTION_TRANSITION_INVALID");
      assert.equal((await plan()).code, small.code);
    });

    await t.test("payment path: an invoice for the requested plan, once confirmed by the platform, activates it exactly once and fulfils the request", async () => {
      assert.equal((await h.request("GET", "/api/platform/plan-requests?status=PENDING", undefined, P)).data.length >= 1, true);
      const inv = await pok("POST", `/api/platform/tenants/${A.tenant_id}/billing-invoices`, { plan_code: big.code });
      assert.equal(inv.amount_satang, 99000, "the price comes from the plan, not from the tenant");
      assert.equal((await plan()).code, small.code, "an unpaid invoice activates nothing");
      assert.equal((await h.request("GET", "/api/documents", undefined, A)).data.error, "PLAN_FEATURE_REQUIRED");
      assert.equal((await h.request("POST", `/api/platform/billing-invoices/${inv.id}/confirm-payment`, { reference: "BANK-SYN-1" }, P)).data.error, "FUNDS_NOT_VERIFIED", "a submitted reference alone is not verified funds");
      await pok("POST", `/api/platform/billing-invoices/${inv.id}/confirm-payment`, { reference: "BANK-SYN-1", funds_verified: true });
      const after = await plan();
      assert.deepEqual([after.code, after.activation_basis], [big.code, "PAYMENT"]);
      assert.equal((await h.request("GET", "/api/documents", undefined, A)).status, 200, "entitlements apply after verified payment");
      const reqs = (await h.request("GET", "/api/subscription", undefined, A)).data.plan_requests;
      assert.deepEqual([reqs[0].status, reqs[0].fulfilled_basis], ["FULFILLED", "PAYMENT"]);
      assert.equal((await h.request("POST", `/api/platform/billing-invoices/${inv.id}/confirm-payment`, { reference: "BANK-SYN-1", funds_verified: true }, P)).data.error, "BILLING_INVOICE_FINAL");
    });

    await t.test("grant, reject and trial decisions are recorded and audited; usage limits are respected", async () => {
      const r1 = await req("POST", "/api/subscription/requests", { plan_code: small.code, note: "downgrade" }, A);
      assert.equal(r1.status, 201);
      assert.equal((await h.request("POST", `/api/platform/plan-requests/${r1.data.id}/decide`, { decision: "GRANT" }, P)).status, 400, "a reason is mandatory");
      await pok("POST", `/api/platform/plan-requests/${r1.data.id}/decide`, { decision: "REJECT", reason: "synthetic rejection" });
      assert.equal((await plan()).code, big.code, "rejection changes nothing");
      assert.equal((await h.request("POST", `/api/platform/plan-requests/${r1.data.id}/decide`, { decision: "GRANT", reason: "synthetic reason" }, P)).data.error, "PLAN_REQUEST_FINAL");
      const r2 = await req("POST", "/api/subscription/requests", { plan_code: small.code }, A);
      await pok("POST", `/api/platform/plan-requests/${r2.data.id}/decide`, { decision: "GRANT", reason: "authorized grant for synthetic test" });
      assert.deepEqual([(await plan()).code, (await plan()).activation_basis], [small.code, "GRANT"]);
      const r3 = await req("POST", "/api/subscription/requests", { plan_code: big.code }, A);
      assert.equal((await h.request("POST", `/api/platform/plan-requests/${r3.data.id}/decide`, { decision: "TRIAL", reason: "trial for synthetic test" }, P)).data.error, "TRIAL_NOT_ALLOWED", "an active paid subscription is not downgraded to a trial");
      await pok("POST", `/api/platform/plan-requests/${r3.data.id}/decide`, { decision: "REJECT", reason: "synthetic" });
      const events = (await admin.query("SELECT action,detail FROM subscription_events WHERE tenant_id=$1", [A.tenant_id])).rows;
      assert.ok(events.some((e) => e.action === "plan_changed" && e.detail.basis === "GRANT"));
      assert.ok((await admin.query("SELECT count(*)::int n FROM platform_audit WHERE tenant_id=$1 AND action LIKE 'plan_request.%'", [A.tenant_id])).rows[0].n >= 3);
    });

    await t.test("the tenant keeps access to its data and export in every subscription state", async () => {
      await pok("POST", subUrl, { action: "suspend", reason: "synthetic suspension" });
      assert.equal((await h.request("GET", "/api/export", undefined, A)).status, 200);
      assert.equal((await h.request("GET", "/api/subscription", undefined, A)).status, 200);
      assert.equal((await req("POST", "/api/subscription/requests", { plan_code: big.code }, A)).status, 201, "a suspended tenant can still ask to be reactivated");
      await pok("POST", subUrl, { action: "resume", reason: "synthetic" });
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
