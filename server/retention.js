"use strict";
// M02 Phase H: tenant-level retention. Recurrence rules, per-asset service schedules, reminder planning on the shared notification
// infrastructure, repeat-booking links, the due-service dashboard and quote follow-up. Rebooking with the original business is OWN.
// No promotional delivery, platform CDP, cross-service campaigns or referral rewards.
const { fail, integer, uuid, audit } = require("./lib");
const { idempotent } = require("./jobs");
const notify = require("./notify");
const { withEvent } = require("./security-context");
const { branchScope } = require("./branches");
const visibleSchedule = `($3::uuid[] IS NULL OR EXISTS (
  SELECT 1 FROM jobs j WHERE j.tenant_id=s.tenant_id AND j.id=s.source_job_id AND j.branch_id=ANY($3)))`;

const staff = ["owner", "admin", "dispatcher"];
const NIL = "00000000-0000-0000-0000-000000000000";
const offsetsOf = (raw) => {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 5) fail(400, "INVALID_REMINDER_OFFSETS");
  const set = [...new Set(raw.map((v) => integer(v, 0, 90)))].sort((a, b) => b - a);
  return set;
};
// Job-event handlers (accept/book/cancel) legitimately move schedule dates on behalf of whoever triggered the event, e.g. the approving customer.
// The authority is a signed context event (M04), not a plain session flag.
const asEvent = (db, work) => withEvent(db, "schedule", work);
const SCHEDULE = "s.*,s.last_service_on::text AS last_text,s.next_due_on::text AS due_text";
const localToday = async (db, tenantId) => (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [tenantId])).rows[0].d;
const dateText = (iso, zone) => new Intl.DateTimeFormat("th-TH", { timeZone: zone, dateStyle: "medium" }).format(new Date(iso + "T12:00:00Z"));

async function contactOf(db, tenantId, customerId) {
  return (await db.query("SELECT c.id AS customer_id,c.user_id AS customer_user,c.name AS customer_name,c.email,c.phone,t.name AS tenant_name,t.timezone FROM customers c JOIN tenants t ON t.id=c.tenant_id WHERE c.tenant_id=$1 AND c.id=$2", [tenantId, customerId])).rows[0];
}
// Cancels reminders that no longer match the schedule and plans the configured ones for the current due date (ACTIVE only).
async function planReminders(db, ctx, schedule, contact, serviceName) {
  const current = schedule.status === "ACTIVE" ? `${schedule.id}|${schedule.due_text}` : "";
  await db.query(
    "UPDATE notifications SET status='cancelled',status_reason='SCHEDULE_CHANGED',updated_at=now() WHERE tenant_id=$1 AND entity_id=$2 AND event_type='service.reminder' AND status='queued' AND entity_fingerprint IS DISTINCT FROM $3",
    [ctx.tenant_id, schedule.id, current],
  );
  if (schedule.status !== "ACTIVE" || !(await require("./subscription").retentionEnabled(db, ctx))) return 0;
  let planned = 0;
  for (const offset of schedule.reminder_offsets) {
    const at = (await db.query("SELECT (($1::date - $2::int + time '09:00') AT TIME ZONE t.timezone) AS at FROM tenants t WHERE t.id=$3", [schedule.due_text, offset, ctx.tenant_id])).rows[0].at;
    if (at <= new Date()) continue;
    planned += await notify.enqueue(db, ctx, {
      type: "service.reminder", entityId: schedule.id, fp: current, notBefore: at, key: `service.reminder:${schedule.id}:${schedule.due_text}:${offset}:v${schedule.version}`,
      job: { id: schedule.id, customer_id: contact.customer_id, customer_user: contact.customer_user, email: contact.email, phone: contact.phone, technician_id: null },
      vars: { customer_name: contact.customer_name, tenant_name: contact.tenant_name, service: serviceName, due_date: dateText(schedule.due_text, contact.timezone), tracking_url: "" },
    });
  }
  return planned;
}
const serviceName = async (db, tenantId, id) => (await db.query("SELECT name FROM services WHERE tenant_id=$1 AND id=$2", [tenantId, id])).rows[0]?.name || "";
const lineKeys = (job) => (job.snapshot?.lines || []).filter((l) => l.service_id).map((l) => ({ service_id: l.service_id, asset_id: l.asset_id || null }));
async function findSchedule(db, tenantId, customerId, key) {
  return (await db.query(`SELECT ${SCHEDULE} FROM service_schedules s WHERE s.tenant_id=$1 AND s.customer_id=$2 AND s.service_id=$3 AND COALESCE(s.asset_id,'${NIL}')=COALESCE($4::uuid,'${NIL}')`, [tenantId, customerId, key.service_id, key.asset_id])).rows[0];
}

// A completed (accepted) job (re)starts the recurrence cycle for each service that has an active rule.
async function onAccepted(db, ctx, job) {
  for (const key of lineKeys(job)) {
    const rule = (await db.query("SELECT * FROM service_recurrence_rules WHERE tenant_id=$1 AND service_id=$2 AND active", [ctx.tenant_id, key.service_id])).rows[0];
    if (!rule) continue;
    await asEvent(db, async () => {
      const existing = await findSchedule(db, ctx.tenant_id, job.customer_id, key);
      if (existing?.status === "CANCELLED") return; // the customer opted out of these reminders
      const today = await localToday(db, ctx.tenant_id);
      let row;
      if (existing) {
        row = (await db.query(`UPDATE service_schedules s SET interval_days=$3,reminder_offsets=$4,last_service_on=$5::date,next_due_on=$5::date+$3::int,status=CASE WHEN s.status='PAUSED' THEN 'PAUSED' ELSE 'ACTIVE' END,source_job_id=$6,rebooked_job_id=NULL,version=s.version+1,updated_at=now() WHERE s.tenant_id=$1 AND s.id=$2 RETURNING ${SCHEDULE}`, [ctx.tenant_id, existing.id, rule.interval_days, rule.reminder_offsets, today, job.id])).rows[0];
      } else {
        row = (await db.query(`INSERT INTO service_schedules(tenant_id,customer_id,service_id,asset_id,interval_days,reminder_offsets,last_service_on,next_due_on,source_job_id) VALUES($1,$2,$3,$4,$5,$6,$7::date,$7::date+$5::int,$8) RETURNING id,tenant_id,customer_id,service_id,asset_id,interval_days,reminder_offsets,status,version,last_service_on::text AS last_text,next_due_on::text AS due_text`, [ctx.tenant_id, job.customer_id, key.service_id, key.asset_id, rule.interval_days, rule.reminder_offsets, today, job.id])).rows[0];
      }
      await planReminders(db, ctx, row, job, await serviceName(db, ctx.tenant_id, key.service_id));
    });
  }
}
// A new booking for the same service and asset means the customer already rebooked: stop reminding until that visit is done.
async function onBooked(db, ctx, job) {
  for (const key of lineKeys(job)) {
    const s = await findSchedule(db, ctx.tenant_id, job.customer_id, key);
    if (!s || s.status !== "ACTIVE") continue;
    await asEvent(db, async () => {
      const row = (await db.query(`UPDATE service_schedules s SET status='REBOOKED',rebooked_job_id=$3,version=s.version+1,updated_at=now() WHERE s.tenant_id=$1 AND s.id=$2 RETURNING ${SCHEDULE}`, [ctx.tenant_id, s.id, job.id])).rows[0];
      await planReminders(db, ctx, row, job, await serviceName(db, ctx.tenant_id, key.service_id));
    });
  }
}
// If the rebooked visit is cancelled the customer is still due, so reminders resume.
async function onCancelled(db, ctx, job) {
  const rows = (await db.query("SELECT s.id FROM service_schedules s WHERE s.tenant_id=$1 AND s.rebooked_job_id=$2 AND s.status='REBOOKED'", [ctx.tenant_id, job.id])).rows;
  for (const s of rows)
    await asEvent(db, async () => {
      const row = (await db.query(`UPDATE service_schedules s SET status='ACTIVE',rebooked_job_id=NULL,version=s.version+1,updated_at=now() WHERE s.tenant_id=$1 AND s.id=$2 RETURNING ${SCHEDULE}`, [ctx.tenant_id, s.id])).rows[0];
      await planReminders(db, ctx, row, job, await serviceName(db, ctx.tenant_id, row.service_id));
    });
}
// Quote follow-up: one transactional reminder if the quotation is still undecided after the tenant-configured days.
async function planQuoteFollowUp(db, ctx, doc, customer, tenantName, days) {
  if (!days || days <= 0 || !(await require("./subscription").retentionEnabled(db, ctx))) return 0;
  const plan = (await db.query("SELECT ((((d.issued_at AT TIME ZONE t.timezone)::date + $3::int) + time '09:00') AT TIME ZONE t.timezone) AS at, (d.valid_until IS NOT NULL AND d.valid_until < ((d.issued_at AT TIME ZONE t.timezone)::date + $3::int)) AS beyond FROM documents d JOIN tenants t ON t.id=d.tenant_id WHERE d.tenant_id=$1 AND d.id=$2", [ctx.tenant_id, doc.id, days])).rows[0];
  if (plan.beyond) return 0; // the quotation expires before the follow-up would be due
  const at = plan.at;
  return notify.enqueue(db, ctx, {
    type: "quote.follow_up", entityId: doc.id, fp: `${doc.id}|ISSUED`, notBefore: at, key: `quote.follow_up:${doc.id}`,
    job: { id: doc.id, customer_id: customer.id, customer_user: customer.user_id, email: customer.email, phone: customer.phone, technician_id: null },
    vars: { customer_name: customer.name, tenant_name: tenantName, document_name: doc.number, tracking_url: "" },
  });
}

function installRetention(route) {
  route("get", "/api/recurrence-rules", [...staff, "accountant"], async (db, req, ctx) =>
    (await db.query("SELECT r.service_id,s.name AS service_name,r.interval_days,r.reminder_offsets,r.active,r.version FROM service_recurrence_rules r JOIN services s ON s.tenant_id=r.tenant_id AND s.id=r.service_id WHERE r.tenant_id=$1 ORDER BY s.name", [ctx.tenant_id])).rows,
  );
  route("put", "/api/recurrence-rules/:serviceId", ["owner", "admin"], async (db, req, ctx) => {
    const service = uuid(req.params.serviceId), b = req.body;
    if (!(await db.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, service])).rowCount) fail(404, "NOT_FOUND");
    if (b.active !== undefined && typeof b.active !== "boolean") fail(400, "INVALID_RULE");
    const r = await db.query(
      `INSERT INTO service_recurrence_rules(tenant_id,service_id,interval_days,reminder_offsets,active,updated_by) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(tenant_id,service_id) DO UPDATE SET interval_days=EXCLUDED.interval_days,reminder_offsets=EXCLUDED.reminder_offsets,active=EXCLUDED.active,updated_by=EXCLUDED.updated_by,version=service_recurrence_rules.version+1,updated_at=now()
       RETURNING service_id,interval_days,reminder_offsets,active,version`,
      [ctx.tenant_id, service, integer(b.interval_days, 7, 3650), offsetsOf(b.reminder_offsets), b.active !== false, ctx.user_id],
    );
    await audit(db, ctx, "retention.rule_saved", service, { interval_days: b.interval_days });
    return r.rows[0];
  });
  const listSql = `SELECT s.id,s.status,s.interval_days,s.reminder_offsets,s.version,s.last_service_on::text AS last_service_on,s.next_due_on::text AS next_due_on,s.service_id,sv.name AS service_name,s.asset_id,a.name AS asset_name,s.customer_id,c.name AS customer_name,c.phone,
      (s.next_due_on-(now() AT TIME ZONE t.timezone)::date) AS days_until_due,s.rebooked_job_id,
      (SELECT count(*) FROM notifications n WHERE n.tenant_id=s.tenant_id AND n.entity_id=s.id AND n.event_type='service.reminder' AND n.status='queued')::int AS reminders_queued,
      (SELECT count(*) FROM notifications n WHERE n.tenant_id=s.tenant_id AND n.entity_id=s.id AND n.event_type='service.reminder' AND n.status IN ('sent','delivered'))::int AS reminders_sent
      FROM service_schedules s JOIN customers c ON c.tenant_id=s.tenant_id AND c.id=s.customer_id JOIN services sv ON sv.tenant_id=s.tenant_id AND sv.id=s.service_id JOIN tenants t ON t.id=s.tenant_id LEFT JOIN assets a ON a.tenant_id=s.tenant_id AND a.id=s.asset_id`;
  route("get", "/api/service-schedules", [...staff, "customer"], async (db, req, ctx) => {
    return (await db.query(`${listSql} WHERE s.tenant_id=$1 AND ($2::uuid IS NULL OR c.user_id=$2)
      AND ${visibleSchedule} ORDER BY s.next_due_on LIMIT 200`,
      [ctx.tenant_id, ctx.role === "customer" ? ctx.user_id : null, await branchScope(db, ctx)])).rows;
  });
  route("patch", "/api/service-schedules/:id", [...staff, "customer"], async (db, req, ctx) => {
    const s = (await db.query(`SELECT ${SCHEDULE} FROM service_schedules s WHERE s.tenant_id=$1 AND s.id=$2 AND ${visibleSchedule} FOR UPDATE`,
      [ctx.tenant_id, uuid(req.params.id), await branchScope(db, ctx)])).rows[0];
    if (!s) fail(404, "NOT_FOUND");
    return idempotent(db, req, ctx, async () => {
      const b = req.body;
      if (!Number.isSafeInteger(b.expected_version)) fail(428, "EXPECTED_VERSION_REQUIRED");
      if (s.version !== b.expected_version) fail(409, "VERSION_CONFLICT");
      const customer = ctx.role === "customer";
      if (customer && (b.next_due_on !== undefined || b.interval_days !== undefined || b.reminder_offsets !== undefined)) fail(403, "ROLE_FORBIDDEN");
      const status = b.status ?? s.status;
      if (!["ACTIVE", "PAUSED", "CANCELLED", "REBOOKED"].includes(status) || (status === "REBOOKED" && s.status !== "REBOOKED")) fail(400, "INVALID_STATUS");
      let due = s.due_text;
      if (b.next_due_on !== undefined) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.next_due_on)) || Number.isNaN(Date.parse(b.next_due_on))) fail(400, "INVALID_DATE");
        due = b.next_due_on;
      }
      const row = (
        await db.query(`UPDATE service_schedules s SET status=$3,next_due_on=$4::date,interval_days=$5,reminder_offsets=$6,version=s.version+1,updated_at=now() WHERE s.tenant_id=$1 AND s.id=$2 RETURNING ${SCHEDULE}`, [
          ctx.tenant_id, s.id, status, due, b.interval_days !== undefined ? integer(b.interval_days, 7, 3650) : s.interval_days, b.reminder_offsets !== undefined ? offsetsOf(b.reminder_offsets) : s.reminder_offsets,
        ])
      ).rows[0];
      const contact = await contactOf(db, ctx.tenant_id, s.customer_id);
      const planned = await planReminders(db, ctx, row, contact, await serviceName(db, ctx.tenant_id, s.service_id));
      await audit(db, ctx, "retention.schedule_updated", s.id, { status, next_due_on: due, by_customer: customer });
      return { id: row.id, status: row.status, next_due_on: row.due_text, version: row.version, reminders_planned: planned };
    });
  });
  // Due-service dashboard and open quotations awaiting follow-up.
  route("get", "/api/retention/due", staff, async (db, req, ctx) => {
    const days = req.query.days === undefined ? 30 : integer(Number(req.query.days), 0, 365);
    const due = (await db.query(`${listSql} WHERE s.tenant_id=$1 AND s.status IN ('ACTIVE','REBOOKED','PAUSED') AND s.next_due_on <= (now() AT TIME ZONE t.timezone)::date + $2::int AND ${visibleSchedule} ORDER BY s.next_due_on`, [ctx.tenant_id, days, await branchScope(db, ctx)])).rows;
    const followDays = (await db.query("SELECT COALESCE((SELECT quote_follow_up_days FROM finance_settings WHERE tenant_id=$1),3) AS n", [ctx.tenant_id])).rows[0].n;
    const quotes = (
      await db.query(
        `SELECT d.id,d.number,d.buyer->>'name' AS customer_name,d.total_satang,d.issued_at,d.valid_until::text AS valid_until,
           (d.valid_until IS NOT NULL AND d.valid_until<(now() AT TIME ZONE t.timezone)::date) AS expired,
           (SELECT count(*) FROM notifications n WHERE n.tenant_id=d.tenant_id AND n.entity_id=d.id AND n.event_type='quote.follow_up' AND n.status IN ('sent','delivered'))::int AS follow_ups_sent,
           (SELECT count(*) FROM notifications n WHERE n.tenant_id=d.tenant_id AND n.entity_id=d.id AND n.event_type='quote.follow_up' AND n.status='queued')::int AS follow_ups_queued
         FROM documents d JOIN tenants t ON t.id=d.tenant_id WHERE d.tenant_id=$1 AND d.kind='QUOTATION' AND d.status='ISSUED' AND d.issued_at <= now()-($2::int*interval '1 day') ORDER BY d.issued_at`,
        [ctx.tenant_id, followDays],
      )
    ).rows;
    return { due, quote_follow_ups: quotes, follow_up_days: followDays };
  });
}
module.exports = { installRetention, onAccepted, onBooked, onCancelled, planQuoteFollowUp, planReminders };
