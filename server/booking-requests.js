"use strict";
// FF-V5-03: the shop's decision on a customer's booking request, on the one tenant calendar and through the existing engine (candidates,
// allocate, calendarLock, idempotent). A request (state REQUESTED) holds its slot until the shop accepts, declines or proposes another
// time; only the shop confirms. The customer may accept or decline the shop's proposed time, keep waiting, or withdraw. Assignment on
// acceptance follows the shop's dispatch mode (AUTO: the engine's ranking; MANUAL: the job waits unassigned with its capacity still held).
const { fail, text, integer, uuid, audit } = require("./lib");
const { calendarLock, candidates, allocate, dateText } = require("./scheduling/core");
const { withEvent } = require("./security-context");

const staffRoles = ["owner", "admin", "dispatcher"];
const OPEN = ["PENDING", "COUNTER_PROPOSED"];

async function dateMinute(db, ctx, at) {
  return (await db.query(
    "SELECT ($1::timestamptz AT TIME ZONE $2)::date::text AS date, (extract(hour from $1::timestamptz AT TIME ZONE $2)*60+extract(minute from $1::timestamptz AT TIME ZONE $2))::int AS minute",
    [at, ctx.timezone],
  )).rows[0];
}
// Marketplace requests carry an engagement: keep its status in step with the shop's decision (staff context only; the consumer's own view
// of the job is the job itself).
async function syncEngagement(db, ctx, job, status) {
  if (!job.engagement_id || !staffRoles.includes(ctx.role)) return;
  await withEvent(db, "network", () => db.query(
    status === "SCHEDULED"
      ? "UPDATE engagements SET status='SCHEDULED',version=version+1 WHERE id=$1 AND status='ACCEPTED'"
      : "UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1 AND status IN ('ACCEPTED','SCHEDULED')",
    [job.engagement_id]));
}
async function release(db, ctx, jobId) {
  await db.query("UPDATE allocations SET active=false WHERE tenant_id=$1 AND job_id=$2", [ctx.tenant_id, jobId]);
}
// Requests whose time has come without a decision end as EXPIRED and free their hold (run before every read of the request lists).
async function expireRequests(db, ctx) {
  if (!(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND state='REQUESTED' AND start_at<=now() LIMIT 1", [ctx.tenant_id])).rowCount) return 0;
  await calendarLock(db, ctx);
  const r = await db.query(
    "UPDATE jobs SET state='CANCELLED',request_status='EXPIRED',request_decided_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1 AND state='REQUESTED' AND start_at<=now() RETURNING id",
    [ctx.tenant_id]);
  for (const j of r.rows) {
    await release(db, ctx, j.id);
    await audit(db, ctx, "booking.request_expired", j.id);
  }
  return r.rowCount;
}
// Confirms a request (shop acceptance, or the customer accepting the shop's proposed time). technicianId: the shop's explicit choice.
async function confirm(db, ctx, job, { technicianId = null, assign = null }) {
  await require("./subscription").jobQuota(db, ctx); // a request is counted against the plan when the shop takes it
  const mode = assign || (await db.query("SELECT dispatch_mode FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].dispatch_mode;
  const when = await dateMinute(db, ctx, job.start_at);
  const zone = await require("./jobs").dispatchZone(db, ctx, job.site_id);
  let state, tech = null, auto = false;
  if (job.mode === "urgent" && !technicianId) {
    // Urgent work keeps its existing dispatch: offers to eligible technicians, or the unassigned queue.
    const eligible = await candidates(db, { ...ctx, buffer_min: job.buffer_min }, when.date, when.minute, { ...job, lines: job.snapshot.lines },
      { ignoreJob: job.id, publicOnly: false, urgent: true, urgentGroup: job.urgent_group, zone });
    state = eligible.length ? "SEARCHING" : "ADMIN_FALLBACK";
    for (const t of eligible) await db.query("INSERT INTO offers(tenant_id,job_id,technician_id,expires_at) VALUES($1,$2,$3,now()+interval '5 minutes')", [ctx.tenant_id, job.id, t.id]);
  } else {
    const eligible = (await candidates(db, { ...ctx, buffer_min: job.buffer_min }, when.date, when.minute, { ...job, lines: job.snapshot.lines },
      { ignoreJob: job.id, publicOnly: !staffRoles.includes(ctx.role), urgent: job.mode === "urgent", urgentGroup: job.urgent_group, zone })).filter((t) => t.after_hours_satang === (job.after_hours_satang || 0));
    if (technicianId) {
      await require("./jobs").technicianInScope(db, ctx, technicianId);
      if (!eligible.some((t) => t.id === technicianId)) fail(409, "TECHNICIAN_BUSY");
      tech = technicianId;
    } else if (mode === "AUTO") {
      const held = (await db.query("SELECT technician_id FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active", [ctx.tenant_id, job.id])).rows[0]?.technician_id;
      tech = (eligible.find((t) => t.id === held) || eligible[0])?.id || null;
      if (!tech) fail(409, "CUSTOMER_SLOT_STALE");
      auto = true;
    }
    if (tech) {
      await allocate(db, ctx, job, tech);
      state = "CONFIRMED";
    } else {
      // MANUAL: accepted, waiting in the unassigned queue; the slot stays held (hold=true) until a dispatcher assigns a team.
      if (!(await db.query("SELECT 1 FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active", [ctx.tenant_id, job.id])).rowCount && !eligible.length) fail(409, "CUSTOMER_SLOT_STALE");
      state = "ADMIN_FALLBACK";
    }
  }
  const r = (await db.query(
    "UPDATE jobs SET state=$3,technician_id=$4,auto_assigned=$5,request_status='ACCEPTED',request_decided_at=now(),request_decided_by=$6,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
    [ctx.tenant_id, job.id, state, tech, auto, ctx.user_id])).rows[0];
  await db.query("SELECT public.record_usage('jobs',$1,1)", [job.id]);
  await syncEngagement(db, ctx, r, "SCHEDULED");
  if (tech) await require("./network").onAssigned(db, ctx, r, tech);
  return r;
}
async function load(db, ctx, id) {
  const job = await require("./jobs").jobFor(db, ctx, id, { lock: true });
  if (job.state !== "REQUESTED") fail(409, "REQUEST_NOT_OPEN");
  if (new Date(job.start_at) <= new Date()) fail(409, "REQUEST_EXPIRED");
  return job;
}

function installBookingRequests(route) {
  const { idempotent } = require("./jobs");
  // The shop's inbox of open requests (oldest deadline first) with what is needed to decide: who, what, when, where, held team, deadline.
  route("get", "/api/booking-requests", staffRoles, async (db, req, ctx) => {
    await expireRequests(db, ctx);
    const scope = await require("./branches").branchScope(db, ctx);
    return (await db.query(
      `SELECT j.id,j.version,j.state,j.request_status,j.source,j.mode,j.start_at,j.requested_start_at,j.request_respond_by,j.request_note,j.duration_min,j.price_satang,j.snapshot,j.booking_requirements,
         c.name AS customer_name,s.name AS site_name,s.address,u.name AS held_technician_name,j.request_respond_by<now() AS overdue
       FROM jobs j JOIN customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id JOIN sites s ON s.tenant_id=j.tenant_id AND s.id=j.site_id
       LEFT JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id AND a.active LEFT JOIN users u ON u.id=a.technician_id
       WHERE j.tenant_id=$1 AND j.state='REQUESTED' AND ($2::uuid[] IS NULL OR j.branch_id IS NULL OR j.branch_id=ANY($2))
       ORDER BY j.request_status='COUNTER_PROPOSED', j.request_respond_by, j.start_at LIMIT 200`,
      [ctx.tenant_id, scope])).rows;
  });
  // Shop decision: accept (assign: AUTO | MANUAL, or an explicit technician_id), decline (reason), or propose another time.
  route("post", "/api/jobs/:id/request/accept", staffRoles, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await load(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      if (job.request_status !== "PENDING") fail(409, "AWAITING_CUSTOMER");
      const assign = req.body.assign === undefined ? null : ["AUTO", "MANUAL"].includes(req.body.assign) ? req.body.assign : fail(400, "INVALID_ASSIGN");
      const r = await confirm(db, ctx, job, { technicianId: req.body.technician_id ? uuid(req.body.technician_id) : null, assign });
      await audit(db, ctx, "booking.request_accepted", job.id, { state: r.state, technician_id: r.technician_id, assign: req.body.technician_id ? "TECHNICIAN" : assign || "SHOP_SETTING" });
      return r;
    });
  });
  route("post", "/api/jobs/:id/request/decline", staffRoles, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await load(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      const reason = text(req.body.reason, 500);
      const r = (await db.query(
        "UPDATE jobs SET state='CANCELLED',request_status='DECLINED',request_note=$3,request_decided_at=now(),request_decided_by=$4,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
        [ctx.tenant_id, job.id, reason, ctx.user_id])).rows[0];
      await release(db, ctx, job.id);
      await syncEngagement(db, ctx, job, "CANCELLED");
      await audit(db, ctx, "booking.request_declined", job.id, { reason });
      return r;
    });
  });
  route("post", "/api/jobs/:id/request/counter", staffRoles, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await load(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      const date = dateText(req.body.date), minute = integer(req.body.minute, 0, 1439), reason = text(req.body.reason, 500);
      const at = (await db.query("SELECT (($1::date+$2*interval '1 minute') AT TIME ZONE $3) AS t", [date, minute, ctx.timezone])).rows[0].t;
      if (+at === +new Date(job.start_at)) fail(409, "SAME_TIME");
      const eligible = await candidates(db, { ...ctx, buffer_min: job.buffer_min }, date, minute, { ...job, lines: job.snapshot.lines },
        { ignoreJob: job.id, publicOnly: false, urgent: job.mode === "urgent", urgentGroup: job.urgent_group, zone: await require("./jobs").dispatchZone(db, ctx, job.site_id) });
      if (!eligible.length) fail(409, "CUSTOMER_SLOT_STALE");
      const held = (await db.query("SELECT technician_id FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active", [ctx.tenant_id, job.id])).rows[0]?.technician_id;
      const chosen = eligible.find((t) => t.id === held) || eligible[0];
      const fee = chosen.after_hours_satang || 0;
      const moved = { ...job, start_at: chosen.start_at, after_hours_satang: fee };
      // The hold moves to the proposed time, so the shop can stand by what it offered while the customer decides.
      await allocate(db, ctx, moved, chosen.id, { hold: true });
      const hours = (await db.query("SELECT request_response_hours AS h FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].h;
      const r = (await db.query(
        `UPDATE jobs SET start_at=$3,after_hours_satang=$4,price_satang=price_satang-after_hours_satang+$4,request_status='COUNTER_PROPOSED',request_note=$5,
           request_respond_by=LEAST($3::timestamptz, now()+$6::int*interval '1 hour'),request_decided_by=$7,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [ctx.tenant_id, job.id, chosen.start_at, fee, reason, hours, ctx.user_id])).rows[0];
      await audit(db, ctx, "booking.request_countered", job.id, { from: job.start_at, to: chosen.start_at, after_hours_satang: fee, reason });
      return r;
    });
  });
  // Customer: answer the shop's proposed time. Accepting confirms (the shop already agreed to that time); declining ends the request.
  route("post", "/api/jobs/:id/request/answer", ["customer"], async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await load(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      if (job.request_status !== "COUNTER_PROPOSED") fail(409, "NO_PROPOSAL");
      if (typeof req.body.accept !== "boolean") fail(400, "DECISION_REQUIRED");
      if (!req.body.accept) {
        const r = (await db.query(
          "UPDATE jobs SET state='CANCELLED',request_status='COUNTER_DECLINED',request_decided_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
          [ctx.tenant_id, job.id])).rows[0];
        await release(db, ctx, job.id);
        await audit(db, ctx, "booking.counter_declined", job.id);
        return r;
      }
      const r = await confirm(db, ctx, job, {});
      await audit(db, ctx, "booking.counter_accepted", job.id, { state: r.state, technician_id: r.technician_id });
      return r;
    });
  });
  // Customer: the shop has not answered by the deadline; keep waiting (deadline extended, the hold stays) or withdraw (transition cancel).
  route("post", "/api/jobs/:id/request/wait", ["customer"], async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await load(db, ctx, req.params.id);
    return idempotent(db, req, ctx, async () => {
      if (job.request_status !== "PENDING" || new Date(job.request_respond_by) > new Date()) fail(409, "STILL_WITHIN_RESPONSE_TIME");
      const r = (await db.query(
        "UPDATE jobs SET request_respond_by=LEAST(start_at, now()+(SELECT request_response_hours FROM tenants WHERE id=$1)*interval '1 hour'),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
        [ctx.tenant_id, job.id])).rows[0];
      await audit(db, ctx, "booking.request_waiting", job.id, { respond_by: r.request_respond_by });
      return r;
    });
  });
  // Shop booking settings: assignment on acceptance and the response time customers are promised.
  route("patch", "/api/booking-settings", ["owner", "admin"], async (db, req, ctx) => {
    const b = req.body;
    if (!["AUTO", "MANUAL"].includes(b.dispatch_mode)) fail(400, "INVALID_DISPATCH_MODE");
    const hours = integer(b.request_response_hours, 1, 168);
    const prior = (await db.query("SELECT dispatch_mode,request_response_hours FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
    const r = (await db.query("UPDATE tenants SET dispatch_mode=$2,request_response_hours=$3,version=version+1 WHERE id=$1 RETURNING dispatch_mode,request_response_hours", [ctx.tenant_id, b.dispatch_mode, hours])).rows[0];
    const changes = {};
    for (const k of Object.keys(r)) if (r[k] !== prior[k]) changes[k] = [prior[k], r[k]];
    await audit(db, ctx, "booking.settings_updated", ctx.tenant_id, { ...r, changes });
    return r;
  });
}
module.exports = { installBookingRequests, expireRequests, release, syncEngagement, OPEN };
