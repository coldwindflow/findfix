"use strict";
// SYS-01 FF-007: the subscription screen's data comes from the governed catalogue: per-plan Marketplace commission from the fee policies in
// force (12/10/8), OWN 0%, and the governed limits (customers UNLIMITED). Provisions the catalogue only if this database does not have it yet.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const catalogue = require("../../scripts/lib/commercial-catalogue");

test("SYS-01 plan comparison data comes from the governed catalogue", async () => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const call = async (m, p, b, s) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": randomUUID() }); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  const setting = (k, v) => admin.query("INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [k, JSON.stringify(v)]);
  try {
    if (!(await admin.query("SELECT count(*)::int n FROM plans WHERE code IN ('free','business','team')")).rows[0].n) {
      const pa = async (name, scopes) => {
        const u = await h.register(name);
        await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [u.user_id]);
        for (const s of scopes) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,$2)", [u.user_id, s]);
        const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" });
        return { cookie: r.cookie, csrf: r.data.csrf_token };
      };
      await setting("policy_governance_active", true);
      await catalogue.provision(call, await pa("s01-editor", ["MONETIZATION_EDIT"]), await pa("s01-approver", ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]));
    }
    await setting("free_onboarding_plan_code", "free");
    await setting("free_onboarding_restricted_uat", true);
    const r = await h.request("POST", "/api/register", { email: `s01-${randomUUID().slice(0, 8)}@example.test`, password: "Synthetic-password-123", name: "x", tenant_name: "Plan screen" }, {}, { "Idempotency-Key": randomUUID() });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const s = (await h.request("GET", "/api/subscription", undefined, { cookie: r.cookie, csrf: r.data.csrf_token })).data;
    const byCode = Object.fromEntries(s.self_service_plans.map((p) => [p.code, p]));
    // Every value must equal the catalogue and the policies in force in THIS database (an earlier commercial test may version a price).
    const { selectFeePolicy } = require("../../server/monetization");
    const policies = (await admin.query("SELECT * FROM public.fee_policies_in_force()")).rows;
    for (const code of ["free", "business", "team"]) {
      const p = byCode[code];
      assert.ok(p, `plan ${code} offered`);
      assert.equal(p.price_satang, (await admin.query("SELECT price_satang FROM plans WHERE code=$1", [code])).rows[0].price_satang);
      assert.equal(p.marketplace_rate_bp, selectFeePolicy(policies, "MARKETPLACE", code).body.rate_bp, `${code}: commission from the policy in force`);
      assert.deepEqual(p.terms_limits, (await admin.query("SELECT body FROM public.policy_versions_for_plan($1)", [code])).rows[0].body.limits);
      assert.equal(p.terms_limits.max_customers, "UNLIMITED");
    }
    assert.ok(byCode.free.marketplace_rate_bp > byCode.business.marketplace_rate_bp && byCode.business.marketplace_rate_bp > byCode.team.marketplace_rate_bp, "Fair Share: larger plans pay less commission");
    assert.deepEqual([s.plan.code, s.marketplace_rate_bp, s.own_commission_bp], ["free", byCode.free.marketplace_rate_bp, 0]);
  } finally {
    await admin.end();
    await h.close();
  }
});
