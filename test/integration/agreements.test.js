"use strict";
// M04 Phase B: corporate customers, agreements, contract pricing, recurring visits, SLA evidence, consolidated statements, profitability.
// Workflow 1: corporate contract -> recurring booking -> SLA -> invoice. Expected values are worked by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("agreements: approval, frozen terms, contract pricing, schedules, SLA breaches, statements, profitability, isolation", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, key = randomUUID()) => h.request(m, p, b, s, { "Idempotency-Key": key });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("agr"), other = await h.register("agr2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "at");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const accountant = await h.invite(owner, "accountant", "aa"), dispatcher = await h.invite(owner, "dispatcher", "ad");
    const individual = await h.invite(owner, "customer", "ai");
    const personal = await ok("POST", "/api/customers", { user_id: individual.user_id, name: "ลูกค้าบุคคล" }, owner);
    const corp = await ok("POST", "/api/corporate-customers", { name: "บริษัท ทดสอบ จำกัด", tax_id: "0105536000003", billing_address: "Synthetic address" }, owner);
    const siteA = await ok("POST", "/api/sites", { name: "สาขา A", address: "Synthetic A", customer_id: corp.id }, owner);
    const siteB = await ok("POST", "/api/sites", { name: "สาขา B", address: "Synthetic B", customer_id: corp.id }, owner);
    const siteX = await ok("POST", "/api/sites", { name: "นอกสัญญา", address: "Synthetic X", customer_id: corp.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 3;
    const book = async (agreement, extra = {}, who = owner) => {
      const date = extra.date || day(offset++);
      return req("POST", "/api/jobs", { date, minute: extra.minute ?? 600, site_id: extra.site_id || siteA.id, customer_id: extra.customer_id || corp.id, items, agreement_id: agreement?.id, technician_id: tech.user_id, ...extra.body }, who);
    };
    let template, sla, agreement, rep;

    await t.test("corporate customers and representatives: validated, corporate-only, role limited", async () => {
      assert.equal((await req("POST", "/api/corporate-customers", { name: "x", tax_id: "123" }, owner)).data.error, "INVALID_TAX_ID");
      assert.equal((await req("POST", "/api/corporate-customers", { name: "x" }, accountant)).status, 403);
      assert.equal((await req("POST", "/api/representatives", { customer_id: personal.id, name: "x", authority: "REQUEST" }, owner)).data.error, "NOT_CORPORATE");
      assert.equal((await req("POST", "/api/representatives", { customer_id: corp.id, name: "x", authority: "BOSS" }, owner)).data.error, "INVALID_AUTHORITY");
      rep = await ok("POST", "/api/representatives", { customer_id: corp.id, name: "ผู้ประสานงาน", email: "rep@example.test", authority: "REQUEST", approval_limit_satang: 45000 }, owner);
      assert.equal((await ok("GET", "/api/representatives?customer_id=" + corp.id, undefined, dispatcher, 200)).length, 1);
      assert.equal((await ok("GET", "/api/corporate-customers", undefined, dispatcher, 200)).length, 1);
    });

    await t.test("templates need approval; approved wording is frozen; an agreement cannot activate on an unapproved template", async () => {
      template = await ok("POST", "/api/agreement-templates", { name: "แม่แบบทดสอบ", body: "ข้อความทดสอบ (ไม่ใช่ข้อกำหนดทางกฎหมายจริง)" }, owner);
      sla = await ok("POST", "/api/sla-policies", { name: "SLA ทดสอบ", response_minutes: 30, completion_minutes: 120, escalation: [{ level: 1, after_minutes: 15, note: "แจ้งผู้จัดการ" }, { level: 2, after_minutes: 240 }] }, owner);
      assert.equal((await req("POST", "/api/sla-policies", { name: "x" }, owner)).data.error, "SLA_TARGET_REQUIRED");
      agreement = await ok("POST", "/api/agreements", { customer_id: corp.id, title: "สัญญาบำรุงรักษา", template_id: template.id, starts_on: day(-1), ends_on: day(365), sla_policy_id: sla.id, billing_mode: "CONSOLIDATED", payment_terms_days: 30 }, owner);
      assert.match(agreement.number, /^AG\d{4}-00001$/);
      assert.equal((await req("POST", "/api/agreements", { customer_id: personal.id, title: "x", starts_on: day(0), ends_on: day(5) }, owner)).data.error, "NOT_CORPORATE");
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/activate`, {}, owner)).data.error, "TEMPLATE_NOT_APPROVED");
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/activate`, {}, dispatcher)).status, 403);
      await ok("POST", `/api/agreement-templates/${template.id}/approve`, {}, owner);
      assert.equal((await req("PATCH", `/api/agreement-templates/${template.id}`, { name: "แก้", body: "แก้", expected_version: 2 }, owner)).data.error, "TEMPLATE_FROZEN");
      assert.equal((await req("POST", "/api/agreements/" + agreement.id + "/schedules", { site_id: siteA.id, service_id: svc.id, frequency_days: 3, next_due_on: day(1) }, owner)).status, 400);
      await ok("PUT", `/api/agreements/${agreement.id}/prices`, { prices: [{ service_id: svc.id, unit_price_satang: 40000 }] }, owner, 200);
      await ok("PUT", `/api/agreements/${agreement.id}/sites`, { site_ids: [siteA.id, siteB.id] }, owner, 200);
      assert.equal((await req("PUT", `/api/agreements/${agreement.id}/sites`, { site_ids: [randomUUID()] }, owner)).status, 404);
      const active = await ok("POST", `/api/agreements/${agreement.id}/activate`, {}, owner);
      assert.equal(active.status, "ACTIVE");
      const detail = await ok("GET", `/api/agreements/${agreement.id}`, undefined, accountant, 200);
      assert.equal(detail.template_snapshot, "ข้อความทดสอบ (ไม่ใช่ข้อกำหนดทางกฎหมายจริง)");
      assert.deepEqual([detail.sla_snapshot.response_minutes, detail.sla_snapshot.completion_minutes], [30, 120]);
      assert.equal(detail.approved_by, owner.user_id);
    });

    await t.test("terms are frozen once active, in the API and in the database", async () => {
      assert.equal((await req("PUT", `/api/agreements/${agreement.id}/prices`, { prices: [{ service_id: svc.id, unit_price_satang: 1 }] }, owner)).data.error, "AGREEMENT_TERMS_FROZEN");
      await assert.rejects(admin.query("UPDATE agreement_prices SET unit_price_satang=1 WHERE agreement_id=$1", [agreement.id]), (e) => e.message === "AGREEMENT_TERMS_FROZEN");
      await assert.rejects(admin.query("UPDATE service_agreements SET template_snapshot='x' WHERE id=$1", [agreement.id]), (e) => e.message === "AGREEMENT_TERMS_FROZEN");
      await assert.rejects(admin.query("UPDATE service_agreements SET billing_mode='PER_JOB' WHERE id=$1", [agreement.id]), (e) => e.message === "AGREEMENT_TERMS_FROZEN");
    });

    let contractJob;
    await t.test("contract booking: contract price through the same calendar, site/customer/representative authority enforced", async () => {
      assert.equal((await book(agreement, { site_id: siteX.id })).data.error, "SITE_NOT_IN_AGREEMENT");
      assert.equal((await book(agreement, { customer_id: personal.id, site_id: siteA.id })).status >= 400, true);
      assert.equal((await book(agreement, { body: { representative_id: randomUUID() } })).data.error, "REPRESENTATIVE_NOT_AUTHORIZED");
      const over = await ok("POST", "/api/representatives", { customer_id: corp.id, name: "ผู้ชมเท่านั้น", authority: "VIEW" }, owner);
      assert.equal((await book(agreement, { body: { representative_id: over.id } })).data.error, "REPRESENTATIVE_NOT_AUTHORIZED");
      // the representative may request up to 45,000 satang; the contract price (40,000) fits
      contractJob = (await book(agreement, { body: { representative_id: rep.id } }));
      assert.equal(contractJob.status, 201, JSON.stringify(contractJob.data));
      assert.equal(contractJob.data.price_satang, 40000, "contract price replaces the 50,000 list price");
      const row = (await admin.query("SELECT agreement_id,requested_by_rep,sla_response_due_at,sla_completion_due_at,start_at,source,snapshot FROM jobs WHERE id=$1", [contractJob.data.id])).rows[0];
      assert.equal(row.agreement_id, agreement.id);
      assert.equal(row.requested_by_rep, rep.id);
      assert.equal(row.source, "OWN");
      assert.equal(row.snapshot.lines[0].unit_price_satang, 40000);
      assert.equal(new Date(row.sla_response_due_at) - new Date(row.start_at), 30 * 60000, "scheduled visit: the SLA clock starts at the agreed start");
      assert.equal(new Date(row.sla_completion_due_at) - new Date(row.start_at), 120 * 60000);
      const plain = await ok("POST", "/api/jobs", { date: day(offset++), minute: 600, site_id: siteA.id, customer_id: corp.id, items, technician_id: tech.user_id }, owner);
      assert.equal(plain.price_satang, 50000, "bookings outside the agreement keep list prices");
      // a representative whose limit is below the price is refused; the whole booking rolls back (no job left behind)
      const poor = await ok("POST", "/api/representatives", { customer_id: corp.id, name: "จำกัดวงเงิน", authority: "REQUEST", approval_limit_satang: 100 }, owner);
      const before = (await admin.query("SELECT count(*)::int n FROM jobs")).rows[0].n;
      assert.equal((await book(agreement, { body: { representative_id: poor.id } })).data.error, "REPRESENTATIVE_LIMIT_EXCEEDED");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs")).rows[0].n, before);
      assert.equal((await book(agreement, { date: new Date(contractJob.data.start_at).toISOString().slice(0, 10), minute: 600 })).status >= 400, true, "same technician and time: one calendar, no double booking");
    });

    await t.test("customers cannot use agreements; other tenants cannot see them", async () => {
      assert.equal((await req("POST", "/api/jobs", { date: day(20), minute: 600, site_id: siteA.id, items, agreement_id: agreement.id }, individual)).status >= 400, true);
      assert.equal((await req("GET", "/api/agreements", undefined, individual)).status, 403);
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM service_agreements)::int a,(SELECT count(*) FROM agreement_prices)::int p,(SELECT count(*) FROM sla_breaches)::int s"))).rows[0], { a: 0, p: 0, s: 0 });
      assert.equal((await req("GET", `/api/agreements/${agreement.id}`, undefined, other)).status, 404);
    });

    await t.test("recurring maintenance: due list, booking through the engine at contract prices, next visit planned", async () => {
      const sch = await ok("POST", `/api/agreements/${agreement.id}/schedules`, { site_id: siteB.id, service_id: svc.id, frequency_days: 90, next_due_on: day(10) }, owner);
      assert.equal((await ok("GET", "/api/agreement-schedules/due?days=30", undefined, dispatcher, 200)).length, 1);
      assert.equal((await ok("GET", "/api/agreement-schedules/due?days=1", undefined, dispatcher, 200)).length, 0);
      const booked = await ok("POST", `/api/agreement-schedules/${sch.id}/book`, {}, owner);
      assert.equal(booked.price_satang, 40000);
      assert.equal(booked.date, day(10));
      const after = (await admin.query("SELECT last_job_id,next_due_on::text FROM agreement_schedules WHERE id=$1", [sch.id])).rows[0];
      assert.equal(after.last_job_id, booked.job_id);
      assert.equal(after.next_due_on, day(100), "next visit follows the booked date by the frequency");
      assert.equal((await admin.query("SELECT agreement_schedule_id FROM jobs WHERE id=$1", [booked.job_id])).rows[0].agreement_schedule_id, sch.id);
    });

    await t.test("SLA: breaches carry audit evidence once, escalate by policy, are acknowledged and cannot be rewritten", async () => {
      // job A: technician accepts and travels in time -> response met; job B: nothing happens and the due times pass -> both targets breached
      const A = contractJob.data;
      // fixture: the lifecycle command route needs the job to be on its scheduled day (covered by workflow tests); the SLA scan reads the same audit trail
      await admin.query("INSERT INTO audit_log(tenant_id,actor_id,action,entity_id,detail) VALUES($1,$2,'job.travel',$3,'{}')", [owner.tenant_id, tech.user_id, A.id]);
      const B = (await book(agreement, { body: { representative_id: rep.id } })).data;
      await admin.query("UPDATE jobs SET sla_response_due_at=now()-interval '60 minutes',sla_completion_due_at=now()-interval '10 minutes' WHERE id=$1", [B.id]);
      const scan1 = await ok("POST", "/api/sla/scan", {}, dispatcher);
      assert.equal(scan1.breaches_created, 2);
      assert.ok(scan1.escalations_raised >= 1);
      const list = await ok("GET", "/api/sla/breaches", undefined, dispatcher, 200);
      assert.deepEqual(list.map((b) => b.job_id), [B.id, B.id]);
      const resp = list.find((b) => b.kind === "RESPONSE");
      assert.equal(resp.evidence.source, "audit_log");
      assert.equal(resp.actual_at, null);
      assert.equal(resp.escalations[0].level, 1, "level 1 (after 15 min) is raised automatically");
      assert.equal(resp.escalations[0].automatic, true);
      const scan2 = await ok("POST", "/api/sla/scan", {}, dispatcher);
      assert.deepEqual([scan2.breaches_created, scan2.escalations_raised], [0, 0], "evaluation is idempotent");
      assert.equal((await ok("GET", "/api/sla/breaches", undefined, dispatcher, 200)).some((b) => b.job_id === A.id), false, "the met response is not a breach");
      const manual = await ok("POST", `/api/sla/breaches/${resp.id}/escalate`, { level: 3, note: "ผู้บริหารรับทราบ" }, dispatcher);
      assert.equal(manual.level, 3);
      assert.equal((await req("POST", `/api/sla/breaches/${resp.id}/escalate`, { level: 3 }, dispatcher)).status, 409, "a level is raised once");
      const ack = await ok("POST", `/api/sla/breaches/${resp.id}/acknowledge`, { note: "ติดต่อลูกค้าแล้ว", resolve: true }, dispatcher);
      assert.equal(ack.status, "RESOLVED");
      await assert.rejects(admin.query("UPDATE sla_breaches SET evidence='{}' WHERE id=$1", [resp.id]), (e) => e.message === "SLA_EVIDENCE_IMMUTABLE");
      await assert.rejects(admin.query("DELETE FROM sla_breaches WHERE id=$1", [resp.id]), (e) => e.message === "SLA_EVIDENCE_IMMUTABLE");
      await assert.rejects(admin.query("UPDATE sla_escalations SET note='x'"), (e) => e.message === "HISTORY_IMMUTABLE");
      assert.equal((await req("POST", "/api/sla/scan", {}, accountant)).status, 403);
      t.jobA = A;
      t.jobB = B;
    });

    await t.test("consolidated statements list invoices once, with live balances; profitability and reports use the shared definitions", async () => {
      const A = t.jobA;
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [A.id]); // fixture: lifecycle transitions are covered by workflow tests
      const inv = await ok("POST", "/api/invoices", { job_id: A.id }, accountant);
      assert.equal(inv.total_satang, 40000, "the invoice follows the contract price");
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/statements`, { period_start: day(-30), period_end: day(-20) }, accountant)).data.error, "NOTHING_TO_STATE", "no invoices in that period");
      const stmt = await ok("POST", `/api/agreements/${agreement.id}/statements`, { period_start: day(-30), period_end: day(30) }, accountant);
      assert.equal(stmt.total_satang, 40000);
      assert.equal(stmt.documents, 1);
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/statements`, { period_start: day(-30), period_end: day(30) }, accountant)).data.error, "NOTHING_TO_STATE", "a document is stated once");
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/statements`, { period_start: day(-30), period_end: day(30) }, dispatcher)).status, 403);
      let listed = await ok("GET", `/api/agreements/${agreement.id}/statements`, undefined, accountant, 200);
      assert.deepEqual([listed[0].total_satang, listed[0].outstanding_satang, listed[0].documents], [40000, 40000, 1]);
      await ok("POST", "/api/payments", { invoice_id: inv.id, amount_satang: 15000, method: "CASH" }, accountant);
      listed = await ok("GET", `/api/agreements/${agreement.id}/statements`, undefined, accountant, 200);
      assert.equal(listed[0].outstanding_satang, 25000, "40,000 invoiced - 15,000 paid");
      await assert.rejects(admin.query("UPDATE billing_statements SET total_satang=1"), (e) => e.message === "HISTORY_IMMUTABLE");
      await ok("POST", "/api/job-costs", { job_id: A.id, category: "MATERIAL", description: "วัสดุ", amount_satang: 5000, incurred_on: day(0) }, accountant);
      const p = await ok("GET", `/api/agreements/${agreement.id}/profitability`, undefined, accountant, 200);
      assert.deepEqual([p.billed_jobs, p.revenue_net_satang, p.direct_costs_satang, p.gross_profit_satang, p.receivable_satang], [1, 40000, 5000, 35000, 25000], "revenue 40,000 (non-VAT) - material 5,000; receivable 25,000");
      assert.equal(p.margin_bp, 8750);
      assert.equal((await req("GET", `/api/agreements/${agreement.id}/profitability`, undefined, dispatcher)).status, 403);
      const rep1 = (await ok("GET", "/api/corporate-reports", undefined, accountant, 200))[0];
      assert.deepEqual([rep1.active_agreements, rep1.billed_satang, rep1.outstanding_satang, rep1.sla_breached_jobs], [1, 40000, 25000, 1]);
      assert.equal(rep1.sla_compliance_bp < 10000, true);
      const forDispatcher = (await ok("GET", "/api/corporate-reports", undefined, dispatcher, 200))[0];
      assert.equal("billed_satang" in forDispatcher, false, "money is for finance roles only");
    });

    await t.test("lifecycle: suspended and terminated agreements refuse bookings; terms stay readable", async () => {
      await ok("POST", `/api/agreements/${agreement.id}/suspend`, {}, owner);
      assert.equal((await book(agreement)).data.error, "AGREEMENT_NOT_ACTIVE");
      await ok("POST", `/api/agreements/${agreement.id}/resume`, {}, owner);
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/terminate`, {}, owner)).status, 400, "a reason is required");
      await ok("POST", `/api/agreements/${agreement.id}/terminate`, { reason: "สิ้นสุดตามกำหนดทดสอบ" }, owner);
      assert.equal((await book(agreement)).data.error, "AGREEMENT_NOT_ACTIVE");
      assert.equal((await req("POST", `/api/agreements/${agreement.id}/resume`, {}, owner)).data.error, "AGREEMENT_STATE_INVALID");
      assert.equal((await ok("GET", `/api/agreements/${agreement.id}`, undefined, owner, 200)).history.length >= 3, true, "contract service history is kept");
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
