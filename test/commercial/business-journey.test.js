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
    await provision(ok, await operator("editor", ["MONETIZATION_EDIT"]), await operator("approver", ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]));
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
  } finally {
    await h.close();
    await db.end();
  }
}));
