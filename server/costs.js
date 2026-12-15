"use strict";
// M02 Phase F: job expenses, manual compensation records, job profitability, period summaries and exports.
// Separates four things that are never netted silently: customer receivables, provider payables, internal workforce cost and marketplace commission.
const { fail, text, integer, uuid, audit } = require("./lib");
const { idempotent } = require("./jobs");
const { entitlements, featureOn } = require("./subscription");
const { branchScope } = require("./branches");

const finance = ["owner", "admin", "accountant"];
const CATEGORIES = ["MATERIAL", "PART", "TRAVEL", "OTHER"];
const BASES = ["PER_JOB", "HOURLY", "SALARY_ALLOCATION", "AGREED_AMOUNT", "OTHER", "DAILY", "COMMISSION", "OVERTIME"];
const MAX = 2147483647;
const opt = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
const date = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) fail(400, "INVALID_DATE");
  return v;
};
const marginBp = (gross, net) => (net > 0 ? Math.round((gross * 10000) / net) : null);

// All figures for one job, in integer satang. Revenue is the live invoice only (no estimate for unbilled jobs).
async function jobProfit(db, tenantId, jobId) {
  const job = (await db.query("SELECT id,price_satang,marketplace_fee_satang,source,booking_series_id,snapshot ? 'project' AS project FROM jobs WHERE tenant_id=$1 AND id=$2", [tenantId, jobId])).rows[0];
  if (!job) fail(404, "NOT_FOUND");
  const invoice = (
    await db.query(
      `SELECT d.id,d.number,d.kind,d.total_satang,d.vat_satang,d.discount_satang,d.adjustment_satang,
         COALESCE((SELECT sum(c.total_satang) FROM documents c WHERE c.tenant_id=d.tenant_id AND c.related_document_id=d.id AND c.kind='CREDIT_NOTE' AND c.status<>'VOID'),0)::int AS credited_satang,
         COALESCE((SELECT sum(c.vat_satang) FROM documents c WHERE c.tenant_id=d.tenant_id AND c.related_document_id=d.id AND c.kind='CREDIT_NOTE' AND c.status<>'VOID'),0)::int AS credited_vat,
         COALESCE((SELECT sum(CASE p.kind WHEN 'PAYMENT' THEN p.amount_satang ELSE -p.amount_satang END) FROM payments p WHERE p.tenant_id=d.tenant_id AND p.invoice_id=d.id),0)::int AS paid_satang
         FROM documents d WHERE d.tenant_id=$1 AND d.job_id=$2 AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID'`,
      [tenantId, jobId],
    )
  ).rows[0];
  const direct = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  const ids = invoice && job.project ? (await db.query("SELECT id FROM jobs WHERE tenant_id=$1 AND booking_series_id=$2", [tenantId,job.booking_series_id])).rows.map(v => v.id) : [jobId];
  for (const r of (await db.query("SELECT category,sum(CASE kind WHEN 'COST' THEN amount_satang ELSE -amount_satang END)::int AS n FROM job_costs WHERE tenant_id=$1 AND job_id=ANY($2::uuid[]) GROUP BY category", [tenantId, ids])).rows) direct[r.category] = r.n;
  const comp = Object.fromEntries((await db.query("SELECT payee_kind,sum(CASE kind WHEN 'RECORD' THEN amount_satang ELSE -amount_satang END)::int AS n FROM compensation_records WHERE tenant_id=$1 AND job_id=ANY($2::uuid[]) GROUP BY payee_kind", [tenantId, ids])).rows.map((r) => [r.payee_kind, r.n]));
  // Credit notes reduce revenue and VAT; they never edit the invoice.
  const revenueNet = invoice ? invoice.total_satang - invoice.vat_satang - (invoice.credited_satang - invoice.credited_vat) : 0;
  const directTotal = Object.values(direct).reduce((a, b) => a + b, 0);
  const workforce = comp.EMPLOYEE || 0, providerPayable = comp.PARTNER_PROVIDER || 0, commission = job.marketplace_fee_satang;
  const gross = revenueNet - directTotal - workforce - providerPayable - commission;
  return {
    job_id: jobId, source: job.source, billed: !!invoice, invoice_number: invoice?.number || null,
    revenue: { invoice_total_satang: (invoice?.total_satang || 0) - (invoice?.credited_satang || 0), vat_satang: (invoice?.vat_satang || 0) - (invoice?.credited_vat || 0), credited_satang: invoice?.credited_satang || 0, net_revenue_satang: revenueNet },
    direct_costs: { by_category: direct, total_satang: directTotal },
    workforce_cost_satang: workforce, provider_payable_satang: providerPayable, marketplace_commission_satang: commission,
    gross_profit_satang: gross, margin_bp: marginBp(gross, revenueNet),
    receivable_satang: invoice ? invoice.total_satang - invoice.credited_satang - invoice.paid_satang : 0,
  };
}
const csvCell = (v) => {
  if (typeof v === "number") return String(v); // Server-computed amounts and margins remain numeric, including losses.
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
async function summary(db, ctx, from, to, branches = null) {
  const jobs = (
    await db.query(
      `SELECT DISTINCT d.job_id FROM documents d JOIN tenants t ON t.id=d.tenant_id WHERE d.tenant_id=$1 AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID' AND d.job_id IS NOT NULL
         AND (d.issued_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3
         AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs bj WHERE bj.tenant_id=d.tenant_id AND bj.id=d.job_id AND bj.branch_id=ANY($4)
           AND (NOT (bj.snapshot ? 'project') OR NOT EXISTS (SELECT 1 FROM jobs v WHERE v.tenant_id=bj.tenant_id
            AND v.booking_series_id=bj.booking_series_id AND (v.branch_id IS NULL OR NOT (v.branch_id=ANY($4)))))))`,
      [ctx.tenant_id, from, to, branches],
    )
  ).rows.map((r) => r.job_id);
  const rows = [];
  for (const id of jobs) rows.push(await jobProfit(db, ctx.tenant_id, id));
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
  const cash = (
    await db.query(
      `SELECT COALESCE(sum(CASE kind WHEN 'PAYMENT' THEN amount_satang ELSE -amount_satang END),0)::int AS n FROM payments p JOIN tenants t ON t.id=p.tenant_id
        WHERE p.tenant_id=$1 AND (p.received_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3
          AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM documents pd JOIN jobs bj ON bj.tenant_id=pd.tenant_id AND bj.id=pd.job_id WHERE pd.tenant_id=p.tenant_id AND pd.id=p.invoice_id AND bj.branch_id=ANY($4)
            AND (NOT (bj.snapshot ? 'project') OR NOT EXISTS (SELECT 1 FROM jobs v WHERE v.tenant_id=bj.tenant_id
              AND v.booking_series_id=bj.booking_series_id AND (v.branch_id IS NULL OR NOT (v.branch_id=ANY($4)))))))`,
      [ctx.tenant_id, from, to, branches],
    )
  ).rows[0].n;
  const unallocated = (
    await db.query("SELECT COALESCE(sum(CASE kind WHEN 'RECORD' THEN amount_satang ELSE -amount_satang END),0)::int AS n FROM compensation_records WHERE tenant_id=$1 AND job_id IS NULL AND incurred_on BETWEEN $2 AND $3", [ctx.tenant_id, from, to])
  ).rows[0].n;
  const net = sum((r) => r.revenue.net_revenue_satang), gross = sum((r) => r.gross_profit_satang);
  return {
    from, to, jobs: rows,
    totals: {
      invoiced_total_satang: sum((r) => r.revenue.invoice_total_satang), vat_satang: sum((r) => r.revenue.vat_satang), net_revenue_satang: net,
      direct_costs_satang: sum((r) => r.direct_costs.total_satang), workforce_cost_satang: sum((r) => r.workforce_cost_satang), provider_payable_satang: sum((r) => r.provider_payable_satang),
      marketplace_commission_satang: sum((r) => r.marketplace_commission_satang), gross_profit_satang: gross, margin_bp: marginBp(gross, net),
      receivable_satang: sum((r) => r.receivable_satang), cash_received_net_satang: cash, unallocated_workforce_cost_satang: branches ? 0 : unallocated,
    },
  };
}
// Check the current assignment before returning even a previously stored idempotent response.
async function checkJob(db, ctx, job, scope) {
  if (!(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2 AND ($3::uuid[] IS NULL OR branch_id=ANY($3))",
    [ctx.tenant_id, job, scope])).rowCount) fail(404, "NOT_FOUND");
}
// Individual details also require access to the payee. A job's aggregate costs must
// still include historical labour when the technician moves to another branch.
const payrollScope = `($2::uuid[] IS NULL OR (t.branch_id=ANY($2) AND EXISTS
  (SELECT 1 FROM jobs j WHERE j.tenant_id=r.tenant_id AND j.id=r.job_id AND j.branch_id=ANY($2))))`;
const payrollRows = `FROM compensation_records r JOIN technicians t ON t.tenant_id=r.tenant_id AND t.id=r.technician_id
  WHERE r.tenant_id=$1 AND ${payrollScope}`;
function installCosts(route) {
  // Default period ends on the tenant's local today (it used the UTC date, which dropped the morning's invoices in Asia/Bangkok).
  const periodOf = (q, today) => {
    const to = q.to ? date(q.to) : today;
    const from = q.from ? date(q.from) : new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
    if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) fail(400, "INVALID_PERIOD");
    return { from, to };
  };
  route("post", "/api/job-costs", finance, async (db, req, ctx) => {
    const job = uuid(req.body.job_id);
    await checkJob(db, ctx, job, await branchScope(db, ctx));
    return idempotent(db, req, ctx, async () => {
      const b = req.body;
      if (!CATEGORIES.includes(b.category)) fail(400, "INVALID_CATEGORY");
      const r = await db.query(
        "INSERT INTO job_costs(tenant_id,job_id,category,description,amount_satang,incurred_on,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
        [ctx.tenant_id, job, b.category, text(b.description, 300), integer(b.amount_satang, 1, MAX), date(b.incurred_on), ctx.user_id],
      );
      await audit(db, ctx, "job_cost.recorded", r.rows[0].id, { job_id: job, category: b.category, amount_satang: b.amount_satang });
      return r.rows[0];
    });
  });
  route("post", "/api/job-costs/:id/reverse", finance, async (db, req, ctx) => {
    const o = (await db.query("SELECT * FROM job_costs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!o) fail(404, "NOT_FOUND");
    await checkJob(db, ctx, o.job_id, await branchScope(db, ctx));
    return idempotent(db, req, ctx, async () => {
      const r = await db.query(
        "INSERT INTO job_costs(tenant_id,job_id,category,kind,description,amount_satang,reverses_id,reason,incurred_on,recorded_by) VALUES($1,$2,$3,'REVERSAL',$4,$5,$6,$7,CURRENT_DATE,$8) RETURNING *",
        [ctx.tenant_id, o.job_id, o.category, `ยกเลิก: ${o.description}`.slice(0, 300), integer(req.body.amount_satang, 1, MAX), o.id, text(req.body.reason, 500), ctx.user_id],
      );
      await audit(db, ctx, "job_cost.reversed", r.rows[0].id, { reverses: o.id, amount_satang: req.body.amount_satang });
      return r.rows[0];
    });
  });
  route("get", "/api/job-costs", finance, async (db, req, ctx) => {
    const jobId = uuid(req.query.job_id);
    // Object-level contract: a job outside this tenant is 404, not an empty 200.
    await checkJob(db, ctx, jobId, await branchScope(db, ctx));
    return (await db.query("SELECT * FROM job_costs WHERE tenant_id=$1 AND job_id=$2 ORDER BY created_at", [ctx.tenant_id, jobId])).rows;
  });
  // Compensation is a manual record. The system neither computes wages nor deducts them from anyone.
  route("post", "/api/compensation-records", finance, async (db, req, ctx) => {
    const b = req.body, scope = await branchScope(db, ctx);
    const job = b.job_id ? uuid(b.job_id) : null;
    if (scope && !job) fail(403, "BRANCH_SCOPE_FORBIDDEN");
    if (job) await checkJob(db, ctx, job, scope);
    const tech = (await db.query("SELECT employment_type FROM technicians WHERE tenant_id=$1 AND id=$2 AND ($3::uuid[] IS NULL OR branch_id=ANY($3))",
      [ctx.tenant_id, uuid(b.technician_id), scope])).rows[0];
    if (!tech) fail(404, "NOT_FOUND");
    return idempotent(db, req, ctx, async () => {
      if (!["EMPLOYEE", "PARTNER_PROVIDER"].includes(b.payee_kind) || !BASES.includes(b.basis)) fail(400, "INVALID_COMPENSATION");
      if ((b.payee_kind === "PARTNER_PROVIDER") !== (tech.employment_type === "partner")) fail(409, "PAYEE_KIND_MISMATCH");
      const r = await db.query(
        "INSERT INTO compensation_records(tenant_id,job_id,technician_id,payee_kind,basis,amount_satang,note,incurred_on,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
        [ctx.tenant_id, job, b.technician_id, b.payee_kind, b.basis, integer(b.amount_satang, 1, MAX), opt(b.note, 500), date(b.incurred_on), ctx.user_id],
      );
      await audit(db, ctx, "compensation.recorded", r.rows[0].id, { payee_kind: b.payee_kind, amount_satang: b.amount_satang });
      return r.rows[0];
    });
  });
  route("post", "/api/compensation-records/:id/reverse", finance, async (db, req, ctx) => {
    const o = (await db.query(`SELECT r.* ${payrollRows} AND r.id=$3`, [ctx.tenant_id, await branchScope(db, ctx), uuid(req.params.id)])).rows[0];
    if (!o) fail(404, "NOT_FOUND");
    return idempotent(db, req, ctx, async () => {
      const r = await db.query(
        "INSERT INTO compensation_records(tenant_id,job_id,technician_id,payee_kind,basis,kind,amount_satang,reverses_id,reason,incurred_on,recorded_by) VALUES($1,$2,$3,$4,$5,'REVERSAL',$6,$7,$8,$9,$10) RETURNING *",
        [ctx.tenant_id, o.job_id, o.technician_id, o.payee_kind, o.basis, integer(req.body.amount_satang, 1, MAX), o.id, text(req.body.reason, 500), await tenantToday(db, ctx), ctx.user_id],
      );
      await audit(db, ctx, "compensation.reversed", r.rows[0].id, { reverses: o.id, amount_satang: req.body.amount_satang });
      return r.rows[0];
    });
  });
  // Minimum data needed to record compensation: id, display name and employment type of this tenant's technicians (no contact data, no schedule, no other workforce fields).
  route("get", "/api/compensation-records/payees", finance, async (db, req, ctx) =>
    (await db.query("SELECT t.id,u.name,t.employment_type FROM technicians t JOIN users u ON u.id=t.id WHERE t.tenant_id=$1 AND ($2::uuid[] IS NULL OR t.branch_id=ANY($2)) ORDER BY u.name", [ctx.tenant_id, await branchScope(db, ctx)])).rows,
  );
  route("get", "/api/compensation-records", finance, async (db, req, ctx) =>
    (await db.query(`SELECT r.*,r.incurred_on::text AS incurred_on ${payrollRows} AND ($3::uuid IS NULL OR r.job_id=$3) AND ($4::uuid IS NULL OR r.technician_id=$4)
      ORDER BY r.created_at DESC,r.id LIMIT 200`, [ctx.tenant_id, await branchScope(db, ctx), req.query.job_id ? uuid(req.query.job_id) : null, req.query.technician_id ? uuid(req.query.technician_id) : null])).rows,
  );
  // Accountants cannot access /jobs. Supply only financial identifiers, never contacts or site information.
  route("get", "/api/compensation-records/jobs", finance, async (db, req, ctx) => {
    const scope = await branchScope(db, ctx);
    const jobs = (await db.query(`SELECT j.id,j.start_at,d.number AS invoice FROM jobs j LEFT JOIN documents d ON
      d.tenant_id=j.tenant_id AND d.job_id=j.id AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID'
      WHERE j.tenant_id=$1 AND ($2::uuid[] IS NULL OR j.branch_id=ANY($2)) AND j.state NOT IN ('CANCELLED','REQUESTED')
      ORDER BY j.start_at DESC,j.id LIMIT 200`, [ctx.tenant_id, scope])).rows;
    return { branch_scoped: !!scope, jobs };
  });
  route("get", "/api/finance/jobs/:id/profit", finance, async (db, req, ctx) => {
    const id = uuid(req.params.id), branches = await branchScope(db, ctx);
    if (branches && !(await db.query(
      `SELECT 1 FROM jobs j WHERE tenant_id=$1 AND id=$2 AND branch_id=ANY($3::uuid[])
         AND (NOT (j.snapshot ? 'project') OR NOT EXISTS (SELECT 1 FROM jobs v WHERE v.tenant_id=j.tenant_id
          AND v.booking_series_id=j.booking_series_id AND (v.branch_id IS NULL OR NOT (v.branch_id=ANY($3)))))`, [ctx.tenant_id, id, branches],
    )).rowCount) fail(404, "NOT_FOUND");
    return jobProfit(db, ctx.tenant_id, id);
  });
  // FINDFIX-SYS02-PRODUCT-EXPERIENCE-001: these two routes are reachable on "finance" (Free keeps its basic income summary), but cost and profit
  // figures belong to "profitability". Without it the response carries income only (revenue, VAT, credit, receivable, cash) and says so.
  const tenantToday = async (db, ctx) => (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].d;
  const incomeOnly = (s) => ({
    from: s.from, to: s.to, profit_locked: true,
    jobs: s.jobs.map((r) => ({ job_id: r.job_id, source: r.source, billed: r.billed, invoice_number: r.invoice_number, revenue: r.revenue, receivable_satang: r.receivable_satang })),
    totals: { invoiced_total_satang: s.totals.invoiced_total_satang, vat_satang: s.totals.vat_satang, net_revenue_satang: s.totals.net_revenue_satang, receivable_satang: s.totals.receivable_satang, cash_received_net_satang: s.totals.cash_received_net_satang },
  });
  const profitable = async (db, ctx) => featureOn(await entitlements(db, ctx), "profitability");
  route("get", "/api/compensation-records/summary", finance, async (db, req, ctx) => {
    if (!(await profitable(db, ctx))) fail(402, "PLAN_FEATURE_REQUIRED");
    const today = await tenantToday(db, ctx);
    const { from, to } = periodOf({ from: today.slice(0, 8) + "01", ...req.query }, today);
    const scope = await branchScope(db, ctx);
    const groups = (await db.query(`SELECT r.technician_id,r.payee_kind,r.basis,count(*)::int AS entries,
      sum(CASE WHEN r.kind='RECORD' THEN r.amount_satang ELSE 0 END) AS recorded,
      sum(CASE WHEN r.kind='REVERSAL' THEN r.amount_satang ELSE 0 END) AS reversed
      ${payrollRows} AND r.incurred_on BETWEEN $3 AND $4
      GROUP BY r.technician_id,r.payee_kind,r.basis ORDER BY r.payee_kind,r.technician_id,r.basis`,
    [ctx.tenant_id, scope, from, to])).rows;
    const people = new Map(), totals = { EMPLOYEE: 0, PARTNER_PROVIDER: 0 };
    const safe = n => { if (!Number.isSafeInteger(n)) fail(422, "AMOUNT_OUT_OF_RANGE"); return n; };
    for (const g of groups) {
      const key = g.technician_id + g.payee_kind;
      const person = people.get(key) || { technician_id: g.technician_id, payee_kind: g.payee_kind, entries: 0,
        recorded_satang: 0, reversed_satang: 0, net_satang: 0, by_basis: {} };
      const recorded = safe(Number(g.recorded)), reversed = safe(Number(g.reversed));
      person.entries += g.entries;
      person.recorded_satang = safe(person.recorded_satang + recorded);
      person.reversed_satang = safe(person.reversed_satang + reversed);
      person.net_satang = person.recorded_satang - person.reversed_satang;
      person.by_basis[g.basis] = recorded - reversed;
      totals[g.payee_kind] = safe(totals[g.payee_kind] + (recorded - reversed));
      people.set(key, person);
    }
    return { from, to, branch_scoped: !!scope, totals, people: [...people.values()] };
  });
  route("get", "/api/finance/summary", finance, async (db, req, ctx) => {
    const { from, to } = periodOf(req.query, await tenantToday(db, ctx));
    const s = await summary(db, ctx, from, to, await branchScope(db, ctx));
    return (await profitable(db, ctx)) ? { ...s, profit_locked: false } : incomeOnly(s);
  });
  route("get", "/api/finance/export", finance, async (db, req, ctx) => {
    const { from, to } = periodOf(req.query, await tenantToday(db, ctx));
    const s = await summary(db, ctx, from, to, await branchScope(db, ctx));
    const full = await profitable(db, ctx);
    const header = full
      ? ["job_id", "source", "invoice", "net_revenue_satang", "vat_satang", "direct_costs_satang", "workforce_cost_satang", "provider_payable_satang", "marketplace_commission_satang", "gross_profit_satang", "margin_bp", "receivable_satang"]
      : ["job_id", "source", "invoice", "net_revenue_satang", "vat_satang", "receivable_satang"];
    const lines = [header.join(",")].concat(
      s.jobs.map((r) => (full
        ? [r.job_id, r.source, r.invoice_number, r.revenue.net_revenue_satang, r.revenue.vat_satang, r.direct_costs.total_satang, r.workforce_cost_satang, r.provider_payable_satang, r.marketplace_commission_satang, r.gross_profit_satang, r.margin_bp, r.receivable_satang]
        : [r.job_id, r.source, r.invoice_number, r.revenue.net_revenue_satang, r.revenue.vat_satang, r.receivable_satang]).map(csvCell).join(",")),
    );
    await audit(db, ctx, "finance.exported", ctx.tenant_id, { from, to, rows: s.jobs.length, profit: full });
    return { filename: `findfix-finance-${from}_${to}.csv`, csv: lines.join("\r\n") + "\r\n", totals: full ? s.totals : incomeOnly(s).totals, profit_locked: !full };
  });
}
module.exports = { installCosts, summary, jobProfit, csvCell, marginBp };
