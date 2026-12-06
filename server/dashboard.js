"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP01: the money part of the Business Command Center.
// No new definitions: totals come from costs.summary() (the same numbers as /api/finance/summary and /api/analytics), daily points bucket those
// same rows by the tenant-local invoice date, and cash by the tenant-local payment date. Periods are resolved in the tenant timezone.
// Plan rights are enforced here, not in the browser: cost and profit figures are returned only when the plan includes "profitability";
// basic income (revenue, cash received, receivables) stays available wherever "finance" is (Free included).
const { fail } = require("./lib");
const { summary } = require("./costs");
const { branchFilter } = require("./analytics");
const { entitlements, featureOn } = require("./subscription");

const finance = ["owner", "admin", "accountant"];
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const valid = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v)) && iso(Date.parse(v)) === v;
function resolvePeriod(q, today) {
  const [y, m] = today.split("-").map(Number);
  const first = (yy, mm) => iso(Date.UTC(yy, mm - 1, 1));
  const period = q.period || "this_month";
  if (period === "today") return { period, from: today, to: today };
  if (period === "this_month") return { period, from: first(y, m), to: today };
  if (period === "last_month") return { period, from: first(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1), to: iso(Date.parse(first(y, m)) - DAY) };
  if (period !== "custom") fail(400, "INVALID_PERIOD");
  if (!valid(q.from) || !valid(q.to)) fail(400, "INVALID_DATE");
  if (q.from > q.to || Date.parse(q.to) - Date.parse(q.from) > 366 * DAY) fail(400, "INVALID_PERIOD");
  return { period, from: q.from, to: q.to };
}
async function moneyDashboard(db, ctx, query) {
  const today = (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d, timezone FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
  const { period, from, to } = resolvePeriod(query, today.d);
  const branches = await branchFilter(db, ctx, null);
  const s = await summary(db, ctx, from, to, branches);
  const t = s.totals;
  const profitable = featureOn(await entitlements(db, ctx), "profitability");
  // Daily points (only for days that have activity; the client draws the axis). Same rows as the totals, so the chart always adds up.
  const days = new Map();
  const point = (d) => days.get(d) || days.set(d, { date: d, net_revenue_satang: 0, cash_received_net_satang: 0, ...(profitable ? { costs_satang: 0, gross_profit_satang: 0 } : {}) }).get(d);
  if (s.jobs.length) {
    const issued = (await db.query(
      `SELECT d.job_id,(min(d.issued_at) AT TIME ZONE t.timezone)::date::text AS day FROM documents d JOIN tenants t ON t.id=d.tenant_id
        WHERE d.tenant_id=$1 AND d.job_id=ANY($2::uuid[]) AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID' GROUP BY d.job_id,t.timezone`,
      [ctx.tenant_id, s.jobs.map((r) => r.job_id)],
    )).rows;
    const dayOf = Object.fromEntries(issued.map((r) => [r.job_id, r.day]));
    for (const r of s.jobs) {
      const p = point(dayOf[r.job_id]);
      p.net_revenue_satang += r.revenue.net_revenue_satang;
      if (profitable) { p.costs_satang += r.direct_costs.total_satang + r.workforce_cost_satang + r.provider_payable_satang + r.marketplace_commission_satang; p.gross_profit_satang += r.gross_profit_satang; }
    }
  }
  for (const r of (await db.query(
    `SELECT (p.received_at AT TIME ZONE t.timezone)::date::text AS day,sum(CASE p.kind WHEN 'PAYMENT' THEN p.amount_satang ELSE -p.amount_satang END)::int AS n
       FROM payments p JOIN tenants t ON t.id=p.tenant_id WHERE p.tenant_id=$1 AND (p.received_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3
        AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM documents pd JOIN jobs bj ON bj.tenant_id=pd.tenant_id AND bj.id=pd.job_id WHERE pd.tenant_id=p.tenant_id AND pd.id=p.invoice_id AND bj.branch_id=ANY($4)))
      GROUP BY 1`,
    [ctx.tenant_id, from, to, branches],
  )).rows) point(r.day).cash_received_net_satang += r.n;
  const income = {
    invoiced_jobs: s.jobs.length, invoiced_total_satang: t.invoiced_total_satang, vat_satang: t.vat_satang, net_revenue_satang: t.net_revenue_satang,
    credited_satang: s.jobs.reduce((a, r) => a + r.revenue.credited_satang, 0), cash_received_net_satang: t.cash_received_net_satang, receivable_satang: t.receivable_satang,
  };
  const out = { period, from, to, today: today.d, timezone: today.timezone, branch_scoped: !!branches, income, series: [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)) };
  if (!profitable) return { ...out, profit: { locked: true, feature: "profitability" } };
  // Cost coverage: an invoiced job with no recorded job cost and no compensation makes gross profit look higher than it really is.
  const uncosted = s.jobs.filter((r) => r.direct_costs.total_satang === 0 && r.workforce_cost_satang === 0 && r.provider_payable_satang === 0).length;
  return {
    ...out,
    profit: {
      locked: false, direct_costs_satang: t.direct_costs_satang, workforce_cost_satang: t.workforce_cost_satang, provider_payable_satang: t.provider_payable_satang,
      marketplace_commission_satang: t.marketplace_commission_satang, gross_profit_satang: t.gross_profit_satang, margin_bp: t.margin_bp,
      unallocated_workforce_cost_satang: t.unallocated_workforce_cost_satang, jobs_without_costs: uncosted, cost_data_complete: uncosted === 0,
    },
  };
}
function installDashboard(route) {
  route("get", "/api/dashboard/money", finance, async (db, req, ctx) => moneyDashboard(db, ctx, req.query));
}
module.exports = { installDashboard, resolvePeriod };
