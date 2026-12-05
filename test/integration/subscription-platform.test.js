"use strict";
// M03 Phases B and H: plans, subscriptions, entitlement enforcement, manual billing and platform administration.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { randomUUID } = crypto;
const { Client } = require("pg");
const { harness } = require("./helpers");
const { signedContext } = require("../../server/security-context");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("subscriptions are enforced server-side and the platform stays separate from tenants", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const A = await h.register("suba"), B = await h.register("subb");
    const root = await h.register("plat"), support = await h.register("plat2");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin'),($2,'support')", [root.user_id, support.user_id]);
    const login = async (who) => {
      const r = await h.request("POST", "/api/platform/login", { email: who.email, password: "Synthetic-password-123" });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return { cookie: r.cookie, csrf: r.data.csrf_token, role: r.data.role };
    };
    const P = await login(root), S = await login(support);
    const pok = async (m, p, b, s = P, status = 201) => {
      const r = await h.request(m, p, b, s);
      assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    // tenant fixtures
    for (const owner of [A, B]) await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, A);
    const branch = await ok("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, A);
    const tech = await h.invite(A, "technician", "st1");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, A);
    const dispatcher = await h.invite(A, "dispatcher", "sd");
    const cust = await h.invite(A, "customer", "sc");
    const customer = await ok("POST", "/api/customers", { user_id: cust.user_id, name: "ลูกค้า" }, A);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, A);
    let offset = 3;
    const book = async () => {
      const date = day(offset++), items = [{ service_id: svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date, items }, A);
      return req("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, A);
    };
    const sql = async (q, a = []) => (await admin.query(q, a)).rows;

    await t.test("platform identity: separate login, role split, CSRF, logout; tenant and platform sessions do not cross", async () => {
      assert.equal((await h.request("POST", "/api/platform/login", { email: A.email, password: "Synthetic-password-123" })).status, 401, "a tenant owner is not a platform admin");
      assert.equal((await h.request("POST", "/api/platform/login", { email: root.email, password: "wrong-password-123" })).status, 401);
      assert.equal((await h.request("GET", "/api/platform/plans", undefined, A)).status, 401, "a tenant session is not a platform session");
      assert.equal((await h.request("GET", "/api/session", undefined, { cookie: P.cookie, csrf: P.csrf })).status, 401, "a platform session is not a tenant session");
      assert.equal((await h.request("GET", "/api/jobs", undefined, { cookie: P.cookie, csrf: P.csrf })).status, 401);
      assert.equal((await h.request("POST", "/api/platform/plans", { code: "x1" }, { cookie: P.cookie, csrf: "wrong" })).status, 403, "CSRF is enforced");
      assert.equal((await pok("GET", "/api/platform/session", undefined, P, 200)).role, "admin");
      assert.ok(Array.isArray((await pok("GET", "/api/platform/plans", undefined, S, 200)).plans), "support may read (plans are global, so other suites may have created some)");
      assert.equal((await h.request("POST", "/api/platform/plans", { code: "nope", name: "x" }, S)).status, 403, "support may not write");
      const extra = await login(root);
      await pok("POST", "/api/platform/logout", {}, extra, 201);
      assert.equal((await h.request("GET", "/api/platform/session", undefined, extra)).status, 401, "logout ends the session");
    });

    let basic, full;
    await t.test("plans: validated, configurable, no invented prices or trial lengths", async () => {
      assert.equal((await h.request("POST", "/api/platform/plans", { code: "bad", name: "x", features: { teleport: true } }, P)).data.error, "INVALID_PLAN_FEATURES");
      assert.equal((await h.request("POST", "/api/platform/plans", { code: "bad", name: "x", limits: { max_technicians: -1 } }, P)).data.error, "INVALID_PLAN_LIMITS");
      basic = await pok("POST", "/api/platform/plans", { code: "basic", name: "Basic", features: { finance: false, warranty: true }, limits: { max_technicians: 1, max_branches: 1, max_jobs_per_month: 2 }, billing_period: "MONTHLY" });
      assert.deepEqual([basic.price_satang, basic.trial_days, basic.grace_days], [null, null, null], "nothing is invented");
      full = await pok("POST", "/api/platform/plans", { code: "full", name: "Full", features: { finance: true, warranty: true, retention: true }, limits: {}, billing_period: "MONTHLY", trial_days: 14, grace_days: 3, self_service: true });
      assert.equal((await h.request("POST", "/api/platform/plans", { code: "full", name: "dup" }, P)).status, 409);
      const patched = await pok("PATCH", `/api/platform/plans/${basic.id}`, { expected_version: 1, description: "แพ็กเกจพื้นฐาน" }, P, 200);
      assert.equal(patched.version, 2);
      assert.equal((await h.request("PATCH", `/api/platform/plans/${basic.id}`, { expected_version: 1, name: "x" }, P)).data.error, "VERSION_CONFLICT");
    });

    await t.test("an unmanaged tenant is unrestricted; trial needs configuration; start, state and history", async () => {
      assert.equal((await ok("GET", "/api/entitlements", undefined, B, 200)).state, "UNMANAGED");
      assert.equal((await h.request("GET", "/api/documents", undefined, B)).status, 200);
      assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "start", plan_code: "basic", mode: "trial" }, P)).data.error, "TRIAL_NOT_CONFIGURED");
      const started = await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "start", plan_code: "basic", mode: "grant", reason: "synthetic authorized grant" });
      assert.deepEqual([started.status, started.plan_code], ["ACTIVE", "basic"]);
      assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "start", plan_code: "basic", mode: "grant", reason: "synthetic authorized grant" }, P)).data.error, "SUBSCRIPTION_EXISTS");
      const view = await ok("GET", "/api/subscription", undefined, A, 200);
      assert.deepEqual([view.state, view.plan.code, view.usage.technicians, view.usage.branches], ["ACTIVE", "basic", 1, 1]);
      assert.equal((await h.request("GET", "/api/subscription", undefined, B)).data.managed, false);
      assert.equal((await h.request("GET", "/api/subscription", undefined, tech)).status, 403);
      assert.ok(view.events.some((e) => e.action === "subscription_started"));
    });

    await t.test("entitlements are enforced on the backend for every role, path variant and method", async () => {
      for (const [m, p, s] of [["GET", "/api/documents", A], ["GET", "/api/finance/receivables", dispatcher], ["GET", "/api/documents", cust], ["GET", "/api/finance-settings", A], ["POST", "/api/quotations", A], ["GET", "/api/job-costs?job_id=" + randomUUID(), A], ["POST", "/api/payments", A]]) {
        const r = await h.request(m, p, m === "POST" ? {} : undefined, s, { "Idempotency-Key": randomUUID() });
        assert.deepEqual([r.status, r.data.error], [402, "PLAN_FEATURE_REQUIRED"], `${m} ${p}`);
      }
      for (const variant of ["/API/documents", "/api/documents/", "/api/Documents", "//api/documents"])
        assert.notEqual((await h.request("GET", variant, undefined, A)).status, 200, variant + " must not reach the handler");
      assert.equal((await h.request("GET", "/api/warranties", undefined, A)).status, 200, "an included feature works");
      assert.equal((await h.request("GET", "/api/documents", undefined, B)).status, 200, "other tenants are unaffected");
      assert.equal((await ok("GET", "/api/entitlements", undefined, cust, 200)).features.finance, false, "customers can read the entitlement snapshot");
    });

    await t.test("usage limits: technicians, branches and monthly jobs", async () => {
      const t2 = await h.invite(A, "technician", "st2");
      const body = { user_id: t2.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [1], max_jobs: 2, max_units: 4, service_ids: [svc.id] };
      assert.deepEqual([(await req("POST", "/api/technicians", body, A)).status, (await req("POST", "/api/technicians", body, A)).data.error], [402, "PLAN_LIMIT_REACHED"]);
      assert.equal((await req("POST", "/api/branches", { name: "สาขา 2", address: "x" }, A)).data.error, "PLAN_LIMIT_REACHED");
      assert.equal((await book()).status, 201);
      assert.equal((await book()).status, 201);
      assert.equal((await book()).data.error, "PLAN_LIMIT_REACHED", "max_jobs_per_month = 2");
      assert.equal((await ok("GET", "/api/subscription", undefined, A, 200)).usage.jobs_this_month, 2);
    });

    await t.test("lifecycle states: grace is configured, never invented; expired is read-only; blocked mode; suspend, resume, cancel", async () => {
      const past = (hours) => admin.query("UPDATE subscriptions SET period_start=now()-interval '40 days',period_end=now()-($2::int||' hours')::interval WHERE tenant_id=$1", [A.tenant_id, hours]);
      await past(1);
      let e = await ok("GET", "/api/entitlements", undefined, A, 200);
      assert.deepEqual([e.state, e.writes], ["EXPIRED", false], "no grace configured anywhere: expired immediately");
      assert.equal((await req("POST", "/api/booking-controls", {}, A)).status >= 400, true);
      assert.deepEqual([(await req("POST", "/api/branches", { name: "x", address: "y" }, A)).data.error], ["SUBSCRIPTION_INACTIVE"]);
      assert.equal((await h.request("GET", "/api/jobs", undefined, A)).status, 200, "reads and export rights are kept");
      assert.equal((await h.request("GET", "/api/subscription", undefined, A)).status, 200, "the tenant can still see and settle its subscription");
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "set_grace", grace_days: 3, reason: "ผ่อนผันตามนโยบายทดสอบ" });
      assert.equal((await ok("GET", "/api/entitlements", undefined, A, 200)).state, "PAST_DUE", "inside the configured grace period");
      assert.equal((await book()).status === 201 || (await book()).status === 402, true);
      await past(24 * 4);
      assert.equal((await ok("GET", "/api/entitlements", undefined, A, 200)).state, "EXPIRED", "grace elapsed");
      await pok("PATCH", "/api/platform/settings", { expired_mode: "BLOCKED" }, P, 200);
      assert.equal((await h.request("GET", "/api/jobs", undefined, A)).data.error, "SUBSCRIPTION_INACTIVE");
      assert.equal((await h.request("GET", "/api/subscription", undefined, A)).status, 200, "billing stays reachable even when blocked");
      assert.equal((await h.request("GET", "/api/export", undefined, A)).status, 200, "a blocked tenant can still export its own data");
      await pok("PATCH", "/api/platform/settings", { expired_mode: "READ_ONLY" }, P, 200);
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "renew", reason: "ต่ออายุทดสอบ" });
      assert.equal((await ok("GET", "/api/entitlements", undefined, A, 200)).state, "ACTIVE");
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "suspend", reason: "ทดสอบการระงับ" });
      assert.equal((await ok("GET", "/api/entitlements", undefined, A, 200)).state, "SUSPENDED");
      assert.equal((await req("POST", "/api/branches", { name: "x", address: "y" }, A)).data.error, "SUBSCRIPTION_INACTIVE");
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "resume", reason: "ทดสอบ" });
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "cancel", reason: "ลูกค้าขอยกเลิก" });
      assert.equal((await sql("SELECT cancel_at_period_end FROM subscriptions WHERE tenant_id=$1", [A.tenant_id]))[0].cancel_at_period_end, true);
      assert.equal((await ok("GET", "/api/entitlements", undefined, A, 200)).state, "ACTIVE", "cancel at period end keeps access until then");
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "renew", reason: "ยกเลิกการยกเลิก" });
      assert.equal((await sql("SELECT cancel_at_period_end FROM subscriptions WHERE tenant_id=$1", [A.tenant_id]))[0].cancel_at_period_end, false);
    });

    await t.test("manual billing: no invented price, one paid confirmation, renewal exactly once, immutable history", async () => {
      assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/billing-invoices`, {}, P)).data.error, "AMOUNT_REQUIRED", "the plan has no price and none was given");
      const inv = await pok("POST", `/api/platform/tenants/${A.tenant_id}/billing-invoices`, { amount_satang: 90000, note: "ใบแจ้งหนี้ทดสอบ" });
      assert.match(inv.number, /^FFB\d{4}-\d{6}$/);
      assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/billing-invoices`, { amount_satang: 1 }, P)).status >= 400, true, "one live invoice per period");
      const before = (await sql("SELECT period_end FROM subscriptions WHERE tenant_id=$1", [A.tenant_id]))[0].period_end;
      const results = await Promise.all([1, 2, 3].map((n) => h.request("POST", `/api/platform/billing-invoices/${inv.id}/confirm-payment`, { reference: "BANK-" + n, funds_verified: true }, P)));
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409], "concurrent confirmations: exactly one wins");
      const after = (await sql("SELECT period_end FROM subscriptions WHERE tenant_id=$1", [A.tenant_id]))[0].period_end;
      assert.ok(after >= new Date(inv.period_end) && after >= before, "the subscription period follows the paid invoice");
      assert.equal((await sql("SELECT count(*)::int n FROM subscription_events WHERE tenant_id=$1 AND action='payment_confirmed'", [A.tenant_id]))[0].n, 1);
      await assert.rejects(admin.query("UPDATE billing_invoices SET amount_satang=1 WHERE id=$1", [inv.id]), /BILLING_INVOICE_FINAL/);
      const seen = await ok("GET", "/api/subscription", undefined, A, 200);
      assert.deepEqual(seen.invoices.map((i) => [i.number, i.status]), [[inv.number, "PAID"]]);
      assert.equal((await h.request("GET", "/api/subscription", undefined, dispatcher)).data.invoices.length, 0, "dispatchers do not see billing");
      assert.deepEqual((await ok("GET", "/api/subscription", undefined, B, 200)).invoices, [], "other tenants do not see it");
      const second = await pok("POST", `/api/platform/tenants/${A.tenant_id}/billing-invoices`, { amount_satang: 100 });
      assert.equal((await pok("POST", `/api/platform/billing-invoices/${second.id}/void`, { reason: "ออกผิด" }, P, 201)).status, "VOID");
      assert.equal((await h.request("POST", `/api/platform/billing-invoices/${second.id}/confirm-payment`, { reference: "x" }, P)).data.error, "BILLING_INVOICE_FINAL");
      const third = await pok("POST", `/api/platform/tenants/${A.tenant_id}/billing-invoices`, { amount_satang: 100 });
      const used = (await sql("SELECT payment_reference FROM billing_invoices WHERE id=$1", [inv.id]))[0].payment_reference;
      assert.equal((await h.request("POST", `/api/platform/billing-invoices/${third.id}/confirm-payment`, { reference: ` ${used.toLowerCase()} `, funds_verified: true }, P)).data.error, "PAYMENT_REFERENCE_USED", "one receipt confirms one invoice");
      assert.equal((await sql("SELECT status FROM billing_invoices WHERE id=$1", [third.id]))[0].status, "OPEN");
      await pok("POST", `/api/platform/billing-invoices/${third.id}/void`, { reason: "ทดสอบเลขซ้ำ" }, P, 201);
      for (const sql2 of ["UPDATE subscription_events SET action='x'", "DELETE FROM subscription_events", "DELETE FROM billing_invoices"])
        await assert.rejects(h.tenantTx(A, (c) => c.query(sql2)), { code: "42501" }, sql2);
    });

    await t.test("plan changes: self-service only to flagged plans that fit current usage; requests are recorded; platform changes are audited", async () => {
      assert.equal((await req("POST", "/api/subscription/change", { plan_code: "basic" }, A)).status, 404, "basic is not self-service");
      assert.equal((await req("POST", "/api/subscription/change", { plan_code: "full" }, dispatcher)).status, 403);
      const asked = await ok("POST", "/api/subscription/change", { plan_code: "full" }, A);
      assert.deepEqual([asked.status, asked.activation], ["PENDING", "PLATFORM_ACTIVATION_REQUIRED"], "M04: selecting a plan only records a request");
      assert.equal((await h.request("GET", "/api/documents", undefined, A)).data.error, "PLAN_FEATURE_REQUIRED", "requesting a plan grants nothing until the platform activates it");
      assert.equal((await req("POST", "/api/subscription/requests", { plan_code: "tiny-none" }, A)).status, 404);
      await ok("POST", `/api/subscription/requests/${asked.id}/cancel`, {}, A);
      assert.equal((await req("POST", "/api/subscription/requests", { plan_code: "basic", note: "ขอย้อนกลับ" }, A)).data.error, "ALREADY_ON_PLAN");
      await pok("POST", "/api/platform/plans", { code: "tiny", name: "Tiny", features: {}, limits: { max_technicians: 0 } });
      const tooSmall = await h.request("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "change_plan", plan_code: "tiny", reason: "ลดแพ็กเกจ" }, P);
      assert.deepEqual([tooSmall.status, tooSmall.data.error], [409, "USAGE_EXCEEDS_PLAN"], "a plan below current usage is refused");
      const back = await pok("POST", `/api/platform/tenants/${A.tenant_id}/subscription`, { action: "change_plan", plan_code: "basic", reason: "ย้อนกลับแพ็กเกจ" });
      assert.equal(back.plan_code, "basic", "1 technician, 1 branch, 2 jobs fit the basic limits");
      assert.equal((await h.request("GET", "/api/documents", undefined, A)).data.error, "PLAN_FEATURE_REQUIRED", "the feature set follows the plan immediately");
      const events = (await ok("GET", "/api/subscription", undefined, A, 200)).events.map((e) => e.action);
      for (const x of ["plan_change_requested", "plan_changed"]) assert.ok(events.includes(x), x);
    });

    await t.test("platform directory shows volumes, never customer data; lifecycle changes are authorized and final states hold", async () => {
      const dir = await pok("GET", "/api/platform/tenants", undefined, P, 200);
      const a = dir.find((x) => x.id === A.tenant_id);
      assert.deepEqual([a.plan_code, a.stats.technicians, a.stats.branches, typeof a.stats.jobs_30d], ["basic", 1, 1, "number"]);
      assert.ok(!JSON.stringify(dir).match(/ลูกค้า|Synthetic address|@example\.test/), "no customer or member data in the directory");
      assert.equal((await h.request("POST", `/api/platform/tenants/${B.tenant_id}/status`, { status: "restricted", reason: "ทดสอบ" }, S)).status, 403, "support cannot change lifecycle");
      assert.equal((await h.request("POST", `/api/platform/tenants/${B.tenant_id}/status`, { status: "restricted", reason: "" }, P)).data.error, "INVALID_LIFECYCLE_CHANGE");
      assert.equal((await pok("POST", `/api/platform/tenants/${B.tenant_id}/status`, { status: "restricted", reason: "ตรวจสอบบัญชีทดสอบ" })).from, "trial");
      assert.equal((await req("POST", "/api/branches", { name: "x", address: "y" }, B)).data.error, "TENANT_READ_ONLY");
      await pok("POST", `/api/platform/tenants/${B.tenant_id}/status`, { status: "closed", reason: "ปิดบัญชีทดสอบ" });
      assert.equal((await h.request("POST", `/api/platform/tenants/${B.tenant_id}/status`, { status: "active", reason: "เปิดใหม่" }, P)).data.error, "TENANT_CLOSED_FINAL");
      await admin.query("UPDATE tenants SET status='trial' WHERE id=$1", [B.tenant_id]);
    });

    await t.test("platform context cannot read or write tenant data, even by direct SQL; audit is append-only", async () => {
      const hash = crypto.createHash("sha256").update(P.cookie.split("=")[1]).digest("hex");
      const asPlatform = (work) => h.db.tx(null, async (c) => { await signedContext(c, { user_id: root.user_id, session_hash: hash }, { kind: "platform", scope: "request" }); return work(c); });
      const counts = (await asPlatform((c) => c.query("SELECT (SELECT count(*) FROM customers)::int cu,(SELECT count(*) FROM jobs)::int jo,(SELECT count(*) FROM sites)::int si,(SELECT count(*) FROM documents)::int d,(SELECT count(*) FROM audit_log)::int au,(SELECT count(*) FROM memberships)::int me,(SELECT count(*) FROM tenants)::int te"))).rows[0];
      assert.deepEqual([counts.cu, counts.jo, counts.si, counts.d, counts.au, counts.me], [0, 0, 0, 0, 0, 0], "tenant tables are invisible to the platform");
      assert.ok(counts.te >= 4, "only the tenant directory is readable");
      await assert.rejects(asPlatform((c) => c.query("INSERT INTO branches(tenant_id,name,address) VALUES($1,'x','y')", [A.tenant_id])), { code: "42501" });
      const stolen = (await asPlatform((c) => c.query("UPDATE platform_settings SET value='[\"MARKETPLACE\"]' WHERE key='authorized_channels'"))).rowCount;
      assert.equal(stolen, 0, "the authorized channel list cannot be widened through the API role");
      for (const q of ["UPDATE platform_audit SET action='x'", "DELETE FROM platform_audit", "UPDATE platform_admins SET role='admin'", "INSERT INTO platform_admins(user_id,role) VALUES(gen_random_uuid(),'admin')"])
        await assert.rejects(asPlatform((c) => c.query(q)), { code: "42501" }, q);
      await assert.rejects(h.tenantTx(A, (c) => c.query("SELECT * FROM platform_audit")).then((r) => (r.rowCount ? Promise.resolve() : Promise.reject(Object.assign(new Error("empty"), { code: "empty" })))), { code: "empty" }, "tenants cannot read the platform audit");
      const actions = (await pok("GET", "/api/platform/audit", undefined, P, 200)).map((x) => x.action);
      for (const expected of ["plan.created", "subscription.start", "tenant.status_changed", "billing_invoice.paid"]) assert.ok(actions.includes(expected), expected);
    });

    await t.test("platform controls: tax approval, channel authorization boundary, support access by grant, health", async () => {
      assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/tax-approval`, { approved: true, reference: "" }, P)).data.error, "APPROVAL_REFERENCE_REQUIRED");
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/tax-approval`, { approved: true, reference: "ACC-LEGAL-REVIEW-001" });
      assert.equal((await sql("SELECT tax_documents_approved FROM finance_settings WHERE tenant_id=$1", [A.tenant_id]))[0].tax_documents_approved, true);
      for (const channel of ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"])
        assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/channels`, { channel, active: true, reason: "ทดสอบ" }, P)).data.error, "CHANNEL_NOT_AUTHORIZED", channel);
      assert.equal((await h.request("POST", `/api/platform/tenants/${A.tenant_id}/channels`, { channel: "OWN", active: true, reason: "ทดสอบ" }, P)).data.error, "INVALID_CHANNEL_CHANGE");
      await pok("POST", `/api/platform/tenants/${A.tenant_id}/channels`, { channel: "JOB_EXCHANGE", active: false, reason: "ปิดไว้ตามนโยบาย" });
      await pok("PATCH", "/api/platform/settings", { authorized_channels: ["MARKETPLACE"] }, P, 200);
      assert.deepEqual((await sql("SELECT value FROM platform_settings WHERE key='authorized_channels'"))[0].value, [], "the settings API ignores authorized_channels");
      const grantFor = (who) => ok("POST", "/api/support-grants", { platform_user: who.user_id, hours: 24 }, A);
      assert.equal((await h.request("GET", `/api/platform/tenants/${A.tenant_id}/audit`, undefined, S)).data.error, "SUPPORT_GRANT_REQUIRED");
      assert.equal((await req("POST", "/api/support-grants", { platform_user: support.user_id, hours: 24 }, dispatcher)).status, 403, "only the tenant owner can grant access");
      const grant = await grantFor(support);
      const rows = await pok("GET", `/api/platform/tenants/${A.tenant_id}/audit`, undefined, S, 200);
      assert.ok(rows.length > 0);
      assert.deepEqual(Object.keys(rows[0]).sort(), ["action", "actor_kind", "at", "entity_id"], "metadata only, no detail payload");
      assert.equal((await h.request("GET", `/api/platform/tenants/${B.tenant_id}/audit`, undefined, S)).data.error, "SUPPORT_GRANT_REQUIRED", "a grant is per tenant");
      await ok("POST", `/api/support-grants/${grant.id}/revoke`, {}, A);
      assert.equal((await h.request("GET", `/api/platform/tenants/${A.tenant_id}/audit`, undefined, S)).data.error, "SUPPORT_GRANT_REQUIRED", "revocation is immediate");
      assert.ok((await pok("GET", "/api/platform/audit", undefined, P, 200)).some((x) => x.action === "tenant_audit.read"), "support reads are audited");
      const health = await pok("GET", "/api/platform/health", undefined, S, 200);
      assert.deepEqual([health.database, typeof health.tenants_by_status.trial, typeof health.open_billing_invoices], ["ok", "number", "number"]);
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
