"use strict";
// M03 Phase G: business analytics computed from real records only. No sample data, no estimates.
// Definitions (stated in the response so a reader never has to guess):
//  - revenue: net of VAT and credit notes, for jobs whose live invoice was issued in the period (same definition as /api/finance/summary)
//  - cash: payments minus refunds actually received in the period (never netted into revenue or profit)
//  - receivables: open invoice balances as of now (total - credit notes - payments), bucketed by days past due date
//  - profit: gross profit per the finance summary (revenue less job costs, workforce, provider payable, commission) for those jobs
//  - expenses: job costs incurred in the period (net of reversals), whether or not the job has been invoiced yet
// Money sections are returned only to finance roles; dispatchers get operations only. Branch-limited staff are held to their branches.
const { fail, uuid } = require("./lib");
const { summary } = require("./costs");
const { branchScope } = require("./branches");
const { creditedSql, balanceSql } = require("./finance");

const finance = ["owner", "admin", "accountant"];
const rate = (part, whole) => (whole > 0 ? Math.round((part * 10000) / whole) : null);
const date = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v))) fail(400, "INVALID_DATE");
  return String(v);
};
function periodOf(q, today) {
  const to = q.to ? date(q.to) : today;
  const from = q.from ? date(q.from) : new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
  if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) fail(400, "INVALID_PERIOD");
  return { from, to };
}
async function branchFilter(db, ctx, requested) {
  const scope = await branchScope(db, ctx);
  if (requested) {
    const id = uuid(requested);
    if (scope && !scope.includes(id)) fail(403, "BRANCH_SCOPE_FORBIDDEN");
    if (!(await db.query("SELECT 1 FROM branches WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    return [id];
  }
  return scope; // null = whole business
}
async function operations(db, ctx, from, to, branches) {
  const base = [ctx.tenant_id, from, to, branches];
  const local = "(j.start_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3";
  const scope = "($4::uuid[] IS NULL OR j.branch_id=ANY($4))";
  const from_ = "FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1";
  const q = async (sql, args = base) => (await db.query(sql, args)).rows;
  const byState = Object.fromEntries((await q(`SELECT j.state,count(*)::int n ${from_} AND ${local} AND ${scope} GROUP BY j.state`)).map((r) => [r.state, r.n]));
  const total = Object.values(byState).reduce((a, b) => a + b, 0);
  const completed = byState.ACCEPTED || 0, cancelled = byState.CANCELLED || 0;
  const jobs = {
    scheduled_in_period: total, by_state: byState, completed, awaiting_acceptance: byState.COMPLETION_SUBMITTED || 0, cancelled,
    completion_rate_bp: rate(completed, completed + cancelled), completion_basis: "completed / (completed + cancelled)", cancellation_rate_bp: rate(cancelled, total), cancellation_basis: "cancelled / all jobs scheduled in the period",
  };
  const created = (await q(`SELECT j.source,j.mode,(j.state<>'CANCELLED') AS kept,count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND (j.created_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3 AND ${scope} GROUP BY 1,2,3`));
  const createdTotal = created.reduce((s, r) => s + r.n, 0), kept = created.filter((r) => r.kept).reduce((s, r) => s + r.n, 0);
  const bookings = {
    created: createdTotal, kept, conversion_bp: rate(kept, createdTotal), conversion_basis: "bookings created that were not cancelled; visits and quotes that never became a booking are not tracked, so a visit-to-booking rate is not reported",
    by_source: Object.entries(created.reduce((m, r) => ((m[r.source] = (m[r.source] || 0) + r.n), m), {})).map(([source, n]) => ({ source, n })),
  };
  const technicians = await q(
    `SELECT u.id AS technician_id,u.name,count(*) FILTER (WHERE j.state<>'CANCELLED')::int AS jobs,count(*) FILTER (WHERE j.state='ACCEPTED')::int AS completed,
            COALESCE(sum(j.duration_min) FILTER (WHERE j.state<>'CANCELLED'),0)::int AS booked_minutes
       FROM jobs j JOIN tenants t ON t.id=j.tenant_id JOIN users u ON u.id=j.technician_id
      WHERE j.tenant_id=$1 AND ${local} AND ${scope} GROUP BY u.id,u.name ORDER BY jobs DESC,u.name`,
  );
  const services = await q(
    `SELECT l->>'name' AS service,count(DISTINCT j.id)::int AS jobs,COALESCE(sum((l->>'quantity')::int),0)::int AS units
       FROM jobs j JOIN tenants t ON t.id=j.tenant_id CROSS JOIN LATERAL jsonb_array_elements(j.snapshot->'lines') l
      WHERE j.tenant_id=$1 AND ${local} AND ${scope} AND j.state<>'CANCELLED' GROUP BY 1 ORDER BY jobs DESC,service LIMIT 20`,
  );
  const repeat = (await q(
    `WITH period AS (SELECT DISTINCT j.customer_id ${from_} AND ${local} AND ${scope} AND j.state<>'CANCELLED'),
          lifetime AS (SELECT j.customer_id,count(*)::int AS n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND j.state<>'CANCELLED' AND (j.start_at AT TIME ZONE t.timezone)::date<=$3 GROUP BY j.customer_id)
     SELECT count(*)::int AS customers,count(*) FILTER (WHERE l.n>=2)::int AS repeat_customers FROM period p JOIN lifetime l ON l.customer_id=p.customer_id`,
  ))[0];
  const warranty = {
    issued: (await q(`SELECT count(*)::int n FROM warranties w JOIN tenants t ON t.id=w.tenant_id WHERE w.tenant_id=$1 AND (w.issued_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($4)))`))[0].n,
    requests_by_status: Object.fromEntries((await q(`SELECT r.status,count(*)::int n FROM warranty_requests r JOIN warranties w ON w.tenant_id=r.tenant_id AND w.id=r.warranty_id JOIN tenants t ON t.id=r.tenant_id WHERE r.tenant_id=$1 AND (r.requested_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($4))) GROUP BY r.status`)).map((r) => [r.status, r.n])),
  };
  const reminders = (await q(
    `SELECT count(*) FILTER (WHERE s.next_due_on<(now() AT TIME ZONE t.timezone)::date)::int AS overdue,
            count(*) FILTER (WHERE s.next_due_on>=(now() AT TIME ZONE t.timezone)::date AND s.next_due_on<=(now() AT TIME ZONE t.timezone)::date+30)::int AS next_30_days
       FROM service_schedules s JOIN tenants t ON t.id=s.tenant_id WHERE s.tenant_id=$1 AND s.status='ACTIVE' AND ($2::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=s.tenant_id AND j.id=s.source_job_id AND j.branch_id=ANY($2)))`,
    [ctx.tenant_id, branches],
  ))[0];
  return { jobs, bookings, technicians, services, repeat: { customers: repeat.customers, repeat_customers: repeat.repeat_customers, repeat_rate_bp: rate(repeat.repeat_customers, repeat.customers), basis: "customers served in the period who have two or more non-cancelled jobs up to the end of the period" }, warranty, reminders: { ...reminders, basis: "active service schedules as of today, not limited to the period" } };
}
async function inventoryUse(db, ctx, from, to, branches, withValue) {
  const rows = (await db.query(
    `SELECT i.sku,i.name,i.unit,sum(-m.qty_delta)::text AS qty,sum(-m.value_delta_satang)::bigint AS value_satang
       FROM stock_movements m JOIN inventory_items i ON i.tenant_id=m.tenant_id AND i.id=m.item_id JOIN tenants t ON t.id=m.tenant_id
      WHERE m.tenant_id=$1 AND m.kind IN ('ISSUE','RETURN') AND m.job_id IS NOT NULL AND (m.created_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3
        AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=m.tenant_id AND j.id=m.job_id AND j.branch_id=ANY($4)))
      GROUP BY i.sku,i.name,i.unit HAVING sum(-m.qty_delta)<>0 ORDER BY sum(-m.value_delta_satang) DESC,i.name LIMIT 20`,
    [ctx.tenant_id, from, to, branches],
  )).rows;
  const items = rows.map((r) => ({ sku: r.sku, name: r.name, unit: r.unit, qty: String(Number(r.qty)), ...(withValue ? { value_satang: Number(r.value_satang) } : {}) }));
  return { basis: "issued to jobs less returned, in the period", items, ...(withValue ? { total_value_satang: items.reduce((s, r) => s + r.value_satang, 0) } : {}) };
}
async function money(db, ctx, from, to, branches) {
  const s = await summary(db, ctx, from, to, branches);
  const costs = await db.query(
    `SELECT c.category,(c.source_movement_id IS NOT NULL) AS from_stock,sum(CASE c.kind WHEN 'COST' THEN c.amount_satang ELSE -c.amount_satang END)::bigint AS n
       FROM job_costs c WHERE c.tenant_id=$1 AND c.incurred_on BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.id=c.job_id AND j.branch_id=ANY($4))) GROUP BY 1,2`,
    [ctx.tenant_id, from, to, branches],
  );
  const by = {};
  let fromStock = 0, total = 0;
  for (const r of costs.rows) { by[r.category] = (by[r.category] || 0) + Number(r.n); total += Number(r.n); if (r.from_stock) fromStock += Number(r.n); }
  const open = (await db.query(
    `SELECT GREATEST(0,(now() AT TIME ZONE t.timezone)::date-COALESCE(d.due_date,(d.issued_at AT TIME ZONE t.timezone)::date)) AS late,(d.total_satang-${creditedSql}-${balanceSql}) AS bal
       FROM documents d JOIN tenants t ON t.id=d.tenant_id WHERE d.tenant_id=$1 AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID'
        AND ($2::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=d.tenant_id AND j.id=d.job_id AND j.branch_id=ANY($2)))`,
    [ctx.tenant_id, branches],
  )).rows.filter((r) => r.bal > 0);
  const bucket = (lo, hi) => open.filter((r) => r.late >= lo && r.late <= hi).reduce((a, r) => a + r.bal, 0);
  const t = s.totals;
  const branchRows = (await db.query(`SELECT j.id,CASE WHEN j.snapshot ? 'project' AND EXISTS (
    SELECT 1 FROM jobs v WHERE v.tenant_id=j.tenant_id AND v.booking_series_id=j.booking_series_id AND v.branch_id IS DISTINCT FROM j.branch_id)
    THEN NULL ELSE j.branch_id END AS branch_id FROM jobs j WHERE j.tenant_id=$1 AND j.id=ANY($2::uuid[])`, [ctx.tenant_id, s.jobs.map((r) => r.job_id)])).rows;
  const branchOf = Object.fromEntries(branchRows.map((r) => [r.id, r.branch_id]));
  const perBranch = {};
  for (const j of s.jobs) {
    const b = (perBranch[branchOf[j.job_id] || "none"] ||= { revenue_satang: 0, gross_profit_satang: 0, invoiced_jobs: 0 });
    b.revenue_satang += j.revenue.net_revenue_satang; b.gross_profit_satang += j.gross_profit_satang; b.invoiced_jobs += 1;
  }
  return {
    revenue: { basis: "jobs invoiced in the period, net of VAT and credit notes", invoiced_jobs: s.jobs.length, invoiced_total_satang: t.invoiced_total_satang, vat_satang: t.vat_satang, net_revenue_satang: t.net_revenue_satang },
    profit: { basis: "net revenue less job costs, workforce cost, provider payable and commission of those jobs", direct_costs_satang: t.direct_costs_satang, workforce_cost_satang: t.workforce_cost_satang, provider_payable_satang: t.provider_payable_satang, marketplace_commission_satang: t.marketplace_commission_satang, gross_profit_satang: t.gross_profit_satang, margin_bp: t.margin_bp },
    cash: { basis: "payments minus refunds received in the period; independent of revenue and profit", net_received_satang: t.cash_received_net_satang },
    receivables: { basis: "open invoice balances as of now", total_satang: open.reduce((a, r) => a + r.bal, 0), invoices: open.length, buckets: { not_due_satang: bucket(0, 0), days_1_30_satang: bucket(1, 30), days_31_60_satang: bucket(31, 60), over_60_satang: bucket(61, 100000) } },
    expenses: { basis: "job costs incurred in the period, net of reversals, invoiced or not", by_category: by, total_satang: total, from_inventory_satang: fromStock },
    per_branch: perBranch,
  };
}
function installAnalytics(route) {
  route("get", "/api/analytics", [...finance, "dispatcher"], async (db, req, ctx) => {
    const today = (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].d;
    const { from, to } = periodOf(req.query, today);
    const branches = await branchFilter(db, ctx, req.query.branch_id);
    const fin = finance.includes(ctx.role);
    // SYS02-PX-CLOSURE FIX 06: "analytics" does not imply "profitability". Without it (whatever the plan, overlay or grandfathered terms say
    // through entitlements()), costs, gross profit, stock value and per-branch profit are not sent; revenue, cash and receivables stay.
    const { entitlements, featureOn } = require("./subscription");
    const profitable = fin && featureOn(await entitlements(db, ctx), "profitability");
    const ops = await operations(db, ctx, from, to, branches);
    const branchPerf = (await db.query(
      `SELECT b.id AS branch_id,b.name,count(j.id) FILTER (WHERE j.state<>'CANCELLED')::int AS jobs,count(j.id) FILTER (WHERE j.state='ACCEPTED')::int AS completed,count(j.id) FILTER (WHERE j.state='CANCELLED')::int AS cancelled
         FROM branches b LEFT JOIN jobs j ON j.tenant_id=b.tenant_id AND j.branch_id=b.id AND (j.start_at AT TIME ZONE (SELECT timezone FROM tenants WHERE id=b.tenant_id))::date BETWEEN $2 AND $3
        WHERE b.tenant_id=$1 AND ($4::uuid[] IS NULL OR b.id=ANY($4)) GROUP BY b.id,b.name ORDER BY b.name`,
      [ctx.tenant_id, from, to, branches],
    )).rows;
    const out = { from, to, branch_ids: branches, ...ops, inventory: await inventoryUse(db, ctx, from, to, branches, profitable), branches: branchPerf };
    if (fin) {
      const m = await money(db, ctx, from, to, branches);
      const cut = (b) => (profitable ? b : { revenue_satang: b.revenue_satang, invoiced_jobs: b.invoiced_jobs });
      out.money = profitable
        ? { revenue: m.revenue, profit: m.profit, cash: m.cash, receivables: m.receivables, expenses: m.expenses }
        : { revenue: m.revenue, cash: m.cash, receivables: m.receivables, profit_locked: true };
      out.branches = branchPerf.map((b) => ({ ...b, ...cut(m.per_branch[b.branch_id] || { revenue_satang: 0, gross_profit_satang: 0, invoiced_jobs: 0 }) }));
      if (!branches && m.per_branch.none) out.unassigned_branch = cut(m.per_branch.none);
    }
    return out;
  });
}
module.exports = { installAnalytics, rate, periodOf, branchFilter };
