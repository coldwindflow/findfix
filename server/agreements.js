"use strict";
// M04 Phase B: corporate customers, service agreements, contract pricing, recurring maintenance, SLA tracking, consolidated billing records
// and contract profitability. Reuses CRM, scheduling (createBooking/availabilityFor), finance documents and the M02 profit definition.
// No contract wording is shipped: templates are tenant-written and approved before use. Nothing here moves money.
const { fail, text, integer, uuid, audit } = require("./lib");
const { idempotent, createBooking, availabilityFor } = require("./jobs");
const { calendarLock } = require("./scheduling/core");
const { jobProfit, marginBp } = require("./costs");
const { balanceSql, creditedSql, validTaxId } = require("./finance");

const admins = ["owner", "admin"];
const ops = ["owner", "admin", "dispatcher"];
const readers = ["owner", "admin", "dispatcher", "accountant"];
const fin = ["owner", "admin", "accountant"];
const optText = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
const date = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail(400, "INVALID_DATE");
  return v;
};
const localToday = async (db, tenantId) => (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [tenantId])).rows[0].d;

async function agreementOf(db, ctx, id, { lock = false } = {}) {
  const a = (await db.query(`SELECT * FROM service_agreements WHERE tenant_id=$1 AND id=$2${lock ? " FOR UPDATE" : ""}`, [ctx.tenant_id, uuid(id)])).rows[0];
  if (!a) fail(404, "NOT_FOUND");
  return a;
}
async function nextNumber(db, ctx, kind, prefix) {
  const year = new Date().getUTCFullYear();
  const n = (await db.query("INSERT INTO document_sequences(tenant_id,kind,period,last_value) VALUES($1,$2,$3,1) ON CONFLICT(tenant_id,kind,period) DO UPDATE SET last_value=document_sequences.last_value+1 RETURNING last_value", [ctx.tenant_id, kind, year])).rows[0].last_value;
  return `${prefix}${year}-${String(n).padStart(5, "0")}`;
}
async function expire(db, ctx) {
  await db.query("UPDATE service_agreements a SET status='EXPIRED',version=a.version+1 FROM tenants t WHERE t.id=a.tenant_id AND a.tenant_id=$1 AND a.status IN ('ACTIVE','SUSPENDED') AND a.ends_on<(now() AT TIME ZONE t.timezone)::date", [ctx.tenant_id]);
}
// Used by POST /api/jobs when a staff member books under an agreement.
// `approvedUpToSatang` is passed only by server code that has verified an approved corporate request (never from a request body): the approval, already checked against the
// approver's authority and limits, replaces the requester's own per-booking limit, but only up to the approved estimate.
async function bookingExtra(db, ctx, b, { approvedUpToSatang = null } = {}) {
  if (!ops.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
  const a = await agreementOf(db, ctx, b.agreement_id);
  const today = await localToday(db, ctx.tenant_id);
  if (a.status !== "ACTIVE") fail(409, "AGREEMENT_NOT_ACTIVE");
  const span = (await db.query("SELECT (starts_on<=$3::date AND ends_on>=$3::date) AS ok FROM service_agreements WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, a.id, today])).rows[0];
  if (!span.ok) fail(409, "AGREEMENT_NOT_ACTIVE");
  if (uuid(b.customer_id) !== a.customer_id) fail(409, "AGREEMENT_CUSTOMER_MISMATCH");
  const sites = (await db.query("SELECT site_id FROM agreement_sites WHERE tenant_id=$1 AND agreement_id=$2", [ctx.tenant_id, a.id])).rows;
  if (sites.length && !sites.some((s) => s.site_id === b.site_id)) fail(409, "SITE_NOT_IN_AGREEMENT");
  const prices = new Map((await db.query("SELECT service_id,unit_price_satang FROM agreement_prices WHERE tenant_id=$1 AND agreement_id=$2", [ctx.tenant_id, a.id])).rows.map((r) => [r.service_id, r.unit_price_satang]));
  let rep = null;
  if (b.representative_id) {
    rep = (await db.query("SELECT * FROM customer_representatives WHERE tenant_id=$1 AND id=$2 AND customer_id=$3 AND active", [ctx.tenant_id, uuid(b.representative_id), a.customer_id])).rows[0];
    if (!rep || rep.authority === "VIEW") fail(403, "REPRESENTATIVE_NOT_AUTHORIZED");
  }
  return {
    requirements: "exempt", // contract visits: scope and price come from the agreement, not from the customer booking form
    prices,
    async afterInsert(job) {
      if (approvedUpToSatang !== null && job.price_satang > approvedUpToSatang) fail(403, "REPRESENTATIVE_LIMIT_EXCEEDED");
      if (approvedUpToSatang === null && rep && rep.authority === "REQUEST" && rep.approval_limit_satang !== null && job.price_satang > rep.approval_limit_satang) fail(403, "REPRESENTATIVE_LIMIT_EXCEEDED");
      const sla = a.sla_snapshot || {};
      await db.query(
        `UPDATE jobs SET agreement_id=$3,requested_by_rep=$4,agreement_schedule_id=$5,
           sla_response_due_at=CASE WHEN $6::int IS NULL THEN NULL ELSE (CASE WHEN mode='urgent' THEN now() ELSE start_at END)+$6::int*interval '1 minute' END,
           sla_completion_due_at=CASE WHEN $7::int IS NULL THEN NULL ELSE (CASE WHEN mode='urgent' THEN now() ELSE start_at END)+$7::int*interval '1 minute' END
         WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenant_id, job.id, a.id, rep?.id ?? null, b.agreement_schedule_id ?? null, sla.response_minutes ?? null, sla.completion_minutes ?? null],
      );
    },
  };
}
// Idempotent SLA evaluation from the audit trail (the job lifecycle events are the evidence).
async function scan(db, ctx) {
  await expire(db, ctx);
  const jobs = (await db.query("SELECT j.id,j.agreement_id,j.state,j.sla_response_due_at,j.sla_completion_due_at,a.sla_snapshot FROM jobs j JOIN service_agreements a ON a.tenant_id=j.tenant_id AND a.id=j.agreement_id WHERE j.tenant_id=$1 AND j.state<>'CANCELLED' AND (j.sla_response_due_at IS NOT NULL OR j.sla_completion_due_at IS NOT NULL)", [ctx.tenant_id])).rows;
  let created = 0;
  for (const j of jobs) {
    const ev = (await db.query("SELECT id,action,created_at FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action IN ('job.travel','job.checkin','job.complete') ORDER BY created_at", [ctx.tenant_id, j.id])).rows;
    const first = (...names) => ev.find((e) => names.includes(e.action));
    for (const [kind, due, actual] of [["RESPONSE", j.sla_response_due_at, first("job.travel", "job.checkin")], ["COMPLETION", j.sla_completion_due_at, first("job.complete")]]) {
      if (!due) continue;
      const late = actual ? new Date(actual.created_at) > new Date(due) : new Date() > new Date(due);
      if (!late) continue;
      const evidence = { source: "audit_log", due_at: due, actual_at: actual?.created_at ?? null, audit_id: actual?.id ?? null, job_state: j.state, evaluated_at: new Date().toISOString() };
      const r = await db.query("INSERT INTO sla_breaches(tenant_id,job_id,agreement_id,kind,due_at,actual_at,evidence) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,job_id,kind) DO NOTHING RETURNING id", [ctx.tenant_id, j.id, j.agreement_id, kind, due, actual?.created_at ?? null, evidence]);
      if (r.rowCount) created++;
    }
  }
  // Escalation levels are configured on the policy (snapshotted on the agreement); each level is raised once, automatically, by the system.
  let escalated = 0;
  for (const br of (await db.query("SELECT b.*,a.sla_snapshot FROM sla_breaches b JOIN service_agreements a ON a.tenant_id=b.tenant_id AND a.id=b.agreement_id WHERE b.tenant_id=$1 AND b.status='OPEN'", [ctx.tenant_id])).rows)
    for (const lv of br.sla_snapshot?.escalation || []) {
      if (!(new Date() > new Date(new Date(br.due_at).getTime() + lv.after_minutes * 60000))) continue;
      const r = await db.query("INSERT INTO sla_escalations(tenant_id,breach_id,level,raised_by,note) VALUES($1,$2,$3,NULL,$4) ON CONFLICT(tenant_id,breach_id,level) DO NOTHING RETURNING id", [ctx.tenant_id, br.id, integer(lv.level, 1, 5), String(lv.note || "automatic escalation").slice(0, 500)]);
      if (r.rowCount) escalated++;
    }
  return { evaluated: jobs.length, breaches_created: created, escalations_raised: escalated };
}

function installAgreements(route) {
  // --- corporate customers and authorized representatives ---
  route("get", "/api/corporate-customers", readers, async (db, req, ctx) => (await db.query("SELECT id,name,tax_id,billing_address,phone,email,version FROM customers WHERE tenant_id=$1 AND kind='CORPORATE' ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/corporate-customers", ops, async (db, req, ctx) => {
    const b = req.body;
    if (b.tax_id && !validTaxId(String(b.tax_id))) fail(400, "INVALID_TAX_ID");
    const r = await db.query("INSERT INTO customers(tenant_id,name,phone,email,kind,tax_id,billing_address) VALUES($1,$2,$3,$4,'CORPORATE',$5,$6) RETURNING id,name,tax_id,billing_address,kind", [ctx.tenant_id, text(b.name, 200), optText(b.phone, 50), optText(b.email, 254), b.tax_id ? String(b.tax_id) : null, optText(b.billing_address, 500)]);
    await audit(db, ctx, "corporate.created", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/representatives", readers, async (db, req, ctx) => (await db.query("SELECT * FROM customer_representatives WHERE tenant_id=$1 AND ($2::uuid IS NULL OR customer_id=$2) ORDER BY name", [ctx.tenant_id, req.query.customer_id ? uuid(req.query.customer_id) : null])).rows);
  route("post", "/api/representatives", admins, async (db, req, ctx) => {
    const b = req.body;
    const c = (await db.query("SELECT kind FROM customers WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(b.customer_id)])).rows[0];
    if (!c) fail(404, "NOT_FOUND");
    if (c.kind !== "CORPORATE") fail(409, "NOT_CORPORATE");
    if (!["REQUEST", "APPROVE", "VIEW"].includes(b.authority)) fail(400, "INVALID_AUTHORITY");
    const r = await db.query("INSERT INTO customer_representatives(tenant_id,customer_id,name,email,phone,authority,approval_limit_satang) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *", [ctx.tenant_id, uuid(b.customer_id), text(b.name, 120), b.email ? text(b.email, 254) : null, b.phone ? text(b.phone, 40) : null, b.authority, b.approval_limit_satang === undefined || b.approval_limit_satang === null ? null : integer(b.approval_limit_satang, 0, 2147483647)]);
    await audit(db, ctx, "representative.created", r.rows[0].id);
    return r.rows[0];
  });
  route("post", "/api/representatives/:id/deactivate", admins, async (db, req, ctx) => {
    const r = await db.query("UPDATE customer_representatives SET active=false,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(db, ctx, "representative.deactivated", r.rows[0].id);
    return { deactivated: true };
  });

  // --- agreement templates (tenant-written, approval required; no wording is provided by FindFix) ---
  route("get", "/api/agreement-templates", readers, async (db, req, ctx) => (await db.query("SELECT id,name,status,approved_at,version,created_at,CASE WHEN $2 THEN body END AS body FROM agreement_templates WHERE tenant_id=$1 ORDER BY created_at DESC", [ctx.tenant_id, admins.includes(ctx.role)])).rows);
  route("post", "/api/agreement-templates", admins, async (db, req, ctx) => {
    const r = await db.query("INSERT INTO agreement_templates(tenant_id,name,body,created_by) VALUES($1,$2,$3,$4) RETURNING id,name,status,version", [ctx.tenant_id, text(req.body.name, 120), text(req.body.body, 20000), ctx.user_id]);
    await audit(db, ctx, "agreement_template.created", r.rows[0].id);
    return r.rows[0];
  });
  route("patch", "/api/agreement-templates/:id", admins, async (db, req, ctx) => {
    const r = await db.query("UPDATE agreement_templates SET name=$3,body=$4,version=version+1 WHERE tenant_id=$1 AND id=$2 AND version=$5 RETURNING id,status,version", [ctx.tenant_id, uuid(req.params.id), text(req.body.name, 120), text(req.body.body, 20000), integer(req.body.expected_version, 1, 1e6)]);
    if (!r.rowCount) fail(409, "VERSION_CONFLICT");
    return r.rows[0];
  });
  route("post", "/api/agreement-templates/:id/approve", admins, async (db, req, ctx) => {
    const r = await db.query("UPDATE agreement_templates SET status='APPROVED',approved_by=$3,approved_at=now(),version=version+1 WHERE tenant_id=$1 AND id=$2 AND status='DRAFT' RETURNING id,status", [ctx.tenant_id, uuid(req.params.id), ctx.user_id]);
    if (!r.rowCount) fail(409, "TEMPLATE_NOT_DRAFT");
    await audit(db, ctx, "agreement_template.approved", r.rows[0].id);
    return r.rows[0];
  });
  route("post", "/api/agreement-templates/:id/retire", admins, async (db, req, ctx) => {
    const r = await db.query("UPDATE agreement_templates SET status='RETIRED',version=version+1 WHERE tenant_id=$1 AND id=$2 AND status<>'RETIRED' RETURNING id,status", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return r.rows[0];
  });

  // --- SLA policies ---
  const slaBody = (b) => {
    const escalation = Array.isArray(b.escalation) ? b.escalation.map((e) => ({ level: integer(e.level, 1, 5), after_minutes: integer(e.after_minutes, 0, 129600), note: optText(e.note, 200) })) : [];
    const resp = b.response_minutes ?? null, comp = b.completion_minutes ?? null;
    if (resp === null && comp === null) fail(400, "SLA_TARGET_REQUIRED");
    return { resp: resp === null ? null : integer(resp, 1, 43200), comp: comp === null ? null : integer(comp, 1, 129600), escalation };
  };
  route("get", "/api/sla-policies", readers, async (db, req, ctx) => (await db.query("SELECT * FROM sla_policies WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/sla-policies", admins, async (db, req, ctx) => {
    const s = slaBody(req.body);
    const r = await db.query("INSERT INTO sla_policies(tenant_id,name,response_minutes,completion_minutes,escalation) VALUES($1,$2,$3,$4,$5) RETURNING *", [ctx.tenant_id, text(req.body.name, 120), s.resp, s.comp, JSON.stringify(s.escalation)]);
    await audit(db, ctx, "sla_policy.created", r.rows[0].id);
    return r.rows[0];
  });

  // --- agreements ---
  route("get", "/api/agreements", readers, async (db, req, ctx) => {
    await expire(db, ctx);
    return (await db.query("SELECT a.id,a.number,a.title,a.status,a.customer_id,c.name AS customer_name,a.starts_on::text,a.ends_on::text,a.billing_mode,a.version,(SELECT count(*)::int FROM jobs j WHERE j.tenant_id=a.tenant_id AND j.agreement_id=a.id) AS jobs FROM service_agreements a JOIN customers c ON c.tenant_id=a.tenant_id AND c.id=a.customer_id WHERE a.tenant_id=$1 ORDER BY a.created_at DESC LIMIT 200", [ctx.tenant_id])).rows;
  });
  route("post", "/api/agreements", admins, async (db, req, ctx) => {
    const b = req.body;
    const c = (await db.query("SELECT kind FROM customers WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(b.customer_id)])).rows[0];
    if (!c) fail(404, "NOT_FOUND");
    if (c.kind !== "CORPORATE") fail(409, "NOT_CORPORATE");
    if (!["PER_JOB", "CONSOLIDATED"].includes(b.billing_mode || "PER_JOB")) fail(400, "INVALID_BILLING_MODE");
    const number = await nextNumber(db, ctx, "AGREEMENT", "AG");
    const r = await db.query("INSERT INTO service_agreements(tenant_id,customer_id,number,title,template_id,starts_on,ends_on,sla_policy_id,billing_mode,payment_terms_days,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *",
      [ctx.tenant_id, uuid(b.customer_id), number, text(b.title, 200), b.template_id ? uuid(b.template_id) : null, date(b.starts_on), date(b.ends_on), b.sla_policy_id ? uuid(b.sla_policy_id) : null, b.billing_mode || "PER_JOB", b.payment_terms_days === undefined || b.payment_terms_days === null ? null : integer(b.payment_terms_days, 0, 365), ctx.user_id]);
    await audit(db, ctx, "agreement.created", r.rows[0].id, { number });
    return r.rows[0];
  });
  route("get", "/api/agreements/:id", readers, async (db, req, ctx) => {
    const a = await agreementOf(db, ctx, req.params.id);
    const q = async (sql, args = []) => (await db.query(sql, [ctx.tenant_id, a.id, ...args])).rows;
    return {
      ...a,
      prices: await q("SELECT p.service_id,s.name,p.unit_price_satang FROM agreement_prices p JOIN services s ON s.tenant_id=p.tenant_id AND s.id=p.service_id WHERE p.tenant_id=$1 AND p.agreement_id=$2 ORDER BY s.name"),
      sites: await q("SELECT x.site_id,s.name,s.address FROM agreement_sites x JOIN sites s ON s.tenant_id=x.tenant_id AND s.id=x.site_id WHERE x.tenant_id=$1 AND x.agreement_id=$2"),
      equipment: await q("SELECT x.asset_id,s.name,s.asset_type,s.brand,s.model,s.serial,s.installed_on::text FROM agreement_assets x JOIN assets s ON s.tenant_id=x.tenant_id AND s.id=x.asset_id WHERE x.tenant_id=$1 AND x.agreement_id=$2"),
      schedules: await q("SELECT s.id,s.site_id,s.service_id,sv.name AS service_name,s.asset_id,s.frequency_days,s.next_due_on::text,s.last_job_id,s.active FROM agreement_schedules s JOIN services sv ON sv.tenant_id=s.tenant_id AND sv.id=s.service_id WHERE s.tenant_id=$1 AND s.agreement_id=$2 ORDER BY s.next_due_on"),
      history: await q("SELECT j.id,j.state,j.start_at,j.price_satang,j.site_id,j.technician_id IS NOT NULL AS assigned,j.sla_response_due_at,j.sla_completion_due_at FROM jobs j WHERE j.tenant_id=$1 AND j.agreement_id=$2 ORDER BY j.start_at DESC LIMIT 100"),
    };
  });
  const draftOnly = async (db, ctx, id) => {
    const a = await agreementOf(db, ctx, id, { lock: true });
    if (a.status !== "DRAFT") fail(409, "AGREEMENT_TERMS_FROZEN");
    return a;
  };
  route("put", "/api/agreements/:id/prices", admins, async (db, req, ctx) => {
    const a = await draftOnly(db, ctx, req.params.id);
    if (!Array.isArray(req.body.prices) || req.body.prices.length > 200) fail(400, "INVALID_PRICES");
    await db.query("DELETE FROM agreement_prices WHERE tenant_id=$1 AND agreement_id=$2", [ctx.tenant_id, a.id]);
    for (const p of req.body.prices) await db.query("INSERT INTO agreement_prices(tenant_id,agreement_id,service_id,unit_price_satang) VALUES($1,$2,$3,$4)", [ctx.tenant_id, a.id, uuid(p.service_id), integer(p.unit_price_satang, 0, 2147483647)]);
    await audit(db, ctx, "agreement.prices_set", a.id, { count: req.body.prices.length });
    return { count: req.body.prices.length };
  });
  route("put", "/api/agreements/:id/sites", admins, async (db, req, ctx) => {
    const a = await draftOnly(db, ctx, req.params.id);
    if (!Array.isArray(req.body.site_ids) || req.body.site_ids.length > 500) fail(400, "INVALID_SITES");
    await db.query("DELETE FROM agreement_sites WHERE tenant_id=$1 AND agreement_id=$2", [ctx.tenant_id, a.id]);
    for (const id of req.body.site_ids) {
      if (!(await db.query("SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2 AND customer_id=$3", [ctx.tenant_id, uuid(id), a.customer_id])).rowCount) fail(404, "SITE_NOT_FOUND");
      await db.query("INSERT INTO agreement_sites(tenant_id,agreement_id,site_id) VALUES($1,$2,$3)", [ctx.tenant_id, a.id, id]);
    }
    return { count: req.body.site_ids.length };
  });
  route("put", "/api/agreements/:id/equipment", admins, async (db, req, ctx) => {
    const a = await agreementOf(db, ctx, req.params.id, { lock: true });
    if (!Array.isArray(req.body.asset_ids) || req.body.asset_ids.length > 1000) fail(400, "INVALID_ASSETS");
    await db.query("DELETE FROM agreement_assets WHERE tenant_id=$1 AND agreement_id=$2", [ctx.tenant_id, a.id]);
    for (const id of req.body.asset_ids) {
      if (!(await db.query("SELECT 1 FROM assets x JOIN sites s ON s.tenant_id=x.tenant_id AND s.id=x.site_id WHERE x.tenant_id=$1 AND x.id=$2 AND s.customer_id=$3", [ctx.tenant_id, uuid(id), a.customer_id])).rowCount) fail(404, "ASSET_NOT_FOUND");
      await db.query("INSERT INTO agreement_assets(tenant_id,agreement_id,asset_id) VALUES($1,$2,$3)", [ctx.tenant_id, a.id, id]);
    }
    return { count: req.body.asset_ids.length };
  });
  const transition = (name, from, to, extra = "") =>
    route("post", `/api/agreements/:id/${name}`, admins, async (db, req, ctx) => {
      const a = await agreementOf(db, ctx, req.params.id, { lock: true });
      if (!from.includes(a.status)) fail(409, "AGREEMENT_STATE_INVALID");
      const reason = name === "terminate" ? text(req.body.reason, 500) : null;
      const r = await db.query(`UPDATE service_agreements SET status=$3,version=version+1${name === "activate" ? ",approved_by=$4" : name === "terminate" ? ",terminated_reason=$4" : ""} WHERE tenant_id=$1 AND id=$2 RETURNING id,status,number,approved_at`, name === "activate" ? [ctx.tenant_id, a.id, to, ctx.user_id] : name === "terminate" ? [ctx.tenant_id, a.id, to, reason] : [ctx.tenant_id, a.id, to]);
      await audit(db, ctx, `agreement.${name}`, a.id, reason ? { reason } : {});
      return r.rows[0];
    });
  transition("activate", ["DRAFT"], "ACTIVE");
  transition("suspend", ["ACTIVE"], "SUSPENDED");
  transition("resume", ["SUSPENDED"], "ACTIVE");
  transition("terminate", ["ACTIVE", "SUSPENDED", "DRAFT"], "TERMINATED");

  // --- recurring maintenance schedules (due list and one-step booking through the normal scheduling engine) ---
  route("post", "/api/agreements/:id/schedules", admins, async (db, req, ctx) => {
    const a = await agreementOf(db, ctx, req.params.id);
    const b = req.body;
    if (!(await db.query("SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2 AND customer_id=$3", [ctx.tenant_id, uuid(b.site_id), a.customer_id])).rowCount) fail(404, "SITE_NOT_FOUND");
    const r = await db.query("INSERT INTO agreement_schedules(tenant_id,agreement_id,site_id,service_id,asset_id,frequency_days,next_due_on) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *", [ctx.tenant_id, a.id, b.site_id, uuid(b.service_id), b.asset_id ? uuid(b.asset_id) : null, integer(b.frequency_days, 7, 730), date(b.next_due_on)]);
    await audit(db, ctx, "agreement.schedule_created", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/agreement-schedules/due", readers, async (db, req, ctx) => {
    const within = integer(Number(req.query.days ?? 14), 0, 365);
    return (await db.query("SELECT s.id,s.agreement_id,a.number,a.title,s.site_id,si.name AS site_name,s.service_id,sv.name AS service_name,s.frequency_days,s.next_due_on::text FROM agreement_schedules s JOIN service_agreements a ON a.tenant_id=s.tenant_id AND a.id=s.agreement_id AND a.status='ACTIVE' JOIN sites si ON si.tenant_id=s.tenant_id AND si.id=s.site_id JOIN services sv ON sv.tenant_id=s.tenant_id AND sv.id=s.service_id JOIN tenants t ON t.id=s.tenant_id WHERE s.tenant_id=$1 AND s.active AND s.next_due_on<=(now() AT TIME ZONE t.timezone)::date+$2::int ORDER BY s.next_due_on", [ctx.tenant_id, within])).rows;
  });
  route("post", "/api/agreement-schedules/:id/book", ops, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    return idempotent(db, req, ctx, async () => {
      const s = (await db.query("SELECT *,next_due_on::text AS due_text FROM agreement_schedules WHERE tenant_id=$1 AND id=$2 AND active FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!s) fail(404, "NOT_FOUND");
      const a = await agreementOf(db, ctx, s.agreement_id);
      if (a.status !== "ACTIVE") fail(409, "AGREEMENT_NOT_ACTIVE");
      const items = [{ service_id: s.service_id, quantity: 1, ...(s.asset_id ? { asset_id: s.asset_id } : {}) }];
      const today = await localToday(db, ctx.tenant_id);
      let day = s.due_text;
      if (day < today) day = today;
      let slot = null;
      for (let i = 0; i < 21 && !slot; i++) {
        const d = new Date(Date.parse(day + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
        const av = await availabilityFor(db, ctx, { mode: "scheduled", date: d, items, site_id: s.site_id });
        if (av.slots.length) slot = { date: d, minute: av.slots[0].minute };
      }
      if (!slot) fail(409, "NO_AVAILABILITY");
      const body = { date: slot.date, minute: slot.minute, site_id: s.site_id, customer_id: a.customer_id, items, agreement_id: a.id, agreement_schedule_id: s.id, representative_id: req.body.representative_id, technician_id: req.body.technician_id };
      const job = await createBooking(db, ctx, body, await bookingExtra(db, ctx, body));
      await db.query("UPDATE agreement_schedules SET last_job_id=$3,next_due_on=$4::date+frequency_days,version=version+1 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, s.id, job.id, slot.date]);
      return { job_id: job.id, date: slot.date, minute: slot.minute, price_satang: job.price_satang };
    });
  });

  // --- SLA ---
  route("post", "/api/sla/scan", ops, async (db, req, ctx) => scan(db, ctx));
  route("get", "/api/sla/breaches", readers, async (db, req, ctx) => {
    const rows = (await db.query("SELECT b.*,a.number,a.title,(SELECT json_agg(json_build_object('level',e.level,'raised_at',e.raised_at,'automatic',e.raised_by IS NULL,'note',e.note) ORDER BY e.level) FROM sla_escalations e WHERE e.tenant_id=b.tenant_id AND e.breach_id=b.id) AS escalations FROM sla_breaches b JOIN service_agreements a ON a.tenant_id=b.tenant_id AND a.id=b.agreement_id WHERE b.tenant_id=$1 AND ($2::text IS NULL OR b.status=$2) ORDER BY b.detected_at DESC LIMIT 200", [ctx.tenant_id, req.query.status ? String(req.query.status) : null])).rows;
    return rows;
  });
  route("post", "/api/sla/breaches/:id/acknowledge", ops, async (db, req, ctx) => {
    const r = await db.query("UPDATE sla_breaches SET status=$3,acknowledged_by=$4,acknowledged_at=now(),resolution_note=$5 WHERE tenant_id=$1 AND id=$2 AND status<>'RESOLVED' RETURNING id,status", [ctx.tenant_id, uuid(req.params.id), req.body.resolve === true ? "RESOLVED" : "ACKNOWLEDGED", ctx.user_id, optText(req.body.note, 500)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(db, ctx, "sla.breach_" + r.rows[0].status.toLowerCase(), r.rows[0].id);
    return r.rows[0];
  });
  route("post", "/api/sla/breaches/:id/escalate", ops, async (db, req, ctx) => {
    const r = await db.query("INSERT INTO sla_escalations(tenant_id,breach_id,level,raised_by,note) VALUES($1,$2,$3,$4,$5) RETURNING id,level", [ctx.tenant_id, uuid(req.params.id), integer(req.body.level, 1, 5), ctx.user_id, optText(req.body.note, 500)]);
    await audit(db, ctx, "sla.escalated", req.params.id, { level: r.rows[0].level });
    return r.rows[0];
  });

  // --- consolidated billing records (a statement lists existing invoices; it issues no tax document and moves no money) ---
  route("post", "/api/agreements/:id/statements", fin, async (db, req, ctx) => {
    const a = await agreementOf(db, ctx, req.params.id);
    if (a.billing_mode !== "CONSOLIDATED") fail(409, "AGREEMENT_NOT_CONSOLIDATED");
    const from = date(req.body.period_start), to = date(req.body.period_end);
    if (to < from) fail(400, "INVALID_PERIOD");
    const docs = (await db.query(`SELECT d.id,d.job_id,d.total_satang FROM documents d JOIN jobs j ON j.tenant_id=d.tenant_id AND j.id=d.job_id JOIN tenants t ON t.id=d.tenant_id
      WHERE d.tenant_id=$1 AND j.agreement_id=$2 AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID' AND (d.issued_at AT TIME ZONE t.timezone)::date BETWEEN $3 AND $4
        AND NOT EXISTS(SELECT 1 FROM billing_statement_lines l WHERE l.tenant_id=d.tenant_id AND l.document_id=d.id) ORDER BY d.issued_at FOR UPDATE OF d`, [ctx.tenant_id, a.id, from, to])).rows;
    if (!docs.length) fail(409, "NOTHING_TO_STATE");
    const total = docs.reduce((n, d) => n + d.total_satang, 0);
    const s = (await db.query("INSERT INTO billing_statements(tenant_id,agreement_id,number,period_start,period_end,total_satang,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,number,total_satang", [ctx.tenant_id, a.id, await nextNumber(db, ctx, "STATEMENT", "ST"), from, to, total, ctx.user_id])).rows[0];
    for (const d of docs) await db.query("INSERT INTO billing_statement_lines(tenant_id,statement_id,document_id,job_id,total_satang) VALUES($1,$2,$3,$4,$5)", [ctx.tenant_id, s.id, d.id, d.job_id, d.total_satang]);
    await audit(db, ctx, "statement.issued", s.id, { number: s.number, documents: docs.length });
    return { ...s, total_satang: Number(s.total_satang), documents: docs.length };
  });
  route("get", "/api/agreements/:id/statements", fin, async (db, req, ctx) => {
    const a = await agreementOf(db, ctx, req.params.id);
    const rows = (await db.query(`SELECT s.id,s.number,s.period_start::text,s.period_end::text,s.total_satang::int AS total_satang,s.created_at,
      (SELECT COALESCE(sum(d.total_satang-${creditedSql}-${balanceSql}),0)::int FROM billing_statement_lines l JOIN documents d ON d.tenant_id=l.tenant_id AND d.id=l.document_id WHERE l.tenant_id=s.tenant_id AND l.statement_id=s.id) AS outstanding_satang,
      (SELECT count(*)::int FROM billing_statement_lines l WHERE l.tenant_id=s.tenant_id AND l.statement_id=s.id) AS documents
      FROM billing_statements s WHERE s.tenant_id=$1 AND s.agreement_id=$2 ORDER BY s.created_at DESC`, [ctx.tenant_id, a.id])).rows;
    return rows;
  });

  // --- contract profitability and corporate reporting (money only for finance roles) ---
  route("get", "/api/agreements/:id/profitability", fin, async (db, req, ctx) => {
    const a = await agreementOf(db, ctx, req.params.id);
    const jobs = (await db.query("SELECT id FROM jobs WHERE tenant_id=$1 AND agreement_id=$2 AND state<>'CANCELLED'", [ctx.tenant_id, a.id])).rows;
    const t = { revenue_net_satang: 0, direct_costs_satang: 0, workforce_cost_satang: 0, provider_payable_satang: 0, gross_profit_satang: 0, billed_jobs: 0, jobs: jobs.length, receivable_satang: 0 };
    for (const j of jobs) {
      const p = await jobProfit(db, ctx.tenant_id, j.id);
      if (!p.billed) continue;
      t.billed_jobs++;
      t.revenue_net_satang += p.revenue.net_revenue_satang;
      t.direct_costs_satang += p.direct_costs.total_satang;
      t.workforce_cost_satang += p.workforce_cost_satang;
      t.provider_payable_satang += p.provider_payable_satang;
      t.gross_profit_satang += p.gross_profit_satang;
      t.receivable_satang += p.receivable_satang;
    }
    return { agreement_id: a.id, number: a.number, ...t, margin_bp: marginBp(t.gross_profit_satang, t.revenue_net_satang), definition: "Invoiced jobs only; revenue net of VAT and credit notes; costs from job costs and compensation records (same definition as job profitability)." };
  });
  route("get", "/api/corporate-reports", readers, async (db, req, ctx) => {
    await expire(db, ctx);
    const money = fin.includes(ctx.role);
    const rows = (await db.query(`SELECT c.id AS customer_id,c.name,
      (SELECT count(*)::int FROM service_agreements a WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id AND a.status='ACTIVE') AS active_agreements,
      (SELECT count(*)::int FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.agreement_id IS NOT NULL AND j.state<>'CANCELLED') AS contract_jobs,
      (SELECT count(*)::int FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.agreement_id IS NOT NULL AND j.state IN ('COMPLETION_SUBMITTED','ACCEPTED')) AS completed_jobs,
      (SELECT count(*)::int FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.agreement_id IS NOT NULL AND (j.sla_response_due_at IS NOT NULL OR j.sla_completion_due_at IS NOT NULL) AND j.state<>'CANCELLED') AS sla_jobs,
      (SELECT count(DISTINCT b.job_id)::int FROM sla_breaches b JOIN jobs j ON j.tenant_id=b.tenant_id AND j.id=b.job_id WHERE b.tenant_id=c.tenant_id AND j.customer_id=c.id) AS sla_breached_jobs,
      (SELECT COALESCE(sum(d.total_satang-${creditedSql}),0)::int FROM documents d JOIN jobs j ON j.tenant_id=d.tenant_id AND j.id=d.job_id WHERE d.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.agreement_id IS NOT NULL AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID') AS billed_satang,
      (SELECT COALESCE(sum(d.total_satang-${creditedSql}-${balanceSql}),0)::int FROM documents d JOIN jobs j ON j.tenant_id=d.tenant_id AND j.id=d.job_id WHERE d.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.agreement_id IS NOT NULL AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID') AS outstanding_satang
      FROM customers c WHERE c.tenant_id=$1 AND c.kind='CORPORATE' ORDER BY c.name`, [ctx.tenant_id])).rows;
    return rows.map(({ billed_satang, outstanding_satang, ...r }) => ({ ...r, sla_compliance_bp: r.sla_jobs ? Math.round(((r.sla_jobs - r.sla_breached_jobs) * 10000) / r.sla_jobs) : null, ...(money ? { billed_satang, outstanding_satang } : {}) }));
  });
}
module.exports = { installAgreements, bookingExtra, scan };
