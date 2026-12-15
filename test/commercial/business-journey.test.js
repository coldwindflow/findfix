"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { withTestDatabase } = require("../../scripts/test-database");
const { provision } = require("../../scripts/lib/commercial-catalogue");
const { PASSWORD } = require("../../scripts/lib/mp-fixture");

const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const day = n => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

test("Free shop: independent setup, guarded booking, field change, handover, invoice, receipt and warranty", () => withTestDatabase(async ({ ownerUrl }) => {
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  const h = await harness({ mode: "staging", publicBeta: true, syntheticOnly: true, betaSignup: "synthetic", betaMaxDbMb: 2048 });
  const send = (method, path, body, who, key = randomUUID()) => h.request(method, path, body, who, { "Idempotency-Key": key });
  const ok = async (method, path, body, who) => {
    const r = await send(method, path, body, who);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${path} ${r.status} ${r.data.error}`);
    return r.data;
  };
  const get = (path, who) => ok("GET", path, undefined, who);
  try {
    const operator = async (suffix, scopes) => {
      const person = await h.register(suffix);
      await db.query("INSERT INTO platform_admins(user_id, role) VALUES($1,'admin')", [person.user_id]);
      await db.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,unnest($2::text[])", [person.user_id, scopes]);
      const r = await h.request("POST", "/api/platform/login", { email: person.email, password: PASSWORD });
      assert.equal(r.status, 201);
      return { cookie: r.cookie, csrf: r.data.csrf_token };
    };
    const setting = (key, value) => db.query("INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [key, JSON.stringify(value)]);
    await setting("policy_governance_active", true);
    const approver = await operator("approver", ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]);
    await provision(ok, await operator("editor", ["MONETIZATION_EDIT"]), approver);
    await setting("free_onboarding_plan_code", "free");
    await setting("free_onboarding_restricted_uat", true);
    const owner = await h.register("shop");
    const plan = () => get("/api/subscription", owner);
    assert.equal((await plan()).plan.code, "free");
    const p = await get("/api/business-profile", owner);
    await ok("PUT", "/api/business-profile", { version: p.version, name: p.name, timezone: "Asia/Bangkok", legal_name: "", branch_code: "00000", tax_id: "",
      address_line: "Synthetic address", province_code: "10", district_code: "1033", subdistrict_code: "103301", phone: "0000000001", email: "", public: { phone: false, email: false, address: false } }, owner);
    await ok("PUT", "/api/service-areas", { mode: "merge", areas: [{ area_code: "1033", active: true, expected_version: null }] }, owner);
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, owner);
    const service = await ok("POST", "/api/services", { name: "Synthetic service", price_satang: 60000, first_min: 60, additional_min: 30 }, owner);
    // Same deterministic collision as the Marketplace test, this time on the tenant calendar.
    const id = "aaabbbcc-dddd-4eee-8fff-aaaaaaaaaaaa";
    await db.query("INSERT INTO services(tenant_id,id,name,price_satang,first_min,additional_min) VALUES($1,$2,'Synthetic guard service',60000,60,30)", [owner.tenant_id,id]);
    const tech = await h.invite(owner, "technician");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, visible: true, work_start: 480, work_end: 1080, work_days: [0,1,2,3,4,5,6], max_jobs: 6, max_units: 12, service_ids: [service.id,id] }, owner);
    const buyer = await h.invite(owner, "customer");
    const customer = await ok("POST", "/api/customers", { user_id: buyer.user_id, name: "Synthetic customer" }, owner);
    const site = await ok("POST", "/api/sites", { name: "Home", address: "Synthetic location", customer_id: customer.id, area_code: "1033" }, owner);
    await ok("PUT", "/api/warranty-policies/" + id, { period_days: 90, coverage: "Synthetic labour warranty" }, owner);
    const doc = await ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "Synthetic guard service", qty: 1, unit_satang: 60000 }] }, owner);
    await ok("POST", "/api/documents/" + doc.id + "/decision", { decision: "APPROVED" }, buyer);
    const date = day(5), items = [{ service_id: id, quantity: 1 }];
    const av = await ok("POST", "/api/availability", { date, items, site_id: site.id }, buyer);
    const fp = av.quote_fingerprint;
    assert.equal(fp, "898c64f3999f932fb87c9e15c69f8c4fbb8a264027271691af36210917bfa444");
    const body = { date, items, site_id: site.id, minute: 600, quote_fingerprint: fp };
    for (const invalid of [{ intake_note: fp }, { nested: { quote_fingerprint: fp } }, { agreement_id: randomUUID() },
      { quote_fingerprint: fp.toUpperCase() }, { quote_fingerprint: [fp] }, { items: [{ ...items[0], answers: { note: "qa@example.invalid" } }] }]) {
      const blocked = await send("POST", "/api/jobs", { ...body, ...invalid }, buyer);
      assert.deepEqual([blocked.status, blocked.data.error], [403, "REAL_DATA_NOT_APPROVED"]);
    }
    for (const who of [buyer, owner]) {
      const stale = await send("POST", "/api/jobs", { ...body, customer_id: customer.id, items: [{ service_id: id, quantity: 2 }] }, who);
      assert.deepEqual([stale.status, stale.data.error], [409, "QUOTE_CHANGED"]);
    }
    assert.equal((await get("/api/jobs", owner)).length, 0);
    const job = await ok("POST", "/api/jobs", body, buyer);
    const path = "/api/jobs/" + job.id;
    assert.deepEqual([job.state, job.source], ["REQUESTED", "OWN"]);
    await ok("POST", path + "/request/accept", {}, owner);
    const confirmed = await get(path, owner);
    const step = (action, who) => ok("POST", path + "/transition", { action }, who);
    await step("accept_assignment", tech);
    h.setTime(confirmed.start_at);
    await step("travel", tech);
    await step("acknowledge_arrival", buyer);
    await step("checkin", tech);
    const extra = await ok("POST", path + "/quotes", { reason: "Synthetic extra service", delta_satang: 15025, extra_min: 0 }, tech);
    const decision = path + "/quotes/" + extra.id + "/decision";
    assert.equal((await send("POST", decision, { accept: true }, tech)).status, 403);
    await ok("POST", decision, { accept: true }, buyer);
    await ok("POST", path + "/evidence", { note: "Synthetic completion", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
    await step("complete", tech);
    await step("approve", buyer);
    h.setTime(null);
    const done = await get(path, owner);
    assert.deepEqual([done.state, done.price_satang], ["ACCEPTED", 75025]);
    const invoice = await ok("POST", "/api/invoices", { job_id: job.id }, owner);
    assert.equal(invoice.total_satang, 75025);
    const key = randomUUID(), payment = { invoice_id: invoice.id, amount_satang: 75025, method: "CASH" };
    const paid = await send("POST", "/api/payments", payment, owner, key);
    assert.equal(paid.status, 201, paid.data.error);
    assert.equal((await send("POST", "/api/payments", payment, owner, key)).data.receipt.id, paid.data.receipt.id);
    const receipt = await get("/api/documents/" + paid.data.receipt.id, buyer);
    assert.deepEqual([receipt.kind, receipt.total_satang, receipt.related_document_id], ["RECEIPT", 75025, invoice.id]);
    const summary = await get("/api/finance/summary", owner);
    assert.deepEqual([summary.profit_locked, summary.totals.cash_received_net_satang, summary.totals.gross_profit_satang], [true, 75025, undefined]);
    const history = await get("/api/customers/" + customer.id + "/history", owner);
    assert.deepEqual([history.jobs.length, history.warranties.length], [1, 1]);
    assert.equal((await plan()).usage.jobs_this_month, 1);
    assert.equal((await db.query("SELECT marketplace_fee_satang FROM jobs WHERE id=$1", [job.id])).rows[0].marketplace_fee_satang, 0);
    assert.equal((await db.query("SELECT count(*)::int n FROM merchant_credit_ledger WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0);
    const followUps = async () => (await db.query("SELECT status,status_reason FROM notifications WHERE tenant_id=$1 AND event_type='quote.follow_up'", [owner.tenant_id])).rows;
    assert.deepEqual(await followUps(), [], "Free quotations must not schedule paid follow-ups");
    const change = code => ok("POST", "/api/platform/tenants/" + owner.tenant_id + "/subscription",
      { action: "change_plan", plan_code: code, reason: "Synthetic plan change for aftercare" }, approver);
    await change("business");
    await ok("POST", "/api/job-costs", { job_id: job.id, category: "MATERIAL", description: "Synthetic part", amount_satang: 12000, incurred_on: day(0) }, owner);
    const paidSummary = await get("/api/finance/summary", owner);
    assert.deepEqual([paidSummary.totals.cash_received_net_satang, paidSummary.totals.gross_profit_satang], [75025, 63025]);
    await ok("PUT", "/api/recurrence-rules/" + id, { interval_days: 30, reminder_offsets: [7] }, owner);
    const next = await ok("POST", "/api/jobs", { ...body, date: day(8) }, buyer);
    const nextPath = "/api/jobs/" + next.id;
    await ok("POST", nextPath + "/request/accept", {}, owner);
    const advance = (action, who) => ok("POST", nextPath + "/transition", { action }, who);
    await advance("accept_assignment", tech);
    h.setTime((await get(nextPath, owner)).start_at);
    await advance("travel", tech);
    await advance("acknowledge_arrival", buyer);
    await advance("checkin", tech);
    await ok("POST", nextPath + "/evidence", { note: "Synthetic follow-up", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
    await advance("complete", tech);
    await advance("approve", buyer);
    h.setTime(null);
    const customerHistory = () => get("/api/customers/" + customer.id + "/history", owner);
    const active = await customerHistory();
    assert.equal(active.schedules.length, 1);
    assert.equal(active.schedules[0].service_name, "Synthetic guard service");
    assert.equal(active.schedules[0].next_due_on, (await get("/api/service-schedules", owner))[0].next_due_on);
    const restricted = await h.invite(owner, "admin", "restricted");
    const warranty = "/api/warranties/" + history.warranties[0].id;
    const repeat = (method, path, body, key = randomUUID()) => () => send(method, path, body, restricted, key);
    const adjust = repeat("POST", warranty + "/adjust", { action: "extend", days: 1, reason: "Synthetic extension" });
    const request = repeat("POST", warranty + "/requests", { description: "Synthetic inspection" });
    assert.equal((await adjust()).status, 201);
    const opened = await request();
    assert.equal(opened.status, 201);
    const inspect = repeat("PATCH", "/api/warranty-requests/" + opened.data.id, { status: "INSPECTING" });
    assert.equal((await inspect()).status, 200);
    assert.equal((await request()).data.id, opened.data.id);
    const otherBranch = (await db.query("INSERT INTO branches(tenant_id,name,address) VALUES($1,'Other','Synthetic') RETURNING id", [owner.tenant_id])).rows[0].id;
    await db.query("INSERT INTO membership_branches(tenant_id,user_id,branch_id) VALUES($1,$2,$3)", [owner.tenant_id, restricted.user_id, otherBranch]);
    for (const replay of [adjust, request, inspect]) assert.equal((await replay()).status, 404);
    const hidden = await get("/api/customers/" + customer.id + "/history", restricted);
    assert.deepEqual([hidden.schedules, hidden.jobs, hidden.warranties], [[], [], []]);
    assert.deepEqual(await get("/api/warranties", restricted), []);
    assert.equal((await send("GET", "/api/warranties/" + history.warranties[0].id, undefined, restricted)).status, 404);
    assert.deepEqual(await get("/api/service-schedules", restricted), []);
    assert.deepEqual((await get("/api/retention/due?days=60", restricted)).due, []);
    assert.equal((await send("PATCH", "/api/service-schedules/" + active.schedules[0].id, { status: "PAUSED", expected_version: 1 }, restricted)).status, 404);
    await ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "Synthetic follow-up", qty: 1, unit_satang: 30000 }] }, owner);
    assert.ok((await followUps()).some(r => r.status === "queued"));
    await change("free");
    assert.equal((await plan()).plan.code, "free");
    assert.equal((await get("/api/finance/summary", owner)).profit_locked, true);
    assert.deepEqual((await customerHistory()).schedules, []);
    assert.deepEqual((await get("/api/my/history", buyer)).schedules, []);
    const due = "tenant_id=$1 AND event_type IN ('service.reminder','quote.follow_up')";
    assert.ok((await db.query("UPDATE notifications SET next_attempt_at=now() WHERE " + due + " AND status='queued'", [owner.tenant_id])).rowCount >= 2);
    await h.db.tx(null, async client => {
      await require("../../server/security-context").signedContext(client, { tenant_id: owner.tenant_id }, { kind: "system", scope: "notify" });
      const seen = await client.query("SELECT tenant_id FROM subscriptions");
      assert.deepEqual(seen.rows, [{ tenant_id: owner.tenant_id }]);
      assert.deepEqual((await client.query("SELECT code FROM plans")).rows, [{ code: "free" }]);
    });
    await require("../../server/notify").deliverDue(h.db);
    const outcomes = (await db.query("SELECT event_type,status,status_reason FROM notifications WHERE " + due, [owner.tenant_id])).rows;
    for (const type of ["service.reminder", "quote.follow_up"]) {
      const rows = outcomes.filter(r => r.event_type === type);
      assert.ok(rows.length && rows.every(r => r.status === "suppressed" && r.status_reason === "RETENTION_INACTIVE"), JSON.stringify(rows));
    }
    await change("business");
    assert.deepEqual((await customerHistory()).schedules, active.schedules, "historical data survives downgrade");
  } finally {
    await h.close();
    await db.end();
  }
}));
