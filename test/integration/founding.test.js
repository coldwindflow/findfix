"use strict";
// M06 Phase B (T41-related and T39 benefit pinning): the Founding Member Program with SYNTHETIC providers and policy fixtures. No capacity, eligibility or benefit value here is a proposal.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("founding program: configurable capacity and eligibility, application lifecycle, concurrent approval, pinned benefits, consent to newer terms, real statistics, isolation", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const NET = { "X-Actor": "network" };
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201, extra = {}) => {
    const r = await req(m, p, b, s, extra);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const sfx = randomUUID().slice(0, 6);
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('founding_applications_open')");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'");
    const mk = async (name, role = "admin") => { const u = await h.register(name); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,$2)", [u.user_id, role]); const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); return { user: u, s: { cookie: r.cookie, csrf: r.data.csrf_token } }; };
    const FA = await mk("fo-fa"), ED = await mk("fo-ed"), AP = await mk("fo-ap"), NO = await mk("fo-no");
    const scope = (u, ...s) => admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [u.user.user_id, s]);
    await scope(FA, "FOUNDING_ADMIN"); await scope(ED, "MONETIZATION_EDIT"); await scope(AP, "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE");
    const p = (who, m, path, b) => h.request(m, path, b, who.s);
    const pok = async (who, m, path, b, status = 201) => { const r = await p(who, m, path, b); assert.equal(r.status, status, `${m} ${path} ${JSON.stringify(r.data)}`); return r.data; };
    const indep = async (n) => { const r = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-fo${n}@example.test`, password: "Synthetic-password-123", name: "ช่างอิสระ " + n, role: "provider" }); const s = { cookie: r.cookie, csrf: r.data.csrf_token }; await ok("POST", "/api/network/provider", { display_name: "ช่าง " + n, description: "ทดสอบ" }, s, 201, NET); return s; };
    const free = `free-${sfx}`;
    await pok(AP, "POST", "/api/platform/plans", { code: free, name: free, features: { storefront: true, provider_network: true }, limits: { max_customers: 2 }, price_satang: 0, billing_period: "MONTHLY", self_service: true, active: true });
    const biz = await h.register("fo-biz");
    await pok(AP, "POST", `/api/platform/tenants/${biz.tenant_id}/subscription`, { action: "start", plan_code: free, mode: "grant", reason: "synthetic authorized grant" });
    await ok("POST", "/api/network/provider", { display_name: "ร้านทดสอบ", description: "ทดสอบ" }, biz);
    const benefitKey = `founders-${sfx}`;
    const benefit = async (limits, features = { inventory: true }) => { const d = await pok(ED, "POST", "/api/platform/policies", { kind: "FOUNDING_BENEFIT", policy_key: benefitKey, body: { features, limits, notes: "synthetic fixture" } }); await pok(AP, "POST", `/api/platform/policies/${d.id}/approve`, {}); await pok(AP, "POST", `/api/platform/policies/${d.id}/activate`, {}); return d; };
    let program, b1;

    await t.test("closed by default; configuration is scoped; an open program needs a configured capacity; public numbers are real", async () => {
      assert.deepEqual((await h.request("GET", "/api/public/founding")).data, { open: false });
      assert.equal((await p(NO, "POST", "/api/platform/founding/programs", { name: "x" })).data.error, "SCOPE_REQUIRED");
      program = await pok(FA, "POST", "/api/platform/founding/programs", { name: "Founding Technician (synthetic)", benefit_policy_key: benefitKey, eligibility: { provider_kinds: ["INDEPENDENT", "BUSINESS"] } });
      assert.equal((await p(FA, "POST", `/api/platform/founding/programs/${program.id}/open`, {})).data.error, "CAPACITY_NOT_CONFIGURED");
      assert.equal((await p(FA, "PATCH", `/api/platform/founding/programs/${program.id}`, { capacity: 0 })).data.error, "INVALID_CAPACITY");
      await pok(FA, "PATCH", `/api/platform/founding/programs/${program.id}`, { capacity: 3 }, 200);
      await pok(FA, "POST", `/api/platform/founding/programs/${program.id}/open`, {});
      assert.deepEqual((await h.request("GET", "/api/public/founding")).data, { open: false }, "an open program is still hidden until the owner switch is on");
      b1 = await benefit({ max_customers: 5 });
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='founding_applications_open'"); // owner switch on the isolated synthetic database
      const pub = (await h.request("GET", "/api/public/founding")).data;
      assert.deepEqual([pub.open, pub.capacity, pub.members], [true, 3, 0], "no invented member count: zero members shows zero");
      assert.equal((await pok(FA, "GET", "/api/platform/founding/stats", undefined, 200)).programs[0].seats_remaining, 3);
    });

    let tech1, tech2;
    await t.test("application lifecycle from the provider's own context (independent and business); duplicates and bad referral codes are refused", async () => {
      tech1 = await indep(1); tech2 = await indep(2);
      const before = await ok("GET", "/api/network/founding", undefined, tech1, 200, NET);
      assert.equal(before.open, true);
      assert.equal(before.application, null);
      assert.equal((await req("POST", "/api/network/founding/apply", { referral_code: "bad" }, tech1, NET)).data.error, "INVALID_REFERRAL_CODE");
      const a1 = await ok("POST", "/api/network/founding/apply", { statement: "ช่างแอร์ 5 ปี" }, tech1, 201, NET);
      assert.equal(a1.status, "SUBMITTED");
      assert.equal((await req("POST", "/api/network/founding/apply", {}, tech1, NET)).data.error, "ALREADY_APPLIED", "one application per provider per program");
      await ok("POST", "/api/network/founding/apply", { referral_code: "ABCD2345" }, tech2, 201, NET);
      await ok("POST", "/api/network/founding/apply", {}, biz);
      assert.equal((await req("POST", "/api/network/founding/apply", {}, await h.register("fo-none"))).status, 404, "a tenant without a provider profile cannot apply");
      assert.equal((await ok("GET", "/api/network/founding", undefined, tech1, 200, NET)).application.status, "SUBMITTED");
      assert.equal((await ok("GET", "/api/network/founding", undefined, tech2, 200, NET)).application.id !== (await ok("GET", "/api/network/founding", undefined, tech1, 200, NET)).application.id, true, "each provider sees only its own application");
      await ok("POST", "/api/network/founding/withdraw", {}, tech2, 201, NET);
      assert.equal((await ok("GET", "/api/network/founding", undefined, tech2, 200, NET)).application.status, "WITHDRAWN");
    });

    await t.test("eligibility is configuration: the requirement is enforced at application and again at approval", async () => {
      await pok(FA, "PATCH", `/api/platform/founding/programs/${program.id}`, { eligibility: { provider_kinds: ["INDEPENDENT", "BUSINESS"], require_verified: true } }, 200);
      const t3 = await indep(3);
      assert.equal((await req("POST", "/api/network/founding/apply", {}, t3, NET)).data.error, "NOT_VERIFIED", "no verification is claimed: an unverified provider is not eligible");
      await pok(FA, "PATCH", `/api/platform/founding/programs/${program.id}`, { eligibility: { provider_kinds: ["INDEPENDENT", "BUSINESS"], require_verified: false } }, 200);
      assert.equal((await p(FA, "PATCH", `/api/platform/founding/programs/${program.id}`, { eligibility: { provider_kinds: ["ROBOT"] } })).data.error, "INVALID_ELIGIBILITY");
    });

    await t.test("approval and rejection: decisions are scoped, a rejection needs a reason, decisions are final, the benefit version in force is pinned", async () => {
      const apps = await pok(FA, "GET", "/api/platform/founding/applications?status=SUBMITTED", undefined, 200);
      assert.equal(apps.length, 2);
      assert.equal((await p(NO, "GET", "/api/platform/founding/applications")).data.error, "SCOPE_REQUIRED");
      const forTech1 = apps.find((a) => a.display_name === "ช่าง 1");
      assert.equal((await p(FA, "POST", `/api/platform/founding/applications/${forTech1.id}/decide`, { decision: "MAYBE" })).data.error, "INVALID_DECISION");
      const ok1 = await pok(FA, "POST", `/api/platform/founding/applications/${forTech1.id}/decide`, { decision: "APPROVE", note: "ผ่านเกณฑ์สังเคราะห์" });
      assert.equal(ok1.member_no, 1);
      assert.equal(ok1.benefit_policy_version_id, b1.id, "the benefit terms in force at approval are pinned");
      assert.equal((await p(FA, "POST", `/api/platform/founding/applications/${forTech1.id}/decide`, { decision: "REJECT", note: "x" })).data.error, "APPLICATION_FINAL");
      const forBiz = apps.find((a) => a.display_name === "ร้านทดสอบ");
      assert.equal((await p(FA, "POST", `/api/platform/founding/applications/${forBiz.id}/decide`, { decision: "REJECT" })).data.error, "NOTE_REQUIRED");
      const approvedBiz = await pok(FA, "POST", `/api/platform/founding/applications/${forBiz.id}/decide`, { decision: "APPROVE" });
      assert.equal(approvedBiz.member_no, 2);
      const mine = await ok("GET", "/api/network/founding", undefined, tech1, 200, NET);
      assert.deepEqual([mine.member.member_no, mine.member.status, mine.history[0].action], [1, "ACTIVE", "GRANTED"]);
      assert.equal(mine.application.status, "APPROVED");
      assert.equal((await h.request("GET", "/api/public/founding")).data.members, 2, "the public count equals the stored members");
      t.bizMember = approvedBiz;
    });

    await t.test("founding benefits overlay the tenant's entitlements and stay pinned when a newer benefit version is activated; adopting it needs consent", async () => {
      const before = (await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1", [biz.tenant_id])).rows[0].n;
      assert.equal(before, 0);
      const created = await Promise.all(Array.from({ length: 8 }, (_, i) => req("POST", "/api/customers", { name: `ลูกค้า ${i}` }, biz)));
      assert.equal(created.filter((r) => r.status === 201).length, 5, "the founding benefit raised the plan limit of 2 to the pinned 5");
      assert.equal((await ok("GET", "/api/inventory/items", undefined, biz, 200)).length, 0, "the benefit also unlocked a capability the plan lacks");
      const b2 = await benefit({ max_customers: 50 });
      const view = await ok("GET", "/api/network/founding", undefined, tech1, 200, NET);
      assert.equal(view.member.benefit_policy_version_id, b1.id, "activating a newer version does not change existing members");
      assert.equal((await req("POST", "/api/network/founding/adopt-benefit", { policy_version_id: b2.id }, tech1, NET)).data.error, "CONSENT_REQUIRED");
      assert.equal((await req("POST", "/api/network/founding/adopt-benefit", { policy_version_id: b1.id, accepted: true }, tech1, NET)).data.error, "TERMS_CHANGED");
      assert.equal((await ok("POST", "/api/network/founding/adopt-benefit", { policy_version_id: b2.id, accepted: true, consent_text: "ยอมรับสิทธิ์ฉบับใหม่" }, tech1, 201, NET)).adopted_version >= 2, true);
      const after = await ok("GET", "/api/network/founding", undefined, tech1, 200, NET);
      assert.equal(after.member.benefit_policy_version_id, b2.id);
      assert.deepEqual(after.history.map((x) => x.action), ["GRANTED", "CONSENTED_TO_NEWER"]);
      await assert.rejects(admin.query("UPDATE founding_entitlement_history SET action='ENDED'"), /append|immutable|HISTORY/i);
    });

    await t.test("capacity holds under concurrent approvals; member numbers are unique; an ended member frees a seat", async () => {
      const pool = await Promise.all([4, 5, 6, 7, 8].map((n) => indep(n)));
      for (const s of pool) await ok("POST", "/api/network/founding/apply", {}, s, 201, NET);
      const apps = (await pok(FA, "GET", "/api/platform/founding/applications?status=SUBMITTED", undefined, 200));
      assert.equal(apps.length, 5);
      const results = await Promise.all(apps.map((a) => p(FA, "POST", `/api/platform/founding/applications/${a.id}/decide`, { decision: "APPROVE" })));
      const won = results.filter((r) => r.status === 201);
      assert.equal(won.length, 1, JSON.stringify(results.map((r) => r.data.error || "ok")));
      assert.ok(results.filter((r) => r.status !== 201).every((r) => r.data.error === "FOUNDING_CAPACITY_FULL"));
      const nos = (await admin.query("SELECT member_no FROM founding_members ORDER BY member_no")).rows.map((r) => r.member_no);
      assert.deepEqual(nos, [1, 2, 3], "no gaps, no duplicates, never above capacity");
      assert.equal((await p(FA, "PATCH", `/api/platform/founding/programs/${program.id}`, { capacity: 2 })).data.error, "CAPACITY_BELOW_MEMBERS", "a configuration change never removes members");
      const m3 = (await admin.query("SELECT id FROM founding_members WHERE member_no=3")).rows[0];
      await pok(FA, "POST", `/api/platform/founding/members/${m3.id}/status`, { status: "ENDED", reason: "สิ้นสุดสิทธิ์ทดสอบ" }, 201);
      const retry = (await pok(FA, "GET", "/api/platform/founding/applications?status=SUBMITTED", undefined, 200))[0];
      assert.equal((await p(FA, "POST", `/api/platform/founding/applications/${retry.id}/decide`, { decision: "APPROVE" })).status, 201, "the freed seat can be allocated");
    });

    await t.test("suspension removes the overlay without deleting data; reinstatement restores it; everything is recorded", async () => {
      const m = (await admin.query("SELECT id FROM founding_members WHERE provider_id=(SELECT id FROM provider_profiles WHERE owner_tenant_id=$1)", [biz.tenant_id])).rows[0];
      await pok(FA, "POST", `/api/platform/founding/members/${m.id}/status`, { status: "SUSPENDED", reason: "ทดสอบ" });
      assert.equal((await req("POST", "/api/customers", { name: "เกินสิทธิ์" }, biz)).data.error, "PLAN_LIMIT_REACHED", "back to the plan limit; existing customers stay");
      assert.equal((await ok("GET", "/api/customers", undefined, biz, 200)).length, 5);
      assert.equal((await req("GET", "/api/inventory/items", undefined, biz)).data.error, "PLAN_FEATURE_REQUIRED", "the capability is gone while suspended");
      await pok(FA, "POST", `/api/platform/founding/members/${m.id}/status`, { status: "ACTIVE", reason: "คืนสิทธิ์" });
      assert.equal((await ok("GET", "/api/inventory/items", undefined, biz, 200)).length, 0, "the unlocked capability returns with the membership");
      assert.deepEqual((await admin.query("SELECT action FROM founding_entitlement_history WHERE member_id=$1 ORDER BY seq", [m.id])).rows.map((r) => r.action), ["GRANTED", "SUSPENDED", "REINSTATED"]);
    });

    await t.test("isolation and honesty: providers see only their own records; statistics are stored rows; nothing is paid", async () => {
      assert.equal((await h.tenantTx(biz, (c) => c.query("SELECT count(*)::int n FROM founding_applications"))).rows[0].n, 1, "a provider reads only its own application");
      assert.equal((await h.tenantTx(biz, (c) => c.query("SELECT count(*)::int n FROM founding_members"))).rows[0].n, 1);
      await assert.rejects(h.tenantTx(biz, (c) => c.query("INSERT INTO founding_members(program_id,provider_id,application_id) SELECT program_id,provider_id,id FROM founding_applications LIMIT 1")), "a provider cannot make itself a member");
      const s = await pok(FA, "GET", "/api/platform/founding/stats", undefined, 200);
      const dbMembers = (await admin.query("SELECT count(*)::int n FROM founding_members WHERE status<>'ENDED'")).rows[0].n;
      assert.equal(s.programs[0].members, dbMembers);
      assert.equal(s.programs[0].seats_remaining, 3 - dbMembers);
      assert.match(s.definitions, /No target, forecast or benefit value/);
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=$1", [biz.tenant_id])).rows[0].n, 0);
    });
  } finally {
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('founding_applications_open','policy_governance_active')").catch(() => {});
    await admin.end();
    await h.close();
  }
});
