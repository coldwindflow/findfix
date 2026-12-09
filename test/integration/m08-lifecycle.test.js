"use strict";
// FINDFIX-M08 Workstream D: one continuous synthetic workflow through the real API and database:
// tenant registration -> business configuration -> booking -> dispatch -> technician execution -> completion -> documents -> cost and profit
// -> warranty -> repeat booking -> customer and equipment history. Role authorization, tenant isolation, concurrency, persistence, failure paths.
// Also Workstream B (CWF parity): a customer booked by staff WITHOUT an app account can be served end to end (staff-recorded arrival and acceptance).
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test("M08 end-to-end lifecycle on synthetic data", async (t) => {
  const h = await harness();
  const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const code = async (m, p, b, s) => { const r = await req(m, p, b, s); return `${r.status} ${r.data?.error || ""}`.trim(); };
  try {
    await owner.query("DELETE FROM auth_limits");
    // 1. Tenant registration (two tenants for isolation checks).
    const A = await h.register("m08life"), B = await h.register("m08other");
    // 2. Business configuration: booking controls, finance identity, branch, priced service with per-unit duration, warranty policy, recurrence, team.
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, A, 200);
    await ok("PUT", "/api/finance-settings", { legal_name: "บริษัท สังเคราะห์ จำกัด", address: "1 ถนนทดสอบ", tax_id: "1101700230708", vat_registered: false }, A, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์ผนัง", price_satang: 60000, first_min: 60, additional_min: 30 }, A);
    const branch = await ok("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, A);
    await ok("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "รับประกันงานล้าง 90 วัน", exclusions: "ความเสียหายจากการใช้งานผิดวิธี" }, A, 200);
    await ok("PUT", `/api/recurrence-rules/${svc.id}`, { interval_days: 180, reminder_offsets: [7] }, A, 200);
    const tech = await h.invite(A, "technician", "m08tech");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, A);
    const dispatcher = await h.invite(A, "dispatcher", "m08disp");
    const accountant = await h.invite(A, "accountant", "m08acct");
    const appUser = await h.invite(A, "customer", "m08app");

    // Customer booked by phone (no app account) and an app customer, each with a site and equipment.
    const walkIn = await ok("POST", "/api/customers", { name: "คุณโทรจอง", phone: "0812345678" }, dispatcher);
    const walkSite = await ok("POST", "/api/sites", { name: "บ้าน", address: "Synthetic 1", customer_id: walkIn.id }, dispatcher);
    const walkAsset = await ok("POST", "/api/assets", { site_id: walkSite.id, name: "แอร์ห้องนั่งเล่น", serial: "SYN-W1" }, dispatcher);
    const app = await ok("POST", "/api/customers", { user_id: appUser.user_id, name: "คุณใช้แอป" }, A);
    const appSite = await ok("POST", "/api/sites", { name: "คอนโด", address: "Synthetic 2", customer_id: app.id }, A);
    await ok("POST", "/api/assets", { site_id: appSite.id, name: "แอร์ห้องนอน", serial: "SYN-A1" }, A);

    let job;
    await t.test("3-4. booking with per-unit duration and price; dispatch; one technician slot under concurrency", async () => {
      const date = day(3), items = [{ service_id: svc.id, quantity: 2, asset_id: walkAsset.id }];
      const quote = await ok("POST", "/api/availability", { date, items }, dispatcher);
      const body = { date, minute: 600, site_id: walkSite.id, customer_id: walkIn.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id };
      const race = await Promise.all([1, 2, 3, 4].map(() => req("POST", "/api/jobs", body, dispatcher)));
      const won = race.filter((r) => r.status === 201);
      assert.equal(won.length, 1, JSON.stringify(race.map((r) => [r.status, r.data.error])));
      assert.ok(race.filter((r) => r.status !== 201).every((r) => r.status === 409), "losers are refused with a conflict, never a 500");
      job = won[0].data;
      assert.deepEqual([job.state, job.technician_id, job.duration_min, job.price_satang, job.source], ["CONFIRMED", tech.user_id, 90, 120000, "OWN"], "60 min first unit + 30 min second unit; 2 x 600 baht");
      assert.equal((await owner.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [A.tenant_id])).rows[0].n, 1, "persisted once");
    });

    await t.test("5. technician execution; customer without an app account: staff-recorded arrival (reviewed evidence)", async () => {
      const step = (action, s, extra = {}) => req("POST", `/api/jobs/${job.id}/transition`, { action, ...extra }, s);
      assert.equal((await step("travel", dispatcher)).status, 403, "only the assigned technician moves the job");
      assert.equal((await step("accept_assignment", tech)).status, 201);
      h.setTime(job.start_at);
      try {
        assert.equal((await step("travel", tech)).status, 201);
        const blocked = await step("checkin", tech);
        assert.deepEqual([blocked.status, blocked.data.error], [409, "CUSTOMER_ARRIVAL_ACK_REQUIRED"], "before M08 this was a dead end for customers without an account");
        assert.equal((await step("record_arrival", tech, { note: "ช่างยืนยันเอง" })).status, 403, "the technician cannot confirm their own arrival");
        assert.equal((await step("record_arrival", accountant, { note: "x".repeat(10) })).status, 403);
        assert.equal((await step("record_arrival", dispatcher, {})).data.error, "EVIDENCE_NOTE_REQUIRED");
        assert.equal((await step("record_arrival", B, { note: "โทรยืนยันแล้ว" })).status, 404, "another tenant cannot see the job");
        const rec = await step("record_arrival", dispatcher, { note: "โทรยืนยันกับลูกค้า 10:02 ลูกค้ารับทราบราคา 1,200 บาท" });
        assert.equal(rec.status, 201, JSON.stringify(rec.data));
        assert.deepEqual([rec.data.arrival_ack_method, rec.data.arrival_acknowledged_by], ["STAFF_RECORDED", dispatcher.user_id]);
        assert.equal((await step("record_arrival", dispatcher, { note: "ซ้ำ" })).status, 409, "recorded once");
        assert.equal((await step("checkin", tech)).status, 201);
        assert.equal((await step("complete", tech)).data.error, "COMPLETION_EVIDENCE_REQUIRED");
        await ok("POST", `/api/jobs/${job.id}/evidence`, { note: "ล้างเสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
        assert.equal((await step("complete", tech)).status, 201);
      } finally {
        h.setTime(null);
      }
    });

    await t.test("6. completion: staff-recorded acceptance issues the warranty and follow-up through the normal acceptance path", async () => {
      const step = (action, s, extra = {}) => req("POST", `/api/jobs/${job.id}/transition`, { action, ...extra }, s);
      assert.equal((await step("record_acceptance", accountant, { note: "ลูกค้าตรวจรับแล้ว" })).status, 403);
      assert.equal((await step("approve", dispatcher)).data.error, "CUSTOMER_APPROVAL_REQUIRED");
      const acc = await step("record_acceptance", dispatcher, { note: "ลูกค้าตรวจงานกับช่างและเซ็นใบงานกระดาษ เลขที่ 0042" });
      assert.equal(acc.status, 201, JSON.stringify(acc.data));
      assert.deepEqual([acc.data.state, acc.data.acceptance_method, acc.data.accepted_by], ["ACCEPTED", "STAFF_RECORDED", dispatcher.user_id]);
      const detail = await ok("GET", `/api/jobs/${job.id}`, undefined, A, 200);
      assert.deepEqual([detail.customer_app_account, detail.acceptance_note.length > 0], [false, true]);
      const audit = (await owner.query("SELECT action,detail FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action IN ('arrival.acknowledged','job.approve') ORDER BY created_at", [A.tenant_id, job.id])).rows;
      assert.deepEqual(audit.map((a) => [a.action, a.detail.method]), [["arrival.acknowledged", "STAFF_RECORDED"], ["job.approve", "STAFF_RECORDED"]], "who and how is audited");
      const w = (await ok("GET", "/api/warranties", undefined, A, 200)).filter((x) => x.job_id === job.id);
      assert.equal(w.length, 1, "warranty issued from the policy snapshot");
      assert.equal((await owner.query("SELECT count(*)::int n FROM service_schedules WHERE tenant_id=$1 AND customer_id=$2", [A.tenant_id, walkIn.id])).rows[0].n, 1, "repeat-service schedule planned");
      await assert.rejects(owner.query("UPDATE jobs SET acceptance_note=NULL WHERE id=$1", [job.id]), /jobs_staff_recorded_note/, "a staff-recorded confirmation always keeps its evidence note");
    });

    let invoice;
    await t.test("7. documents: invoice from the accepted job, payment, receivable cleared; roles and isolation", async () => {
      assert.equal((await req("POST", "/api/invoices", { job_id: job.id }, tech)).status, 403);
      invoice = await ok("POST", "/api/invoices", { job_id: job.id }, accountant);
      assert.equal(invoice.total_satang, 120000);
      assert.equal((await req("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: 120001, method: "CASH" }, accountant)).data.error, "PAYMENT_EXCEEDS_BALANCE");
      await ok("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: 120000, method: "BANK_TRANSFER", reference: "SYN-M08" }, accountant);
      const rec = await ok("GET", "/api/finance/receivables", undefined, accountant, 200);
      assert.equal((rec.customers || []).find((c) => c.customer_id === walkIn.id)?.balance_satang || 0, 0);
      assert.equal((await req("GET", `/api/documents/${invoice.id}`, undefined, B)).status, 404);
      const pdf = await fetch(`${process.env.APP_ORIGIN}/api/documents/${invoice.id}/pdf`, { headers: { Cookie: accountant.cookie } });
      assert.deepEqual([pdf.status, pdf.headers.get("content-type")], [200, "application/pdf"]);
    });

    await t.test("8. cost and profit: direct cost, technician compensation, profit identity in integer satang", async () => {
      await ok("POST", "/api/job-costs", { job_id: job.id, category: "PART", description: "น้ำยาล้าง", amount_satang: 15000, incurred_on: day(0) }, accountant);
      const payee = (await ok("GET", "/api/compensation-records/payees", undefined, accountant, 200)).find((p) => p.id === tech.user_id);
      await ok("POST", "/api/compensation-records", { technician_id: payee.id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 30000, incurred_on: day(0), job_id: job.id }, accountant);
      const p = await ok("GET", `/api/finance/jobs/${job.id}/profit`, undefined, accountant, 200);
      assert.equal(p.revenue.net_revenue_satang, 120000);
      assert.equal(p.direct_costs.by_category.PART, 15000);
      assert.equal(p.workforce_cost_satang, 30000);
      assert.equal(p.marketplace_commission_satang, 0, "no marketplace fee on OWN jobs");
      assert.equal(p.gross_profit_satang, 120000 - 15000 - 30000 - p.provider_payable_satang);
      assert.equal((await req("GET", `/api/finance/jobs/${job.id}/profit`, undefined, dispatcher)).status, 403);
    });

    let repeat;
    await t.test("9-10. warranty request and repeat booking linked to the original job; customer and equipment history", async () => {
      const w = (await ok("GET", "/api/warranties", undefined, A, 200)).find((x) => x.job_id === job.id);
      const opened = await ok("POST", `/api/warranties/${w.id}/requests`, { description: "ลูกค้าโทรแจ้งน้ำหยด" }, dispatcher);
      assert.equal(opened.status, "OPEN");
      const date = day(5), items = [{ service_id: svc.id, quantity: 1, asset_id: walkAsset.id }];
      const quote = await ok("POST", "/api/availability", { date, items }, dispatcher);
      assert.equal((await req("POST", "/api/jobs", { date, minute: 600, site_id: walkSite.id, customer_id: walkIn.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id, rebook_of: job.id, source: "MARKETPLACE" }, dispatcher)).data.error, "REBOOK_MUST_BE_OWN");
      repeat = await ok("POST", "/api/jobs", { date, minute: 600, site_id: walkSite.id, customer_id: walkIn.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id, rebook_of: job.id }, dispatcher);
      assert.deepEqual([repeat.rebook_of, repeat.source, repeat.duration_min], [job.id, "OWN", 60]);
      await ok("PATCH", `/api/warranty-requests/${opened.id}`, { status: "INSPECTING" }, dispatcher, 200);
      assert.equal((await req("PATCH", `/api/warranty-requests/${opened.id}`, { status: "RESOLVED", resolution: "ข้ามขั้น", revisit_job_id: repeat.id }, dispatcher)).status, 409, "inspection must be decided before resolution");
      await ok("PATCH", `/api/warranty-requests/${opened.id}`, { status: "APPROVED", note: "อยู่ในเงื่อนไขรับประกัน" }, dispatcher, 200);
      await ok("PATCH", `/api/warranty-requests/${opened.id}`, { status: "RESOLVED", resolution: "นัดช่างกลับไปแก้ไข", revisit_job_id: repeat.id }, dispatcher, 200);
      const hist = await ok("GET", `/api/customers/${walkIn.id}/history`, undefined, accountant, 200);
      assert.deepEqual(hist.jobs.map((j) => j.id).sort(), [job.id, repeat.id].sort());
      assert.deepEqual(hist.documents.map((d) => d.kind).sort(), ["INVOICE", "RECEIPT"], "the payment issued a receipt");
      assert.equal(hist.warranties.length, 1);
      const eq = await ok("GET", `/api/assets/${walkAsset.id}/history`, undefined, dispatcher, 200);
      assert.deepEqual(eq.jobs.map((j) => j.id).sort(), [job.id, repeat.id].sort(), "equipment history follows the asset across visits");
      assert.equal(eq.warranties.length, 1);
      assert.equal((await req("GET", `/api/assets/${walkAsset.id}/history`, undefined, B)).status, 404);
      assert.equal((await req("GET", `/api/customers/${walkIn.id}/history`, undefined, B)).status, 404);
    });

    await t.test("customer WITH an app account confirms in the app; staff cannot record on their behalf; customer sees own history only", async () => {
      const date = day(7), items = [{ service_id: svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date, items }, appUser);
      const requested = await ok("POST", "/api/jobs", { date, minute: 780, site_id: appSite.id, items, quote_fingerprint: quote.quote_fingerprint }, appUser);
      assert.equal(requested.state, "REQUESTED", "FF-V5-03: the customer's booking waits for the shop");
      const own = await ok("POST", `/api/jobs/${requested.id}/request/accept`, {}, A);
      assert.equal(own.state, "CONFIRMED");
      const step = (action, s, extra = {}) => req("POST", `/api/jobs/${own.id}/transition`, { action, ...extra }, s);
      assert.equal((await step("accept_assignment", tech)).status, 201);
      h.setTime(own.start_at);
      try {
        await step("travel", tech);
        const refused = await step("record_arrival", dispatcher, { note: "โทรยืนยันแล้ว" });
        assert.deepEqual([refused.status, refused.data.error], [409, "CUSTOMER_APP_ACTION_REQUIRED"]);
        assert.equal((await step("acknowledge_arrival", appUser)).data.arrival_ack_method, "CUSTOMER");
        await step("checkin", tech);
        await ok("POST", `/api/jobs/${own.id}/evidence`, { note: "เสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
        await step("complete", tech);
        assert.equal((await step("record_acceptance", dispatcher, { note: "แทนลูกค้า" })).data.error, "CUSTOMER_APP_ACTION_REQUIRED");
        const done = await step("approve", appUser);
        assert.deepEqual([done.data.state, done.data.acceptance_method], ["ACCEPTED", "CUSTOMER"]);
      } finally {
        h.setTime(null);
      }
      const mine = await ok("GET", "/api/my/history", undefined, appUser, 200);
      assert.deepEqual(mine.jobs.map((j) => j.id), [own.id], "the customer sees only their own jobs");
      assert.equal((await req("GET", `/api/assets/${walkAsset.id}/history`, undefined, appUser)).status, 404, "another customer's equipment is invisible");
      assert.equal((await req("GET", `/api/jobs/${job.id}`, undefined, appUser)).status, 404);
    });
  } finally {
    await owner.end();
    await h.close();
  }
});
