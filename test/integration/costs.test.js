"use strict";
// M02 Phase F: costs, compensation records, profitability and exports against hand-computed expected results.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { csvCell, marginBp } = require("../../server/costs");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const today = day(0);
test("cost and profit: separated receivables, payables, workforce cost and commission; reversals instead of edits", async (t) => {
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
    const owner = await h.register("cost");
    const other = await h.register("cost2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ติดตั้งแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const staffTech = await h.invite(owner, "technician", "ct1");
    await ok("POST", "/api/technicians", { user_id: staffTech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id], employment_type: "company" }, owner);
    const partner = await h.invite(owner, "technician", "ct2");
    await ok("POST", "/api/technicians", { user_id: partner.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id], employment_type: "partner" }, owner);
    const accountant = await h.invite(owner, "accountant", "ca");
    const dispatcher = await h.invite(owner, "dispatcher", "cd");
    const login = await h.invite(owner, "customer", "cc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้า", phone: "0800000000" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 3;
    const jobFor = async (technician) => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      const job = await ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: technician.user_id }, owner);
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]);
      return job;
    };
    const cost = (job, category, amount, s = accountant) => req("POST", "/api/job-costs", { job_id: job.id, category, description: `${category} สังเคราะห์`, amount_satang: amount, incurred_on: today }, s);
    const profit = (job, s = accountant) => ok("GET", `/api/finance/jobs/${job.id}/profit`, undefined, s, 200);

    const jobA = await jobFor(staffTech);
    const invoiceA = await ok("POST", "/api/invoices", { job_id: jobA.id }, accountant);
    let costs;
    await t.test("job profitability matches hand-computed expected values", async () => {
      assert.deepEqual((await profit(jobA)).direct_costs.total_satang, 0);
      assert.equal((await profit(jobA)).gross_profit_satang, 50000);
      const material = await cost(jobA, "MATERIAL", 8000), part = await cost(jobA, "PART", 12000);
      await cost(jobA, "TRAVEL", 1500);
      assert.equal(material.status, 201);
      costs = { material: material.data, part: part.data };
      const reversal = await req("POST", `/api/job-costs/${part.data.id}/reverse`, { amount_satang: 2000, reason: "คืนอะไหล่บางส่วน" }, accountant);
      assert.equal(reversal.status, 201, JSON.stringify(reversal.data));
      await ok("POST", "/api/compensation-records", { job_id: jobA.id, technician_id: staffTech.user_id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 10000, incurred_on: today, note: "ค่าแรงรายงาน" }, accountant);
      const p = await profit(jobA);
      // direct = 8000 + (12000 - 2000) + 1500 = 19500; workforce 10000; gross = 50000 - 19500 - 10000 = 20500; margin 20500/50000 = 41.00%
      assert.deepEqual(p.direct_costs.by_category, { MATERIAL: 8000, PART: 10000, TRAVEL: 1500, OTHER: 0 });
      assert.deepEqual([p.revenue.net_revenue_satang, p.direct_costs.total_satang, p.workforce_cost_satang, p.provider_payable_satang, p.marketplace_commission_satang, p.gross_profit_satang, p.margin_bp, p.billed, p.receivable_satang], [50000, 19500, 10000, 0, 0, 20500, 4100, true, 50000]);
      assert.equal(p.invoice_number, invoiceA.number);
    });

    await t.test("partner payables are separate from workforce cost; boundaries are enforced; no automatic wage logic", async () => {
      const partnerPay = (b, s = accountant) => req("POST", "/api/compensation-records", { job_id: jobA.id, incurred_on: today, basis: "AGREED_AMOUNT", ...b }, s);
      assert.equal((await partnerPay({ technician_id: staffTech.user_id, payee_kind: "PARTNER_PROVIDER", amount_satang: 100 })).data.error, "PAYEE_KIND_MISMATCH");
      assert.equal((await partnerPay({ technician_id: partner.user_id, payee_kind: "EMPLOYEE", amount_satang: 100 })).data.error, "PAYEE_KIND_MISMATCH");
      assert.equal((await partnerPay({ technician_id: partner.user_id, payee_kind: "PARTNER_PROVIDER", amount_satang: 3000 })).status, 201);
      const p = await profit(jobA);
      assert.deepEqual([p.workforce_cost_satang, p.provider_payable_satang, p.gross_profit_satang], [10000, 3000, 17500], "20500 - 3000");
      const before = (await admin.query("SELECT count(*)::int n FROM compensation_records")).rows[0].n;
      await ok("POST", `/api/jobs/${jobA.id}/transition`, { action: "cancel", reason: "ทดสอบ" }, owner).catch(() => {});
      assert.equal((await admin.query("SELECT count(*)::int n FROM compensation_records")).rows[0].n, before, "no wage record is ever created automatically");
    });

    await t.test("reversals are explicit, bounded and the only way to correct history", async () => {
      const rev = (id, amount, s = accountant) => req("POST", `/api/job-costs/${id}/reverse`, { amount_satang: amount, reason: "แก้ไข" }, s);
      assert.equal((await rev(costs.part.id, 10001)).data.error, "REVERSAL_EXCEEDS_ORIGINAL", "12000 - 2000 already reversed");
      assert.equal((await rev(costs.part.id, 10000)).status, 201);
      assert.equal((await rev(costs.part.id, 1)).data.error, "REVERSAL_EXCEEDS_ORIGINAL");
      const reversal = (await admin.query("SELECT id FROM job_costs WHERE kind='REVERSAL' LIMIT 1")).rows[0];
      assert.equal((await rev(reversal.id, 1)).data.error, "REVERSAL_TARGET_INVALID", "a reversal cannot be reversed");
      assert.equal((await ok("GET", `/api/finance/jobs/${jobA.id}/profit`, undefined, accountant, 200)).direct_costs.by_category.PART, 0);
      for (const sql of ["UPDATE job_costs SET amount_satang=1", "DELETE FROM job_costs", "UPDATE compensation_records SET amount_satang=1", "DELETE FROM compensation_records"])
        await assert.rejects(h.tenantTx(accountant, (c) => c.query(sql)), { code: "42501" }, sql);
      assert.equal((await req("POST", "/api/job-costs", { job_id: jobA.id, category: "PART", description: "x", amount_satang: 0, incurred_on: today }, accountant)).status, 400);
      assert.equal((await req("POST", "/api/job-costs", { job_id: jobA.id, category: "BRIBE", description: "x", amount_satang: 1, incurred_on: today }, accountant)).status, 400);
      assert.equal((await req("POST", "/api/job-costs", { job_id: jobA.id, category: "PART", description: "x", amount_satang: 1.5, incurred_on: today }, accountant)).status, 400);
    });

    await t.test("VAT-registered job: revenue is net of VAT; marketplace commission stays a separate line", async () => {
      await ok("PUT", "/api/finance-settings", { legal_name: "บริษัท ทดสอบ จำกัด", address: "1 ถนนทดสอบ", tax_id: "1101700230708", vat_registered: true }, owner, 200);
      await admin.query("UPDATE finance_settings SET tax_documents_approved=true WHERE tenant_id=$1", [owner.tenant_id]); // platform-side fixture
      const job = await jobFor(partner);
      await admin.query("UPDATE jobs SET price_satang=123400, snapshot=jsonb_set(snapshot,'{lines,0,unit_price_satang}','123400') WHERE id=$1", [job.id]);
      const invoice = await ok("POST", "/api/invoices", { job_id: job.id }, accountant);
      assert.equal(invoice.vat_satang, 8073);
      await cost(job, "MATERIAL", 30000);
      await ok("POST", "/api/compensation-records", { job_id: job.id, technician_id: staffTech.user_id, payee_kind: "EMPLOYEE", basis: "HOURLY", amount_satang: 20000, incurred_on: today }, accountant);
      // net 123400 - 8073 = 115327; gross = 115327 - 30000 - 20000 = 65327; margin 65327/115327 = 56.645% -> 5665 bp (115327*5664 = 653212128, remainder 57872 > half)
      const p = await profit(job);
      assert.deepEqual([p.revenue.net_revenue_satang, p.gross_profit_satang, p.margin_bp, p.marketplace_commission_satang], [115327, 65327, 5665, 0]);
      await ok("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: 100000, method: "CASH" }, accountant);
      assert.equal((await profit(job)).receivable_satang, 23400, "receivable stays separate from profit");
      assert.equal(marginBp(0, 0), null);
      assert.equal(marginBp(-500, 1000), -5000, "losses are reported, not hidden");
    });

    await t.test("period summary and CSV export agree with the per-job figures; export is formula-safe and audited", async () => {
      const s = await ok("GET", `/api/finance/summary?from=${day(-1)}&to=${day(1)}`, undefined, accountant, 200);
      assert.equal(s.jobs.length, 2);
      // A: net 50000, direct 0 (fully reversed), workforce 10000, payable 3000 => 37000 + ... see per-job; B: 65327
      const a = s.jobs.find((r) => r.job_id === jobA.id), b = s.jobs.find((r) => r.job_id !== jobA.id);
      assert.deepEqual([a.direct_costs.total_satang, a.gross_profit_satang], [1500 + 8000, 50000 - 9500 - 10000 - 3000], "direct after reversing PART fully = 8000 + 1500");
      assert.deepEqual(s.totals, { ...s.totals, net_revenue_satang: 165327, vat_satang: 8073, invoiced_total_satang: 173400, gross_profit_satang: a.gross_profit_satang + 65327, workforce_cost_satang: 30000, provider_payable_satang: 3000, direct_costs_satang: 9500 + 30000, receivable_satang: 50000 + 23400, cash_received_net_satang: 100000, marketplace_commission_satang: 0 });
      assert.equal(s.totals.margin_bp, Math.round((s.totals.gross_profit_satang * 10000) / 165327));
      await ok("POST", "/api/compensation-records", { technician_id: staffTech.user_id, payee_kind: "EMPLOYEE", basis: "SALARY_ALLOCATION", amount_satang: 7000, incurred_on: today }, accountant);
      assert.equal((await ok("GET", `/api/finance/summary?from=${day(-1)}&to=${day(1)}`, undefined, accountant, 200)).totals.unallocated_workforce_cost_satang, 7000, "overhead without a job is reported apart from job gross profit");
      const out = await ok("GET", `/api/finance/export?from=${day(-1)}&to=${day(1)}`, undefined, accountant, 200);
      const rows = out.csv.trim().split("\r\n");
      assert.equal(rows.length, 3);
      assert.match(rows[0], /^job_id,source,invoice,net_revenue_satang/);
      assert.ok(out.filename.endsWith(".csv"));
      assert.equal(csvCell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
      assert.equal(csvCell("+1"), "'+1");
      assert.equal(csvCell("a,b"), "\"a,b\"");
      assert.ok((await admin.query("SELECT 1 FROM audit_log WHERE action='finance.exported' AND tenant_id=$1", [owner.tenant_id])).rowCount >= 1);
      assert.equal((await h.request("GET", `/api/finance/summary?from=${day(5)}&to=${day(1)}`, undefined, accountant)).data.error, "INVALID_PERIOD");
    });

    await t.test("access: finance roles only; tenants are isolated; unbilled jobs show no invented revenue", async () => {
      for (const s of [dispatcher, staffTech, login]) {
        assert.equal((await h.request("GET", `/api/finance/jobs/${jobA.id}/profit`, undefined, s)).status, 403);
        assert.equal((await cost(jobA, "MATERIAL", 1, s)).status, 403);
      }
      assert.equal((await h.request("GET", `/api/finance/jobs/${jobA.id}/profit`, undefined, other)).status, 404);
      assert.equal((await cost(jobA, "MATERIAL", 1, other)).status, 404);
      const unbilled = await jobFor(staffTech);
      const p = await profit(unbilled);
      assert.deepEqual([p.billed, p.revenue.net_revenue_satang, p.gross_profit_satang, p.margin_bp, p.invoice_number], [false, 0, 0, null, null]);
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM job_costs)::int a,(SELECT count(*) FROM compensation_records)::int b"))).rows[0], { a: 0, b: 0 });
      assert.deepEqual((await h.tenantTx(dispatcher, (c) => c.query("SELECT (SELECT count(*) FROM job_costs)::int a,(SELECT count(*) FROM compensation_records)::int b"))).rows[0], { a: 0, b: 0 }, "wages are not visible to dispatchers even by direct SQL");
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
