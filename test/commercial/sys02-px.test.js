"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001: Business Command Center money figures and the Free/paid split of profit data, enforced by the API.
// Runs in the commercial phase (governed Free/Business catalogue). All businesses are synthetic and built through the real APIs.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { buildFixtures } = require("../../scripts/lib/px-fixtures");
const { resolvePeriod } = require("../../server/dashboard");

const COST_KEYS = /direct_costs|workforce_cost|provider_payable|gross_profit|margin_bp|marketplace_commission|costs_satang|unallocated/;
test("SYS02-PX: dashboard money, plan rights for profit data, roles, tenant isolation, periods", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const get = (p, s) => h.request("GET", p, undefined, s);
  try {
    const f = await buildFixtures({ admin, h });
    const { ops, freebiz, fresh } = f;

    await t.test("period resolution uses the tenant's local date", () => {
      assert.deepEqual(resolvePeriod({ period: "today" }, "2026-12-07"), { period: "today", from: "2026-12-07", to: "2026-12-07" });
      assert.deepEqual(resolvePeriod({}, "2026-12-07"), { period: "this_month", from: "2026-12-01", to: "2026-12-07" });
      assert.deepEqual(resolvePeriod({ period: "last_month" }, "2026-01-15"), { period: "last_month", from: "2025-12-01", to: "2025-12-31" });
      assert.deepEqual(resolvePeriod({ period: "last_month" }, "2024-03-31"), { period: "last_month", from: "2024-02-01", to: "2024-02-29" });
      assert.throws(() => resolvePeriod({ period: "custom", from: "2026-02-30", to: "2026-03-01" }, "2026-12-07"), /INVALID_DATE/);
      assert.throws(() => resolvePeriod({ period: "custom", from: "2025-01-01", to: "2026-12-01" }, "2026-12-07"), /INVALID_PERIOD/);
      assert.throws(() => resolvePeriod({ period: "week" }, "2026-12-07"), /INVALID_PERIOD/);
    });

    await t.test("paid plan: totals equal the finance summary, the chart adds up, refunds/credit and losses are kept", async () => {
      const d = await get("/api/dashboard/money?period=this_month", ops);
      assert.equal(d.status, 200, JSON.stringify(d.data));
      const s = await get(`/api/finance/summary?from=${d.data.from}&to=${d.data.to}`, ops);
      assert.equal(s.status, 200);
      assert.equal(s.data.profit_locked, false);
      const x = s.data.totals, m = d.data;
      assert.equal(m.income.net_revenue_satang, x.net_revenue_satang);
      assert.equal(m.income.cash_received_net_satang, x.cash_received_net_satang);
      assert.equal(m.income.receivable_satang, x.receivable_satang);
      assert.equal(m.profit.gross_profit_satang, x.gross_profit_satang);
      assert.equal(m.profit.direct_costs_satang, x.direct_costs_satang);
      assert.equal(m.profit.workforce_cost_satang, 20000, "internal labor kept apart");
      assert.equal(m.profit.provider_payable_satang, 35000, "partner compensation kept apart");
      // 3 invoices of 800 baht less a 50 baht credit note; cash 800 + 300 baht; costs 120 + 950 baht
      assert.equal(m.income.net_revenue_satang, 235000);
      assert.equal(m.income.credited_satang, 5000);
      assert.equal(m.income.cash_received_net_satang, 110000, "cash is payments received, not job value");
      assert.notEqual(m.income.cash_received_net_satang, m.income.net_revenue_satang);
      assert.equal(m.profit.gross_profit_satang, 235000 - 107000 - 20000 - 35000);
      assert.equal(m.income.invoiced_jobs, 3);
      const sum = (k) => m.series.reduce((a, p) => a + p[k], 0);
      assert.equal(sum("net_revenue_satang"), m.income.net_revenue_satang);
      assert.equal(sum("cash_received_net_satang"), m.income.cash_received_net_satang);
      assert.equal(sum("gross_profit_satang"), m.profit.gross_profit_satang);
      assert.equal(sum("net_revenue_satang") - sum("costs_satang"), m.profit.gross_profit_satang);
      assert.equal(m.profit.cost_data_complete, true);
      assert.equal(m.timezone, "Asia/Bangkok");
    });

    await t.test("branch-scoped admin reports agree and signed CSV amounts remain numeric", async () => {
      const branch = (await admin.query(
        "INSERT INTO branches(tenant_id,name,address) VALUES($1,'PX branch','Synthetic') RETURNING id", [ops.tenant_id],
      )).rows[0].id;
      const invoices = (await admin.query(
        "SELECT job_id FROM documents WHERE tenant_id=$1 AND kind='INVOICE' ORDER BY number", [ops.tenant_id],
      )).rows;
      await admin.query("UPDATE jobs SET branch_id=$2 WHERE tenant_id=$1 AND id=$3", [ops.tenant_id, branch, invoices[0].job_id]);
      const member = await h.invite(ops, "admin", "px-branch-review");
      assert.equal((await h.request("PUT", `/api/members/${member.user_id}/branches`, { branch_ids: [branch] }, ops)).status, 200);
      const dash = await get("/api/dashboard/money", member);
      const finance = await get("/api/finance/summary", member);
      const exported = await get("/api/finance/export", member);
      assert.deepEqual([dash.status, finance.status, exported.status], [200, 200, 200]);
      assert.equal(dash.data.income.net_revenue_satang, 80000);
      assert.equal(finance.data.totals.net_revenue_satang, 80000);
      assert.deepEqual(finance.data.jobs.map(j => j.job_id), [invoices[0].job_id]);
      assert.equal(exported.data.csv.trim().split("\r\n").length, 2);
      assert.doesNotMatch(exported.data.csv, new RegExp(invoices[1].job_id));
      assert.equal((await get(`/api/finance/jobs/${invoices[1].job_id}/profit`, member)).status, 404);
      const outside = invoices[2].job_id;
      const records = "/api/compensation-records";
      const payees = (await get(records + "/payees", ops)).data;
      const tech = payees.find(p => p.employment_type !== "partner");
      const post = (path, body) => h.request("POST", path, body, member, { "Idempotency-Key": randomUUID() });
      const reversal = { amount_satang: 1, reason: "outside scope" };
      const hidden = (await get(records, ops)).data.find(r => r.job_id === invoices[1].job_id);
      const cost = (await get("/api/job-costs?job_id=" + outside, ops)).data[0];
      assert.equal((await get("/api/job-costs?job_id=" + outside, member)).status, 404);
      assert.equal((await post("/api/job-costs/" + cost.id + "/reverse", reversal)).status, 404);
      assert.equal((await post("/api/job-costs", { job_id: outside, category: "PART", description: "outside", amount_satang: 1, incurred_on: dash.data.to })).status, 404);
      assert.equal((await get("/api/export", member)).status, 403);
      const offInvoice = (await get("/api/documents?job_id=" + outside, ops)).data.find(d => d.kind === "INVOICE");
      assert.equal((await get("/api/documents/" + offInvoice.id, member)).status, 404);
      assert.equal((await get("/api/documents/" + offInvoice.id + "/pdf", member)).status, 404);
      assert.ok((await get("/api/documents", member)).data.every(d => d.job_id === invoices[0].job_id));
      assert.equal((await get("/api/finance/receivables", member)).data.total_outstanding_satang, 0);
      assert.equal((await post("/api/payments", { invoice_id: offInvoice.id, amount_satang: 1, method: "CASH" })).status, 404);
      assert.deepEqual((await get(records, member)).data, []);
      assert.equal((await post(records + "/" + hidden.id + "/reverse", reversal)).status, 404);
      await admin.query("UPDATE technicians SET branch_id=$2 WHERE tenant_id=$1 AND id=$3", [ops.tenant_id, branch, tech.id]);
      assert.deepEqual((await get(records + "/payees", member)).data.map(p => p.id), [tech.id]);
      const draft = { technician_id: tech.id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 1, incurred_on: dash.data.to };
      assert.equal((await post(records, { ...draft, job_id: outside })).status, 404);
      assert.equal((await post(records, { ...draft, job_id: invoices[0].job_id, technician_id: hidden.technician_id, payee_kind: "PARTNER_PROVIDER" })).status, 404);
      assert.equal((await post(records, draft)).status, 403);
      assert.deepEqual((await get(records, member)).data.map(r => r.job_id), [invoices[0].job_id]);
      const scoped = (await get(records + "/summary", member)).data;
      assert.equal(scoped.branch_scoped, true);
      assert.deepEqual(scoped.people.map(p => [p.technician_id, p.net_satang]), [[tech.id, 20000]]);
      assert.deepEqual((await get(records + "/jobs", member)).data.jobs.map(j => j.id), [invoices[0].job_id]);
      await h.tenantTx(member, async c => {
        assert.equal((await c.query("DELETE FROM membership_branches WHERE user_id=$1", [member.user_id])).rowCount, 0);
        assert.equal((await c.query("SELECT 1 FROM job_costs WHERE id=$1", [cost.id])).rowCount, 0);
        assert.equal((await c.query("SELECT 1 FROM compensation_records WHERE id=$1", [hidden.id])).rowCount, 0);
      });
      const whole = await get("/api/finance/export", ops);
      const lines = whole.data.csv.split("\r\n");
      const profitColumn = lines[0].split(",").indexOf("gross_profit_satang");
      assert.equal(lines.find(line => line.startsWith(invoices[2].job_id)).split(",")[profitColumn], "-15000");
    });

    await t.test("a loss-making job stays negative; an invoiced job without costs is flagged as incomplete cost data", async () => {
      const jobs = (await get("/api/finance/summary?from=" + (await get("/api/dashboard/money", ops)).data.from, ops)).data.jobs;
      assert.ok(jobs.some((j) => j.gross_profit_satang === 80000 - 95000), "negative profit is reported, not clamped");
      const today = (await admin.query("SELECT j.id FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND NOT EXISTS(SELECT 1 FROM documents d WHERE d.job_id=j.id) LIMIT 1", [ops.tenant_id])).rows[0];
      assert.ok(today, "fixture has an uninvoiced job");
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [today.id]);
      const inv = await h.request("POST", "/api/invoices", { job_id: today.id }, ops.accountant, { "Idempotency-Key": randomUUID() });
      assert.equal(inv.status < 300, true, JSON.stringify(inv.data));
      const m = (await get("/api/dashboard/money?period=today", ops.accountant)).data;
      assert.equal(m.profit.jobs_without_costs, 1);
      assert.equal(m.profit.cost_data_complete, false);
    });

    await t.test("a refund lowers cash received and leaves revenue as invoiced", async () => {
      const before = (await get("/api/dashboard/money", ops)).data;
      const pay = (await admin.query("SELECT id FROM payments WHERE tenant_id=$1 AND kind='PAYMENT' AND method='BANK_TRANSFER' LIMIT 1", [ops.tenant_id])).rows[0];
      const r = await h.request("POST", `/api/payments/${pay.id}/refund`, { amount_satang: 10000, reason: "คืนเงินบางส่วน (ทดสอบ)" }, ops.accountant, { "Idempotency-Key": randomUUID() });
      assert.equal(r.status < 300, true, JSON.stringify(r.data));
      const after = (await get("/api/dashboard/money", ops)).data;
      assert.equal(after.income.cash_received_net_satang, before.income.cash_received_net_satang - 10000);
      assert.equal(after.income.net_revenue_satang, before.income.net_revenue_satang);
      assert.equal(after.series.reduce((a, p) => a + p.cash_received_net_satang, 0), after.income.cash_received_net_satang);
    });

    await t.test("roles: owner and accountant see money; dispatcher and technician do not", async () => {
      assert.equal((await get("/api/dashboard/money", ops.accountant)).status, 200);
      assert.equal((await get("/api/dashboard/money", ops.dispatcher)).status, 403);
      assert.equal((await get("/api/dashboard/money", ops.technician)).status, 403);
      assert.equal((await get("/api/dashboard/money", {})).status, 401);
    });

    await t.test("Free: income stays, every cost/profit figure is withheld by the API (dashboard, summary, export, job costs)", async () => {
      const d = await get("/api/dashboard/money", freebiz);
      assert.equal(d.status, 200);
      assert.equal(d.data.profit.locked, true);
      assert.equal(d.data.profit.feature, "profitability");
      assert.equal(d.data.income.net_revenue_satang, 80000);
      assert.equal(d.data.income.cash_received_net_satang, 50000);
      assert.equal(d.data.income.receivable_satang, 30000);
      assert.doesNotMatch(JSON.stringify(d.data), COST_KEYS);
      const s = await get("/api/finance/summary", freebiz);
      assert.equal(s.status, 200, "basic income summary stays on Free");
      assert.equal(s.data.profit_locked, true);
      assert.equal(s.data.totals.net_revenue_satang, 80000, "default period ends on the tenant's local today");
      assert.doesNotMatch(JSON.stringify(s.data), COST_KEYS);
      const e = await get("/api/finance/export", freebiz);
      assert.equal(e.status, 200);
      assert.equal(e.data.csv.split("\r\n")[0], "job_id,source,invoice,net_revenue_satang,vat_satang,receivable_satang");
      assert.doesNotMatch(JSON.stringify(e.data), COST_KEYS);
      const job = s.data.jobs[0].job_id;
      for (const p of [`/api/job-costs?job_id=${job}`, `/api/finance/jobs/${job}/profit`, "/api/analytics"]) {
        const r = await get(p, freebiz);
        assert.equal(r.status, 402, p);
        assert.equal(r.data.error, "PLAN_FEATURE_REQUIRED");
      }
      const full = await get("/api/finance/export", ops);
      assert.match(full.data.csv.split("\r\n")[0], /gross_profit_satang/, "paid plan keeps the full export");
    });

    await t.test("tenant isolation and an empty business", async () => {
      const o = (await get("/api/dashboard/money", ops)).data, fb = (await get("/api/dashboard/money", freebiz)).data;
      assert.equal(fb.income.invoiced_jobs, 1, "Free business sees only its own invoice");
      assert.ok(o.income.net_revenue_satang >= 235000 && o.income.net_revenue_satang % 1 === 0);
      const z = await get("/api/dashboard/money?period=last_month", fresh);
      assert.equal(z.status, 200);
      assert.deepEqual(z.data.series, []);
      assert.equal(z.data.income.net_revenue_satang, 0);
      assert.equal(z.data.income.invoiced_jobs, 0);
      assert.equal((await get("/api/dashboard/money?period=custom&from=2026-02-01&to=2025-01-01", ops)).status, 400);
    });

    // ---------- SYS02-PX-CLOSURE ----------
    await t.test("FIX 01: a day where refunds exceed payments is negative in the series (not clipped); cost-incomplete is flagged", async () => {
      const n = f.neg;
      const d = (await get(`/api/dashboard/money?period=custom&from=${n.from}&to=${n.to}`, n)).data;
      const day = (x) => d.series.find((p) => p.date === x) || {};
      assert.equal(day(n.paidOn).cash_received_net_satang, 80000);
      assert.equal(day(n.refundOn).cash_received_net_satang, -30000, "refund day stays negative");
      assert.equal(d.income.cash_received_net_satang, 50000);
      assert.equal(d.series.reduce((a, p) => a + p.cash_received_net_satang, 0), d.income.cash_received_net_satang);
      assert.equal(d.profit.cost_data_complete, false);
      assert.equal(d.profit.jobs_without_costs, 1);
    });

    await t.test("payroll uses the entire local period, keeps reversals and never counts partner costs as wages", async () => {
      const path = "/api/compensation-records", report = path + "/summary";
      const tech = ops.technician.user_id;
      const before = await get(report, ops.accountant);
      assert.equal(before.status, 200);
      const { to } = before.data;
      assert.deepEqual(before.data.totals, { EMPLOYEE: 20000, PARTNER_PROVIDER: 35000 });
      assert.equal((await get(report, freebiz)).status, 402);
      assert.equal((await get(report, ops.dispatcher)).status, 403);
      assert.equal((await get(report, ops.technician)).status, 403);
      assert.equal((await get(report + "?from=2026-02-30&to=2026-03-01", ops)).status, 400);
      assert.deepEqual((await get(report, f.neg)).data.people, []);
      const picker = (await get(path + "/jobs", ops.accountant)).data;
      assert.ok(picker.jobs.some(j => j.invoice));
      assert.deepEqual(Object.keys(picker.jobs[0]).sort(), ["id","invoice","start_at"]);
      const post = (url, data, key = randomUUID()) => h.request("POST", url, data, ops.accountant, { "Idempotency-Key": key });
      const body = { technician_id: tech, payee_kind: "EMPLOYEE", amount_satang: 1001, incurred_on: to };
      for (const basis of ["DAILY", "COMMISSION", "OVERTIME"]) {
        const key = randomUUID(), data = { ...body, basis };
        const row = await post(path, data, key);
        assert.equal(row.status, 201);
        assert.equal((await post(path, data, key)).data.id, row.data.id);
      }
      const orig = await post(path, { ...body, basis: "OVERTIME", incurred_on: "2020-01-01" });
      const undo = await post(path + "/" + orig.data.id + "/reverse", { amount_satang: 501, reason: "partial correction" });
      assert.equal(undo.status, 201);
      const isolated = await get(report + "?from=2020-01-01&to=2020-01-01", ops);
      assert.equal(isolated.data.totals.EMPLOYEE, 1001);
      await admin.query(`INSERT INTO compensation_records(tenant_id,technician_id,payee_kind,basis,amount_satang,incurred_on,recorded_by)
        SELECT $1,$2,'EMPLOYEE','HOURLY',1,$3,$4 FROM generate_series(1,201)`, [ops.tenant_id, tech, to, orig.data.recorded_by]);
      assert.equal((await get(path, ops.accountant)).data.length, 200);
      const current = (await get(report, ops)).data;
      assert.deepEqual(current.totals, { EMPLOYEE: 22703, PARTNER_PROVIDER: 35000 });
      const employee = current.people.find(p => p.technician_id === tech);
      assert.deepEqual([employee.entries, employee.recorded_satang, employee.reversed_satang], [206, 23204, 501]);
      assert.deepEqual(employee.by_basis, { PER_JOB: 20000, DAILY: 1001, COMMISSION: 1001, OVERTIME: 500, HOURLY: 201 });
      const down = require("node:fs").readFileSync("migrations/rollback/074_compensation_bases.down.sql", "utf8");
      await assert.rejects(admin.query(down), { code: "23514" });
      assert.deepEqual((await get(report, ops)).data, current);
    });

    await t.test("FIX 06: a plan with analytics but without profitability gets no cost or profit anywhere; data is kept across plan changes", async () => {
      const { PLANS } = require("../../scripts/lib/commercial-catalogue");
      const business = PLANS.find((p) => p.code === "business");
      const features = { ...business.features, profitability: false };
      const call = async (m, p, b, s) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": randomUUID() }); assert.ok(r.status < 300, `${m} ${p} ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
      await call("POST", "/api/platform/plans", { code: "px-analytics", name: "Synthetic analytics without profitability", description: "test only", billing_period: "MONTHLY", price_satang: business.price_satang, self_service: false, active: true,
        features, limits: Object.fromEntries(Object.entries(business.limits).filter(([, v]) => Number.isInteger(v))) }, f.platformEditor);
      const draft = await call("POST", "/api/platform/policies", { kind: "PLAN", policy_key: "px-analytics", body: { features, limits: business.limits, price_satang: business.price_satang, billing_period: "MONTHLY" }, note: "synthetic test plan" }, f.platformEditor);
      await call("POST", `/api/platform/policies/${draft.id}/approve`, { note: "synthetic test approval" }, f.platform);
      await call("POST", `/api/platform/policies/${draft.id}/activate`, {}, f.platform);
      // reversals recorded while the plan still includes profitability (they must travel with the owner export after a downgrade)
      const cost = (await admin.query("SELECT id FROM job_costs WHERE tenant_id=$1 AND kind='COST' ORDER BY created_at LIMIT 1", [ops.tenant_id])).rows[0];
      await call("POST", `/api/job-costs/${cost.id}/reverse`, { amount_satang: 1000, reason: "แก้ยอดต้นทุน (ทดสอบ)" }, ops.accountant);
      const comp = (await admin.query("SELECT id FROM compensation_records WHERE tenant_id=$1 AND kind='RECORD' ORDER BY created_at LIMIT 1", [ops.tenant_id])).rows[0];
      await call("POST", `/api/compensation-records/${comp.id}/reverse`, { amount_satang: 2000, reason: "แก้ยอดค่าแรง (ทดสอบ)" }, ops.accountant);
      const costRows = async () => (await admin.query("SELECT count(*)::int n FROM job_costs WHERE tenant_id=$1", [ops.tenant_id])).rows[0].n;
      const before = await costRows();
      assert.ok(before >= 2);
      await call("POST", `/api/platform/tenants/${ops.tenant_id}/subscription`, { action: "change_plan", plan_code: "px-analytics", reason: "synthetic entitlement test" }, f.platform);
      const ent = (await get("/api/entitlements", ops)).data;
      assert.equal(ent.features.analytics, true);
      assert.equal(ent.features.profitability, false);
      assert.equal((await get("/api/compensation-records/summary", ops)).status, 402);
      const a = await get("/api/analytics", ops);
      assert.equal(a.status, 200, "analytics stays available");
      assert.equal(a.data.money.profit_locked, true);
      assert.ok(a.data.money.revenue.net_revenue_satang > 0 && a.data.money.cash && a.data.money.receivables, "income stays");
      assert.doesNotMatch(JSON.stringify(a.data), /gross_profit|direct_costs|workforce_cost|provider_payable|margin_bp|expenses|value_satang|marketplace_commission/);
      for (const who of [ops, ops.accountant]) {
        assert.equal((await get("/api/dashboard/money", who)).data.profit.locked, true);
        assert.doesNotMatch(JSON.stringify((await get("/api/finance/summary", who)).data), COST_KEYS);
        assert.doesNotMatch(JSON.stringify((await get("/api/finance/export", who)).data), COST_KEYS);
      }
      const job = (await admin.query("SELECT job_id FROM job_costs WHERE tenant_id=$1 LIMIT 1", [ops.tenant_id])).rows[0].job_id;
      for (const p of [`/api/job-costs?job_id=${job}`, `/api/finance/jobs/${job}/profit`]) assert.equal((await get(p, ops)).status, 402, p);
      assert.equal(await costRows(), before, "changing plan deletes nothing");
      // Owner data export: the business's own raw records whatever the plan, never computed profit, never another tenant's rows.
      const exported = async () => {
        const own = await get("/api/export", ops);
        assert.equal(own.status, 200, "owner data export is not a paid analytics export");
        assert.doesNotMatch(JSON.stringify(own.data), /gross_profit|margin_bp|net_revenue_satang/);
        const db = (await admin.query("SELECT (SELECT count(*) FROM job_costs WHERE tenant_id=$1)::int c,(SELECT count(*) FROM compensation_records WHERE tenant_id=$1)::int r", [ops.tenant_id])).rows[0];
        assert.equal(own.data.job_costs.length, db.c);
        assert.equal(own.data.compensation_records.length, db.r);
        assert.ok(own.data.job_costs.some((x) => x.kind === "REVERSAL" && x.reverses_id), "cost reversal exported");
        assert.ok(own.data.compensation_records.some((x) => x.kind === "REVERSAL" && x.reverses_id), "compensation reversal exported");
        assert.ok([...own.data.job_costs, ...own.data.compensation_records].every((x) => x.tenant_id === ops.tenant_id), "own tenant only");
        assert.doesNotMatch(JSON.stringify(own.data), /password_hash|token_hash|csrf/);
      };
      await exported();
      for (const who of [ops.accountant, ops.dispatcher, ops.technician]) assert.equal((await get("/api/export", who)).status, 403, "owner/admin only");
      assert.ok((await admin.query("SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action='tenant.exported'", [ops.tenant_id])).rows[0].n >= 1, "export audited");
      await call("POST", `/api/platform/tenants/${ops.tenant_id}/subscription`, { action: "change_plan", plan_code: "free", reason: "synthetic downgrade test" }, f.platform);
      await exported();
      assert.equal(await costRows(), before, "Free keeps every recorded row");
      await call("POST", `/api/platform/tenants/${ops.tenant_id}/subscription`, { action: "change_plan", plan_code: "business", reason: "synthetic entitlement test (restore)" }, f.platform);
      const back = await get("/api/analytics", ops);
      assert.ok(back.data.money.profit && back.data.money.expenses.total_satang > 0, "recorded costs are back with the plan that includes them");
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
