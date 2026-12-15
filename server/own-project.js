"use strict";
// The quotation is the sole price agreement. Calendar visits never accrue individual sales.
const { fail, uuid } = require("./lib");
const { branchScope } = require("./branches");
const { entitlements, featureOn } = require("./subscription");

// The same conditions are used by the picker and by the transaction that pins the price.
const available = `d.job_id IS NULL AND d.vat_mode<>'EXCLUSIVE'
  AND EXISTS (SELECT 1 FROM customers c WHERE c.tenant_id=d.tenant_id AND c.id=d.customer_id
    AND (c.user_id=d.decided_by OR (c.user_id IS NULL AND length(trim(d.decision_note))>=3)))
  AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE t.timezone)::date)
  AND NOT EXISTS (SELECT 1 FROM documents c WHERE c.tenant_id=d.tenant_id AND
    (c.source_quotation_id=d.id AND c.status<>'VOID' OR c.parent_id=d.id AND c.status IN ('ISSUED','APPROVED')))
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=d.tenant_id AND j.visit_number=1 AND j.snapshot ? 'project'
    AND j.snapshot->'project'->>'quote_id' IN (d.id::text,d.parent_id::text))`;

async function choices(db, ctx, customer) {
  return (await db.query(`SELECT d.id,d.number,d.total_satang,d.lines->0->>'description' AS description
    FROM documents d JOIN tenants t ON t.id=d.tenant_id WHERE d.tenant_id=$1 AND d.customer_id=$2 AND d.kind='QUOTATION'
    AND d.status='APPROVED' AND ${available} ORDER BY d.issued_at DESC`, [ctx.tenant_id,uuid(customer)])).rows;
}

async function reserve(db, ctx, customer, quoteId, visits) {
  if (ctx.role !== "owner") fail(403, "ROLE_FORBIDDEN");
  if (!featureOn(await entitlements(db, ctx), "finance")) fail(402, "PLAN_FEATURE_REQUIRED");
  const args = [ctx.tenant_id, uuid(quoteId), customer];
  const q = (await db.query(`SELECT d.id AS quote_id,d.number,d.total_satang FROM documents d JOIN tenants t ON t.id=d.tenant_id
    WHERE d.tenant_id=$1 AND d.id=$2 AND d.customer_id=$3 AND d.kind='QUOTATION' AND d.status='APPROVED'
    AND d.job_id IS NULL AND d.vat_mode<>'EXCLUSIVE' AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE t.timezone)::date)
    FOR UPDATE OF d`, args)).rows[0];
  if (!q) fail(409, "PROJECT_QUOTE_REQUIRED");
  if (!(await choices(db,ctx,customer)).some(row => row.id === q.quote_id)) fail(409, "PROJECT_QUOTE_USED");
  return { ...q, visits: visits.length };
}

async function projectForQuote(db, ctx, quote) {
  return (await db.query(`SELECT * FROM jobs WHERE tenant_id=$1 AND visit_number=1 AND snapshot ? 'project'
    AND snapshot->'project'->>'quote_id' IN ($2,$3)`, [ctx.tenant_id, quote.id, quote.parent_id])).rows[0];
}

async function state(db, ctx, job) {
  const project = job.snapshot.project;
  const visits = (await db.query(`SELECT id,state,branch_id,snapshot->'project'->>'quote_id' AS quote_id FROM jobs
    WHERE tenant_id=$1 AND booking_series_id=$2 ORDER BY visit_number`, [ctx.tenant_id, job.booking_series_id])).rows;
  const branches = await branchScope(db, ctx);
  if (visits.length !== project.visits || visits.some(v => v.quote_id !== project.quote_id || (branches && !branches.includes(v.branch_id)))) fail(404, "NOT_FOUND");
  const partial = visits.some(v => v.state === "CANCELLED");
  const terminal = visits.every(v => ["ACCEPTED","CANCELLED"].includes(v.state));
  const anchor = terminal && visits.filter(v => v.state === "ACCEPTED").at(-1);
  return { partial, anchor: anchor?.id || null };
}

async function mayRevise(db, ctx, quote) {
  const first = await projectForQuote(db, ctx, quote);
  if (!first) return false;
  const { partial, anchor } = await state(db, ctx, first);
  if (!partial || !anchor || quote.id !== first.snapshot.project.quote_id) fail(409, "PROJECT_PRICE_FIXED");
  return true;
}

async function terms(db, ctx, job, lock = false) {
  const { partial, anchor } = await state(db, ctx, job);
  const project = job.snapshot.project;
  const q = anchor && (await db.query(`SELECT * FROM documents WHERE tenant_id=$1 AND customer_id=$2 AND kind='QUOTATION'
    AND status='APPROVED' AND ${partial ? "parent_id" : "id"}=$3 AND job_id IS NULL${lock ? " FOR UPDATE" : ""}`,
    [ctx.tenant_id, job.customer_id, project.quote_id])).rows[0];
  return { anchor, partial, quote: q || null };
}

module.exports = { reserve, choices, projectForQuote, mayRevise, terms };
