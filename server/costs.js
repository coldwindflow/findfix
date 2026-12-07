"use strict";
// M02 Phase F: job expenses, manual compensation records, job profitability, period summaries and exports.
// Separates four things that are never netted silently: customer receivables, provider payables, internal workforce cost and marketplace commission.
const { fail, text, integer, uuid, audit } = require("./lib");
const { idempotent } = require("./jobs");
const { entitlements, featureOn } = require("./subscription");
const { branchScope } = require("./branches");

const finance = ["owner", "admin", "accountant"];
const CATEGORIES = ["MATERIAL", "PART", "TRAVEL", "OTHER"];
const BASES = ["PER_JOB", "HOURLY", "SALARY_ALLOCATION", "AGREED_AMOUNT", "OTHER"];
const MAX = 2147483647;
const opt = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
const date = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v))) fail(400, "INVALID_DATE");
  return v;
};
const marginBp = (gross, net) => (net > 0 ? Math.round((gross * 10000) / net) : null);

// All figures for one job, in integer satang. Revenue is the live invoice only (no estimate for unbilled jobs).
async function jobProfit(db, tenantId, jobId) {
  const job = (await db.query("SELECT id,price_satang,marketplace_fee_satang,source FROM jobs WHERE tenant_id=$1 AND id=$2", [tenantId, jobId])).rows[0];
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
  for (const r of (await db.query("SELECT category,sum(CASE kind WHEN 'COST' THEN amount_satang ELSE -amount_satang END)::int AS n FROM job_costs WHERE tenant_id=$1 AND job_id=$2 GROUP BY category", [tenantId, jobId])).rows) direct[r.category] = r.n;
  const comp = Object.fromEntries((await db.query("SELECT payee_kind,sum(CASE kind WHEN 'RECORD' THEN amount_satang ELSE -amount_satang END)::int AS n FROM compensation_records WHERE tenant_id=$1 AND job_id=$2 GROUP BY payee_kind", [tenantId, jobId])).rows.map((r) => [r.payee_kind, r.n]));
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
         AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs bj WHERE bj.tenant_id=d.tenant_id AND bj.id=d.job_id AND bj.branch_id=ANY($4)))`,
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
          AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM documents pd JOIN jobs bj ON bj.tenant_id=pd.tenant_id AND bj.id=pd.job_id WHERE pd.tenant_id=p.tenant_id AND pd.id=p.invoice_id AND bj.branch_id=ANY($4)))`,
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
function installCosts(route) {
  // Default period ends on the tenant's local today (it used the UTC date, which dropped the morning's invoices in Asia/Bangkok).
  const periodOf = (q, today) => {
    const to = q.to ? date(q.to) : today;
    const from = q.from ? date(q.from) : new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
    if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) fail(400, "INVALID_PERIOD");
    return { from, to };
  };
  route("post", "/api/job-costs", finance, async (db, req, ctx) =>
    idempotent(db, req, ctx, async () => {
      const b = req.body;
      if (!CATEGORIES.includes(b.category)) fail(400, "INVALID_CATEGORY");
      const job = uuid(b.job_id);
      if (!(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, job])).rowCount) fail(404, "NOT_FOUND");
      const r = await db.query(
        "INSERT INTO job_costs(tenant_id,job_id,category,description,amount_satang,incurred_on,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
        [ctx.tenant_id, job, b.category, text(b.description, 300), integer(b.amount_satang, 1, MAX), date(b.incurred_on), ctx.user_id],
      );
      await audit(db, ctx, "job_cost.recorded", r.rows[0].id, { job_id: job, category: b.category, amount_satang: b.amount_satang });
      return r.rows[0];
    }),
  );
  route("post", "/api/job-costs/:id/reverse", finance, async (db, req, ctx) =>
    idempotent(db, req, ctx, async () => {
      const o = (await db.query("SELECT * FROM job_costs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!o) fail(404, "NOT_FOUND");
      const r = await db.query(
        "INSERT INTO job_costs(tenant_id,job_id,category,kind,description,amount_satang,reverses_id,reason,incurred_on,recorded_by) VALUES($1,$2,$3,'REVERSAL',$4,$5,$6,$7,CURRENT_DATE,$8) RETURNING *",
        [ctx.tenant_id, o.job_id, o.category, `ยกเลิก: ${o.description}`.slice(0, 300), integer(req.body.amount_satang, 1, MAX), o.id, text(req.body.reason, 500), ctx.user_id],
      );
      await audit(db, ctx, "job_cost.reversed", r.rows[0].id, { reverses: o.id, amount_satang: req.body.amount_satang });
      return r.rows[0];
    }),
  );
  route("get", "/api/job-costs", finance, async (db, req, ctx) => {
    const jobId = uuid(req.query.job_id);
    // Object-level contract: a job outside this tenant is 404, not an empty 200.
    if (!(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, jobId])).rowCount) fail(404, "NOT_FOUND");
    return (await db.query("SELECT * FROM job_costs WHERE tenant_id=$1 AND job_id=$2 ORDER BY created_at", [ctx.tenant_id, jobId])).rows;
  });
  // Compensation is a manual record. The system neither computes wages nor deducts them from anyone.
  route("post", "/api/compensation-records", finance, async (db, req, ctx) =>
    idempotent(db, req, ctx, async () => {
      const b = req.body;
      if (!["EMPLOYEE", "PARTNER_PROVIDER"].includes(b.payee_kind) || !BASES.includes(b.basis)) fail(400, "INVALID_COMPENSATION");
      const tech = (await db.query("SELECT employment_type FROM technicians WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(b.technician_id)])).rows[0];
      if (!tech) fail(404, "NOT_FOUND");
      if ((b.payee_kind === "PARTNER_PROVIDER") !== (tech.employment_type === "partner")) fail(409, "PAYEE_KIND_MISMATCH");
      const job = b.job_id ? uuid(b.job_id) : null;
      const r = await db.query(
        "INSERT INTO compensation_records(tenant_id,job_id,technician_id,payee_kind,basis,amount_satang,note,incurred_on,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
        [ctx.tenant_id, job, b.technician_id, b.payee_kind, b.basis, integer(b.amount_satang, 1, MAX), opt(b.note, 500), date(b.incurred_on), ctx.user_id],
      );
      await audit(db, ctx, "compensation.recorded", r.rows[0].id, { payee_kind: b.payee_kind, amount_satang: b.amount_satang });
      return r.rows[0];
    }),
  );
  route("post", "/api/compensation-records/:id/reverse", finance, async (db, req, ctx) =>
    idempotent(db, req, ctx, async () => {
      const o = (await db.query("SELECT * FROM compensation_records WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!o) fail(404, "NOT_FOUND");
      const r = await db.query(
        "INSERT INTO compensation_records(tenant_id,job_id,technician_id,payee_kind,basis,kind,amount_satang,reverses_id,reason,incurred_on,recorded_by) VALUES($1,$2,$3,$4,$5,'REVERSAL',$6,$7,$8,CURRENT_DATE,$9) RETURNING *",
        [ctx.tenant_id, o.job_id, o.technician_id, o.payee_kind, o.basis, integer(req.body.amount_satang, 1, MAX), o.id, text(req.body.reason, 500), ctx.user_id],
      );
      await audit(db, ctx, "compensation.reversed", r.rows[0].id, { reverses: o.id, amount_satang: req.body.amount_satang });
      return r.rows[0];
    }),
  );
  // Minimum data needed to record compensation: id, display name and employment type of this tenant's technicians (no contact data, no schedule, no other workforce fields).
  route("get", "/api/compensation-records/payees", finance, async (db, req, ctx) =>
    (await db.query("SELECT t.id,u.name,t.employment_type FROM technicians t JOIN users u ON u.id=t.id WHERE t.tenant_id=$1 ORDER BY u.name", [ctx.tenant_id])).rows,
  );
  route("get", "/api/compensation-records", finance, async (db, req, ctx) =>
    (await db.query("SELECT * FROM compensation_records WHERE tenant_id=$1 AND ($2::uuid IS NULL OR job_id=$2) AND ($3::uuid IS NULL OR technician_id=$3) ORDER BY created_at DESC LIMIT 200", [ctx.tenant_id, req.query.job_id ? uuid(req.query.job_id) : null, req.query.technician_id ? uuid(req.query.technician_id) : null])).rows,
  );
  route("get", "/api/finance/jobs/:id/profit", finance, async (db, req, ctx) => {
    const id = uuid(req.params.id), branches = await branchScope(db, ctx);
    if (branches && !(await db.query(
      "SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2 AND branch_id=ANY($3::uuid[])", [ctx.tenant_id, id, branches],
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
