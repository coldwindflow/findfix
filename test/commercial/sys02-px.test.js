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
  } finally {
    await h.close();
    await admin.end();
  }
});
