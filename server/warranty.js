"use strict";
// M02 Phase G: warranty policies, issuance after an accepted job, service requests, adjustments and customer/asset history.
// Extends jobs/work_evidence; a warranty request is handled by staff and may link an ordinary revisit job (no separate claims engine).
const { fail, text, integer, uuid, audit } = require("./lib");
const { idempotent } = require("./jobs");
const notify = require("./notify");
const { branchScope } = require("./branches");

async function historySchedules(db, ctx, customerId, assetId, scope) {
  const { featureOn, entitlements } = require("./subscription");
  if (!featureOn(await entitlements(db, ctx), "retention")) return [];
  return (await db.query(
    `SELECT s.id,s.service_id,sv.name AS service_name,a.name AS asset_name,s.status,s.interval_days,
       s.last_service_on::text AS last_service_on,s.next_due_on::text AS next_due_on
     FROM service_schedules s JOIN services sv ON sv.tenant_id=s.tenant_id AND sv.id=s.service_id
     LEFT JOIN assets a ON a.tenant_id=s.tenant_id AND a.id=s.asset_id
     WHERE s.tenant_id=$1 AND s.customer_id=$2 AND ($3::uuid IS NULL OR s.asset_id=$3)
       AND ($4::uuid[] IS NULL OR EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=s.tenant_id AND j.id=s.source_job_id AND j.branch_id=ANY($4)))
     ORDER BY s.next_due_on,s.id`, [ctx.tenant_id, customerId, assetId, scope])).rows;
}

const staff = ["owner", "admin", "dispatcher"];
const readers = [...staff, "accountant"];
const opt = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));

async function logEvent(db, ctx, warrantyId, action, detail = {}, requestId = null) {
  await db.query("INSERT INTO warranty_events(tenant_id,warranty_id,request_id,actor_id,action,detail) VALUES($1,$2,$3,$4,$5,$6)", [ctx.tenant_id, warrantyId, requestId, ctx.user_id, action, detail]);
}
// Called inside the transaction that accepts a job. One warranty per (job, service); a retry or a second approval is a no-op.
async function issueForJob(db, ctx, job) {
  const lines = (job.snapshot?.lines || []).filter((l) => l.service_id);
  for (const line of lines) {
    const policy = (await db.query("SELECT * FROM warranty_policies WHERE tenant_id=$1 AND service_id=$2 AND active", [ctx.tenant_id, line.service_id])).rows[0];
    if (!policy) continue;
    await db.query("SAVEPOINT warranty_issue");
    try {
      const r = await db.query(
        `INSERT INTO warranties(tenant_id,job_id,service_id,customer_id,asset_id,policy_version,period_days,coverage,exclusions,service_name,responsible_technician_id,starts_on,expires_on,issued_by)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,d,d+$7::int,$12 FROM (SELECT (now() AT TIME ZONE t.timezone)::date AS d FROM tenants t WHERE t.id=$1) x RETURNING id,expires_on::text AS expires_on`,
        [ctx.tenant_id, job.id, line.service_id, job.customer_id, line.asset_id || null, policy.version, policy.period_days, policy.coverage, policy.exclusions, String(line.name).slice(0, 200), job.technician_id, ctx.user_id],
      );
      await db.query("RELEASE SAVEPOINT warranty_issue");
      const w = r.rows[0];
      await logEvent(db, ctx, w.id, "warranty.issued", { job_id: job.id, policy_version: policy.version, period_days: policy.period_days });
      await notify.enqueue(db, ctx, {
        type: "warranty.issued", job: { id: w.id, customer_id: job.customer_id, customer_user: job.customer_user, email: job.email, phone: job.phone, technician_id: null },
        vars: { customer_name: job.customer_name, tenant_name: job.tenant_name, service: String(line.name), warranty_until: new Intl.DateTimeFormat("th-TH", { timeZone: job.timezone, dateStyle: "medium" }).format(new Date(w.expires_on + "T12:00:00Z")), tracking_url: "" },
        key: `warranty.issued:${w.id}`,
      });
    } catch (e) {
      await db.query("ROLLBACK TO SAVEPOINT warranty_issue");
      if (e.code !== "23505") throw e;
    }
  }
}
const localToday = async (db, tenantId) => (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [tenantId])).rows[0].d;
async function warrantyFor(db, ctx, id) {
  const w = (await db.query("SELECT w.*,w.starts_on::text AS starts_text,w.expires_on::text AS expires_text FROM warranties w WHERE w.tenant_id=$1 AND w.id=$2 AND ($3::uuid[] IS NULL OR EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($3)))", [ctx.tenant_id, uuid(id), await branchScope(db, ctx)])).rows[0];
  if (!w) fail(404, "NOT_FOUND");
  return w;
}
const shape = (w, today) => ({ id: w.id, job_id: w.job_id, service_id: w.service_id, service_name: w.service_name, customer_id: w.customer_id, asset_id: w.asset_id, coverage: w.coverage, exclusions: w.exclusions, period_days: w.period_days, policy_version: w.policy_version, starts_on: w.starts_text ?? w.starts_on, expires_on: w.expires_text ?? w.expires_on, status: w.status, in_force: w.status === "ACTIVE" && (w.expires_text ?? w.expires_on) >= today, responsible_technician_id: w.responsible_technician_id });

function installWarranty(route) {
  route("get", "/api/warranty-policies", readers, async (db, req, ctx) =>
    (await db.query("SELECT p.service_id,s.name AS service_name,p.period_days,p.coverage,p.exclusions,p.active,p.version FROM warranty_policies p JOIN services s ON s.tenant_id=p.tenant_id AND s.id=p.service_id WHERE p.tenant_id=$1 ORDER BY s.name", [ctx.tenant_id])).rows,
  );
  route("put", "/api/warranty-policies/:serviceId", ["owner", "admin"], async (db, req, ctx) => {
    const b = req.body, service = uuid(req.params.serviceId);
    if (!(await db.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, service])).rowCount) fail(404, "NOT_FOUND");
    if (b.active !== undefined && typeof b.active !== "boolean") fail(400, "INVALID_POLICY");
    const r = await db.query(
      `INSERT INTO warranty_policies(tenant_id,service_id,period_days,coverage,exclusions,active,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT(tenant_id,service_id) DO UPDATE SET period_days=EXCLUDED.period_days,coverage=EXCLUDED.coverage,exclusions=EXCLUDED.exclusions,active=EXCLUDED.active,updated_by=EXCLUDED.updated_by,version=warranty_policies.version+1,updated_at=now()
       RETURNING service_id,period_days,coverage,exclusions,active,version`,
      [ctx.tenant_id, service, integer(b.period_days, 1, 3650), text(b.coverage, 2000), opt(b.exclusions, 2000), b.active !== false, ctx.user_id],
    );
    await audit(db, ctx, "warranty.policy_saved", service, { period_days: b.period_days });
    return r.rows[0];
  });
  route("get", "/api/warranties", [...readers, "customer"], async (db, req, ctx) => {
    const today = await localToday(db, ctx.tenant_id);
    const scope = await branchScope(db, ctx);
    const rows = (await db.query("SELECT w.*,w.starts_on::text AS starts_text,w.expires_on::text AS expires_text FROM warranties w WHERE w.tenant_id=$1 AND ($2::uuid IS NULL OR w.customer_id=$2) AND ($3::uuid IS NULL OR w.job_id=$3) AND ($4::uuid[] IS NULL OR EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($4))) ORDER BY w.issued_at DESC LIMIT 200", [ctx.tenant_id, req.query.customer_id ? uuid(req.query.customer_id) : null, req.query.job_id ? uuid(req.query.job_id) : null, scope])).rows;
    return rows.map((w) => shape(w, today));
  });
  route("get", "/api/warranties/:id", [...readers, "customer"], async (db, req, ctx) => {
    const w = await warrantyFor(db, ctx, req.params.id), today = await localToday(db, ctx.tenant_id);
    const requests = (await db.query("SELECT id,description,status,requested_at,resolution,resolved_at,revisit_job_id FROM warranty_requests WHERE tenant_id=$1 AND warranty_id=$2 ORDER BY requested_at", [ctx.tenant_id, w.id])).rows;
    const events = ctx.role === "customer" ? [] : (await db.query("SELECT seq,at,action,detail,request_id FROM warranty_events WHERE tenant_id=$1 AND warranty_id=$2 ORDER BY seq", [ctx.tenant_id, w.id])).rows;
    return { ...shape(w, today), requests, events };
  });
  route("post", "/api/warranties/:id/adjust", ["owner", "admin"], async (db, req, ctx) => {
    const w = await warrantyFor(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      const reason = text(req.body.reason, 500);
      if (w.status === "VOID") fail(409, "WARRANTY_VOID");
      if (req.body.action === "void") {
        await db.query("UPDATE warranties SET status='VOID' WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, w.id]);
        await logEvent(db, ctx, w.id, "warranty.voided", { reason });
      } else if (req.body.action === "extend") {
        const days = integer(req.body.days, 1, 3650);
        await db.query("UPDATE warranties SET expires_on=expires_on+$3::int WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, w.id, days]);
        await logEvent(db, ctx, w.id, "warranty.extended", { days, reason, from: w.expires_text });
      } else fail(400, "INVALID_ACTION");
      await audit(db, ctx, `warranty.${req.body.action}`, w.id, { reason });
      return shape(await warrantyFor(db, ctx, w.id), await localToday(db, ctx.tenant_id));
    });
  });
  route("post", "/api/warranties/:id/requests", [...staff, "customer"], async (db, req, ctx) => {
    const w = await warrantyFor(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      if (w.status === "VOID") fail(409, "WARRANTY_VOID");
      if (w.expires_text < (await localToday(db, ctx.tenant_id))) fail(409, "WARRANTY_EXPIRED");
      const r = await db.query("INSERT INTO warranty_requests(tenant_id,warranty_id,customer_id,description,requested_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status,requested_at", [ctx.tenant_id, w.id, w.customer_id, text(req.body.description, 2000), ctx.user_id]);
      await logEvent(db, ctx, w.id, ctx.role === "customer" ? "request.opened" : "request.opened_on_behalf", {}, r.rows[0].id);
      await audit(db, ctx, "warranty.request_opened", r.rows[0].id, { warranty_id: w.id });
      return r.rows[0];
    });
  });
  route("get", "/api/warranty-requests", readers, async (db, req, ctx) =>
    (await db.query("SELECT r.id,r.warranty_id,r.description,r.status,r.requested_at,r.resolution,r.revisit_job_id,w.service_name,c.name AS customer_name FROM warranty_requests r JOIN warranties w ON w.tenant_id=r.tenant_id AND w.id=r.warranty_id JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id WHERE r.tenant_id=$1 AND ($2::text IS NULL OR r.status=$2) AND ($3::uuid[] IS NULL OR EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($3))) ORDER BY r.requested_at DESC LIMIT 200", [ctx.tenant_id, req.query.status ? String(req.query.status) : null, await branchScope(db, ctx)])).rows,
  );
  route("patch", "/api/warranty-requests/:id", staff, async (db, req, ctx) => {
    const r = (await db.query("SELECT * FROM warranty_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    const w = await warrantyFor(db, ctx, r.warranty_id);
    return idempotent(db, req, ctx, async () => {
      const b = req.body, note = opt(b.note, 1000);
      const status = b.status ?? r.status;
      if (!["OPEN", "INSPECTING", "APPROVED", "REJECTED", "RESOLVED"].includes(status)) fail(400, "INVALID_STATUS");
      const resolution = ["REJECTED", "RESOLVED"].includes(status) ? text(b.resolution, 2000) : r.resolution;
      let revisit = r.revisit_job_id;
      if (b.revisit_job_id) {
        const job = (await db.query("SELECT customer_id FROM jobs WHERE tenant_id=$1 AND id=$2 AND ($3::uuid[] IS NULL OR branch_id=ANY($3))", [ctx.tenant_id, uuid(b.revisit_job_id), await branchScope(db, ctx)])).rows[0];
        if (!job || job.customer_id !== w.customer_id) fail(409, "REVISIT_JOB_MISMATCH");
        revisit = b.revisit_job_id;
      }
      let evidence = null;
      if (b.evidence_id) {
        if (!(await db.query("SELECT 1 FROM work_evidence WHERE tenant_id=$1 AND id=$2 AND job_id=$3", [ctx.tenant_id, uuid(b.evidence_id), w.job_id])).rowCount) fail(409, "EVIDENCE_NOT_FOUND");
        evidence = b.evidence_id;
      }
      const closing = ["REJECTED", "RESOLVED"].includes(status) && status !== r.status;
      const u = await db.query("UPDATE warranty_requests SET status=$3,resolution=$4,revisit_job_id=$5,resolved_by=CASE WHEN $6 THEN $7::uuid ELSE resolved_by END,resolved_at=CASE WHEN $6 THEN now() ELSE resolved_at END WHERE tenant_id=$1 AND id=$2 RETURNING id,status,resolution,revisit_job_id,resolved_at", [ctx.tenant_id, r.id, status, resolution, revisit, closing, ctx.user_id]);
      await logEvent(db, ctx, r.warranty_id, `request.${status.toLowerCase()}`, { from: r.status, note, evidence_id: evidence, revisit_job_id: revisit }, r.id);
      await audit(db, ctx, "warranty.request_updated", r.id, { from: r.status, to: status });
      return u.rows[0];
    });
  });

  // Service history for a customer (staff or the customer themself) and for one asset.
  const customerHistory = async (db, ctx, customerId) => {
    const today = await localToday(db, ctx.tenant_id);
    const scope = await branchScope(db, ctx);
    const jobs = (await db.query(
      "SELECT j.id,j.state,j.start_at,j.price_satang,j.snapshot ? 'project' AS project_visit,j.source,j.rebook_of,(SELECT string_agg(l->>'name',', ') FROM jsonb_array_elements(j.snapshot->'lines') l) AS services FROM jobs j WHERE j.tenant_id=$1 AND j.customer_id=$2 AND ($3::uuid[] IS NULL OR j.branch_id=ANY($3)) ORDER BY j.start_at DESC LIMIT 100",
      [ctx.tenant_id, customerId, scope])).rows;
    const documents = (await db.query("SELECT id,kind,number,status,total_satang,issued_at FROM documents WHERE tenant_id=$1 AND customer_id=$2 ORDER BY issued_at DESC LIMIT 100", [ctx.tenant_id, customerId])).rows;
    const warranties = (await db.query("SELECT w.*,w.starts_on::text AS starts_text,w.expires_on::text AS expires_text FROM warranties w WHERE w.tenant_id=$1 AND w.customer_id=$2 AND ($3::uuid[] IS NULL OR EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($3))) ORDER BY w.issued_at DESC", [ctx.tenant_id, customerId, scope])).rows.map((w) => shape(w, today));
    const schedules = await historySchedules(db, ctx, customerId, null, scope);
    return { jobs, documents, warranties, schedules };
  };
  route("get", "/api/customers/:id/history", readers, async (db, req, ctx) => {
    const id = uuid(req.params.id);
    // Object-level contract: an id that is not a customer of this tenant is 404, not an empty 200.
    if (!(await db.query("SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    return customerHistory(db, ctx, id);
  });
  route("get", "/api/my/history", ["customer"], async (db, req, ctx) => {
    const c = (await db.query("SELECT id FROM customers WHERE tenant_id=$1 AND user_id=$2", [ctx.tenant_id, ctx.user_id])).rows[0];
    if (!c) fail(409, "CUSTOMER_PROFILE_REQUIRED");
    return customerHistory(db, ctx, c.id);
  });
  route("get", "/api/assets/:id/history", [...readers, "customer"], async (db, req, ctx) => {
    const asset = (await db.query("SELECT a.id,s.customer_id FROM assets a JOIN sites s ON s.tenant_id=a.tenant_id AND s.id=a.site_id WHERE a.tenant_id=$1 AND a.id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!asset) fail(404, "NOT_FOUND");
    if (ctx.role === "customer" && (await db.query("SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2 AND user_id=$3", [ctx.tenant_id, asset.customer_id, ctx.user_id])).rowCount === 0) fail(404, "NOT_FOUND");
    const today = await localToday(db, ctx.tenant_id);
    const scope = await branchScope(db, ctx);
    const jobs = (await db.query(
      "SELECT j.id,j.state,j.start_at,j.price_satang,j.snapshot ? 'project' AS project_visit,j.rebook_of,(SELECT string_agg(l->>'name',', ') FROM jsonb_array_elements(j.snapshot->'lines') l) AS services FROM jobs j WHERE j.tenant_id=$1 AND j.snapshot->'lines' @> $2::jsonb AND ($3::uuid[] IS NULL OR j.branch_id=ANY($3)) ORDER BY j.start_at DESC LIMIT 100",
      [ctx.tenant_id, JSON.stringify([{ asset_id: asset.id }]), scope])).rows;
    const warranties = (await db.query("SELECT w.*,w.starts_on::text AS starts_text,w.expires_on::text AS expires_text FROM warranties w WHERE w.tenant_id=$1 AND w.asset_id=$2 AND ($3::uuid[] IS NULL OR EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($3))) ORDER BY w.issued_at DESC", [ctx.tenant_id, asset.id, scope])).rows.map((w) => shape(w, today));
    const schedules = await historySchedules(db, ctx, asset.customer_id, asset.id, scope);
    return { asset_id: asset.id, jobs, warranties, schedules };
  });
}
module.exports = { installWarranty, issueForJob };
