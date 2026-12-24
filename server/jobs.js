"use strict";
const { fail, text, integer, uuid, hash, canonical, audit, answers } = require("./lib");
const { ownCustomer, staff } = require("./business");
const { rateLimit } = require("./auth");
const { CHANNELS, channelActive } = require("./channels");
const { withEvent } = require("./security-context");
const {
  durationPresets,
  dateText,
  hhmm,
  calendarLock,
  quote,
  instant,
  candidates,
  prepare,
  allocate,
  placement,
} = require("./scheduling/core");
const { validateLockedDaySafeEdit } = require("./scheduling/cwf/calendar");
const { mergeMinIntervals } = require("./scheduling/cwf/intervals");
const { normalizeUrgentTechType } = require("./scheduling/cwf/urgent");
const INTAKE = ["APP", "PHONE", "LINE", "WALK_IN", "OTHER"];
// RC-002 review F3: a branch-scoped staff member may only book a technician of their own branches (same rule as /assign). Unknown ids get the same 403.
async function technicianInScope(db, ctx, technicianId) {
  const scope = await require("./branches").branchScope(db, ctx);
  if (!scope) return;
  const t = (await db.query("SELECT branch_id FROM technicians WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, technicianId])).rows[0];
  if (!t || !t.branch_id || !scope.includes(t.branch_id)) fail(403, "BRANCH_SCOPE_FORBIDDEN");
}
async function dispatchZone(db, ctx, siteId) {
  if (!siteId) return null;
  // The zone is also needed when any branch is restricted to territories, regardless of the tenant's urgent zone filter.
  if (!ctx.zone_filter && !(await db.query("SELECT 1 FROM branch_regions WHERE tenant_id=$1 LIMIT 1", [ctx.tenant_id])).rowCount) return null;
  const customer =
    ctx.role === "customer" ? (await ownCustomer(db, ctx)).id : null;
  const result = await db.query(
    `SELECT COALESCE(s.service_zone,
      (SELECT r.code FROM service_regions r WHERE r.tenant_id=s.tenant_id AND r.active AND s.area_code IS NOT NULL AND r.area_code=s.area_code),
      (SELECT r.code FROM service_regions r
      WHERE r.tenant_id=s.tenant_id AND r.active AND r.area_code IS NULL AND s.latitude BETWEEN r.south AND r.north
        AND s.longitude BETWEEN r.west AND r.east ORDER BY r.priority LIMIT 1)) AS service_zone
      FROM sites s WHERE s.tenant_id=$1 AND s.id=$2 AND ($3::uuid IS NULL OR s.customer_id=$3)`,
    [ctx.tenant_id, uuid(siteId), customer],
  );
  if (!result.rowCount) fail(404, "SITE_NOT_FOUND");
  return result.rows[0].service_zone;
}
function dispatchGroup(value) {
  try {
    return normalizeUrgentTechType(value, "all");
  } catch {
    fail(400, "INVALID_URGENT_TECH_TYPE");
  }
}
async function idempotent(db, req, ctx, work) {
  const key = text(req.headers["idempotency-key"], 100);
  const fingerprint = hash(
    JSON.stringify(
      canonical({ method: req.method, path: req.path, body: req.body }),
    ),
  );
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
    ctx.tenant_id,
    ctx.user_id + key,
  ]);
  const previous = await db.query(
    "SELECT * FROM idempotency WHERE tenant_id=$1 AND actor_id=$2 AND key=$3",
    [ctx.tenant_id, ctx.user_id, key],
  );
  if (previous.rowCount) {
    if (previous.rows[0].fingerprint !== fingerprint)
      fail(409, "IDEMPOTENCY_CONFLICT");
    return previous.rows[0].response;
  }
  const target = req.path.match(/^\/api\/jobs\/([a-f0-9-]{36})\//i);
  if (target) {
    if (!Number.isSafeInteger(req.body.expected_version))
      fail(428, "EXPECTED_VERSION_REQUIRED");
    const current = (
      await db.query("SELECT version FROM jobs WHERE tenant_id=$1 AND id=$2", [
        ctx.tenant_id,
        target[1],
      ])
    ).rows[0];
    if (!current || current.version !== req.body.expected_version)
      fail(409, "VERSION_CONFLICT");
  }
  const result = await work();
  await db.query(
    "INSERT INTO idempotency(tenant_id,actor_id,key,fingerprint,response) VALUES($1,$2,$3,$4,$5)",
    [ctx.tenant_id, ctx.user_id, key, fingerprint, result],
  );
  return result;
}
async function jobFor(db, ctx, id, { lock = false, offer = false } = {}) {
  const r = await db.query(
    `SELECT j.* FROM jobs j WHERE j.tenant_id=$1 AND j.id=$2 ${lock ? "FOR UPDATE" : ""}`,
    [ctx.tenant_id, uuid(id)],
  );
  if (!r.rowCount) fail(404, "NOT_FOUND");
  const job = r.rows[0];
  if (
    ctx.role === "customer" &&
    job.customer_id !== (await ownCustomer(db, ctx)).id
  )
    fail(404, "NOT_FOUND");
  if (ctx.role === "technician" && job.technician_id !== ctx.user_id) {
    if (
      !offer ||
      !(
        await db.query(
          "SELECT 1 FROM offers WHERE tenant_id=$1 AND job_id=$2 AND technician_id=$3",
          [ctx.tenant_id, job.id, ctx.user_id],
        )
      ).rowCount
    )
      fail(404, "NOT_FOUND");
  }
  if (ctx.role === "accountant") fail(403, "ROLE_FORBIDDEN");
  // Branch-scoped staff only see jobs of their branches (unassigned jobs stay visible to dispatch).
  const scope = await require("./branches").branchScope(db, ctx);
  if (scope && job.branch_id && !scope.includes(job.branch_id)) fail(404, "NOT_FOUND");
  return job;
}
async function dateMinute(db, ctx, job) {
  return (
    await db.query(
      "SELECT ($1::timestamptz AT TIME ZONE $2)::date::text AS date, (extract(hour from $1::timestamptz AT TIME ZONE $2)*60+extract(minute from $1::timestamptz AT TIME ZONE $2))::int AS minute",
      [job.start_at, ctx.timezone],
    )
  ).rows[0];
}
async function expireOffers(db, ctx, jobId) {
  await db.query(
    "UPDATE offers SET status='expired' WHERE tenant_id=$1 AND job_id=$2 AND status='pending' AND expires_at<=now()",
    [ctx.tenant_id, jobId],
  );
  const result = await db.query(
    `UPDATE jobs SET state='ADMIN_FALLBACK',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state='SEARCHING'
   AND NOT EXISTS(SELECT 1 FROM offers WHERE tenant_id=$1 AND job_id=$2 AND status='pending') RETURNING id`,
    [ctx.tenant_id, jobId],
  );
  if (result.rowCount) await audit(db, ctx, "dispatch.fallback", jobId);
}
// FINDFIX-SHARED-SERVICE-REQUIREMENTS-001: the business's configured questions per service, enforced for every booking channel (OWN customer, staff,
// storefront preview, Marketplace) by this one engine. Runs after quote(), which holds each service row FOR SHARE; requirement changes take the row
// FOR UPDATE, so definitions cannot change between this check and the commit. Per line item:
//  - a QUANTITY question bounds the line quantity (also in availability previews, so no slot is offered for a quantity the form would refuse);
//  - a PRICE question cannot be priced by this engine: customer self-service gets QUOTATION_REQUIRED (the quotation workflow), staff may still book;
//  - at confirmation (withAnswers) the client's config hash must equal the current one and the answers are validated; the result is the job snapshot.
async function requirementLines(db, ctx, items, { withAnswers }) {
  const out = [];
  for (const [line, item] of items.entries()) {
    const r = (await db.query("SELECT l AS list, md5(l::text) AS hash FROM (SELECT public.service_requirement_list($1,$2) AS l) x", [ctx.tenant_id, uuid(item.service_id)])).rows[0];
    const defs = r.list.map((d) => ({ ...d, min: d.min ?? null, max: d.max ?? null }));
    if (!defs.length) {
      if (withAnswers && item.answers && typeof item.answers === "object" && Object.keys(item.answers).length) fail(400, "ATTRIBUTE_UNKNOWN");
      continue;
    }
    const quantity = Number(item.quantity), qDef = defs.find((d) => d.affects === "QUANTITY");
    if (qDef && (!Number.isInteger(quantity) || quantity < qDef.min || quantity > qDef.max)) fail(400, "ATTRIBUTE_INVALID");
    if (ctx.role === "customer" && defs.some((d) => d.affects === "PRICE")) fail(409, "QUOTATION_REQUIRED");
    if (!withAnswers) continue;
    if (item.config_hash !== r.hash) fail(409, "ATTRIBUTES_CHANGED");
    const given = answers(defs, item.answers);
    if (qDef && given.find((a) => a.key === qDef.key).value !== quantity) fail(400, "QUANTITY_MISMATCH");
    out.push({ line, service_id: item.service_id, quantity, attributes: given, config_hash: r.hash });
  }
  return out;
}
// Shared by the authenticated availability route and the anonymous storefront (same scheduling engine, same slots).
async function availabilityFor(db, ctx, body, series = null) {
  const mode = body.mode || "scheduled";
  if (!["scheduled", "urgent"].includes(mode)) fail(400, "INVALID_MODE");
        const group =
    mode === "urgent" ? dispatchGroup(body.urgent_group) : "all";
  if (
    ctx.role === "customer" &&
    !(mode === "urgent" ? ctx.urgent_enabled : ctx.scheduled_enabled)
  )
    fail(409, "BOOKING_CLOSED");
  const date = dateText(body.date),
    q = await quote(db, ctx, body.items),
    slots = [];
  const requirements = await requirementLines(db, ctx, body.items, { withAnswers: Boolean(series) });
  const zone = await dispatchZone(db, ctx, body.site_id);
  const day = await prepare(db, ctx, date, q, {
    urgent: mode === "urgent",
    urgentGroup: group,
    zone,
    minutes: series ? [integer(body.minute, 0, 1439)] : null,
  });
  for (const minute of day.grid) {
    const best = await day.first(minute, series ? (t) =>
      (!series.branches || series.branches.includes(t.branch_id)) && (!series.team || series.team.technicians.has(t.id)) : undefined);
    if (best)
      slots.push({
        minute,
        start: hhmm(minute),
        available: true,
        ...(best.after_hours_satang ? { after_hours_satang: best.after_hours_satang } : {}),
      });
  }
  return {
    ...q,
    slots,
    timezone: ctx.timezone,
    quote_fingerprint: series && body.visit_quote === true ? visitFingerprint(q, requirements) : hash(JSON.stringify(canonical(q))),
  };
}

const visitFingerprint = (quote, requirements) => hash(JSON.stringify(canonical({ quote, requirements })));
// One booking path for the staff/customer route, contract visits (M04 agreements) and network awards: same availability, same calendar lock, same allocation.
// `extra` may carry contract price overrides (Map service_id -> unit price) and an afterInsert hook that runs inside the same transaction.
async function createBooking(db, ctx, b, extra = {}) {
  const mode = b.mode || "scheduled";
    if (!["scheduled", "urgent"].includes(mode)) fail(400, "INVALID_MODE");
    const group = mode === "urgent" ? dispatchGroup(b.urgent_group) : "all";
    if (
      ctx.role === "customer" &&
      !(mode === "urgent" ? ctx.urgent_enabled : ctx.scheduled_enabled)
    )
      fail(409, "BOOKING_CLOSED");
    // How staff-recorded work was agreed (phone, LINE, walk-in...): evidence kept with the job. A customer request is always APP.
    let intake = (ctx.role === "customer") ? "APP" : null, intakeNote = null;
    if (!(ctx.role === "customer") && b.intake_channel !== undefined && b.intake_channel !== null && b.intake_channel !== "") {
      if (!INTAKE.includes(b.intake_channel)) fail(400, "INVALID_INTAKE_CHANNEL");
      intake = b.intake_channel;
      if (b.intake_note !== undefined && b.intake_note !== null && b.intake_note !== "") intakeNote = text(b.intake_note, 500);
    }
    const customer =
   ctx.role === "customer"
     ? (await ownCustomer(db, ctx)).id
     : uuid(b.customer_id),
      site = uuid(b.site_id);
    if (
      !(
   await db.query(
     "SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2 AND customer_id=$3",
     [ctx.tenant_id, site, customer],
   )
      ).rowCount
    )
      fail(404, "SITE_NOT_FOUND");
    const q = await quote(db, ctx, b.items, extra.prices);
    const isVisitQuote = extra.series && b.visit_quote;
    if (!isVisitQuote && (ctx.role === "customer" || ((extra.series || extra.verifySubmittedQuote) && b.quote_fingerprint !== undefined)) &&
        b.quote_fingerprint !== hash(JSON.stringify(canonical(q)))) fail(409, "QUOTE_CHANGED");
    // Contract visits and Network award conversions carry their terms from the agreement or the accepted quotation (extra.requirements = "exempt").
    const requirementSnapshot = extra.requirements === "exempt" ? [] : await requirementLines(db, ctx, b.items, { withAnswers: true });
    if (isVisitQuote && b.quote_fingerprint !== visitFingerprint(q, requirementSnapshot)) fail(409, "QUOTE_CHANGED");
    for (const line of q.lines)
      if (
   line.asset_id &&
   !(
     await db.query(
       "SELECT 1 FROM assets WHERE tenant_id=$1 AND id=$2 AND site_id=$3",
       [ctx.tenant_id, line.asset_id, site],
     )
   ).rowCount
      )
   fail(404, "ASSET_NOT_FOUND");
    const date = dateText(b.date),
      minute = integer(b.minute, 0, 1439),
      time = await instant(db, ctx, date, minute);
    const local=require("./scheduling/policy").civil(+time.start_at,ctx.timezone);
    if(local.day!==date||local.minute!==minute) fail(409,"NONEXISTENT_LOCAL_TIME");
    if (time.start_at < time.current_time) fail(409, "SLOT_IN_PAST");
    const zone = extra.zone ?? await dispatchZone(db, ctx, site);
    let eligible = await candidates(db, ctx, date, minute, q, {
      urgent: mode === "urgent",
      urgentGroup: group,
      zone,
    });
    if (extra.branchScope) eligible = eligible.filter((t) => extra.branchScope.includes(t.branch_id));
    if (extra.team) eligible = eligible.filter((t) => extra.team.technicians.has(t.id));
    // FF-V5-03: every booking a CUSTOMER makes (own app, storefront, Marketplace, invited customer, mobile app) is a request the shop
    // confirms. The job is written as REQUESTED and the slot is held for the engine's first candidate (a temporary capacity hold) until the
    // shop accepts, declines or proposes another time. Staff record already-agreed work directly (CWF workflow) with its intake evidence.
    const isRequest = ctx.role === "customer";
    let override = null;
    if (b.technician_id && !isRequest) {
      const chosen = uuid(b.technician_id);
      await technicianInScope(db, ctx, chosen);
      eligible = eligible.filter((t) => t.id === chosen);
      if (mode === "scheduled" && !eligible.length) {
        // The chosen technician is busy (overlap/capacity) but would otherwise fit the shop's hours and skills: say so, so the UI can warn.
        // Only an owner may then book over the overlap, with a reason; the database keeps it within this business (allocations guard).
        // Eligible except for overlap? (skills, branch services, territory, hours and capacity still apply.) Otherwise the slot is simply not possible.
        const fit = (await candidates(db, ctx, date, minute, q, { urgent: mode === "urgent", urgentGroup: group, zone, ignoreBusyFor: chosen })).find((t) => t.id === chosen);
        if (!fit) fail(409, "CUSTOMER_SLOT_STALE");
        if (!b.overlap_override) fail(409, "TECHNICIAN_BUSY");
        if (ctx.role !== "owner") fail(403, "OVERRIDE_OWNER_ONLY");
        const reason = typeof b.overlap_override.reason === "string" ? b.overlap_override.reason.trim() : "";
        if (reason.length < 5 || reason.length > 500) fail(400, "OVERRIDE_REASON_REQUIRED");
        override = { reason };
        eligible = [{ id: chosen, after_hours_satang: fit.after_hours_satang }];
      }
    }
    if (mode === "scheduled" && !eligible.length)
      fail(409, "CUSTOMER_SLOT_STALE");
    const fee=eligible[0]?.after_hours_satang||0;
    if (extra.project && fee) fail(409, "PROJECT_PRICE_FIXED");
    if((ctx.role==="customer" || (extra.series && b.after_hours_satang !== undefined)) && fee !== (b.after_hours_satang??0)) fail(409,"AFTER_HOURS_QUOTE_CHANGED");
    eligible=eligible.filter(t=>t.after_hours_satang===fee);
    const candidate = mode === "scheduled" ? eligible[0].id : null;
    const tech = isRequest ? null : candidate;
    // A customer books OWN unless trusted server code (never the request body) passes the acquisition channel, e.g. a Marketplace booking.
    const source = ctx.role === "customer" ? extra.source || "OWN" : b.source || "OWN";
    if (!CHANNELS.includes(source)) fail(400, "INVALID_SOURCE");
    // A repeat booking with the original business is always an OWN job (the database also enforces this).
    const rebook_of = b.rebook_of ? uuid(b.rebook_of) : null;
    if (rebook_of && source !== "OWN") fail(400, "REBOOK_MUST_BE_OWN");
    if (source !== "OWN" && !(await channelActive(db, ctx, source)))
      fail(403, "CHANNEL_INACTIVE");
    // Plan quota for every channel: a full month refuses new jobs and new customer requests alike (so a customer is told at once); a request
    // is counted only when the shop accepts it, and the quota is checked again then (a declined or withdrawn request never consumes it).
    await require("./subscription").jobQuota(db, ctx);
    // Immutable booking snapshot: each line's labels, units, kinds and answers as configured at this moment, with the configuration hash.
    const bookingRequirements = requirementSnapshot.length
      ? { booking: source, lines: requirementSnapshot.map((l) => ({ ...l, name: q.lines[l.line].name })) }
      : {};
    const respondHours = isRequest ? (await db.query("SELECT request_response_hours AS h FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].h : null;
    const job = (
      await db.query(
   `INSERT INTO jobs(tenant_id,customer_id,site_id,technician_id,source,mode,state,start_at,duration_min,buffer_min,units,price_satang,snapshot,urgent_group,allow_time_proposal,after_hours_satang,rebook_of,booking_requirements,
     request_status,requested_start_at,request_respond_by,intake_channel,intake_note,booking_series_id,visit_number)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,CASE WHEN $19::text IS NULL THEN NULL ELSE $8::timestamptz END,
     CASE WHEN $19::text IS NULL THEN NULL ELSE LEAST($8::timestamptz, now()+$20::int*interval '1 hour') END,$21,$22,$23,$24) RETURNING *`,
   [
     ctx.tenant_id,
     customer,
     site,
     tech,
     source,
     mode,
     isRequest
       ? "REQUESTED"
       : tech
       ? "CONFIRMED"
       : eligible.length
         ? "SEARCHING"
         : "ADMIN_FALLBACK",
     time.start_at,
     q.duration_min,
     ctx.buffer_min,
     q.units,
     extra.project ? 0 : integer(q.price_satang+fee,0,2147483647),
     { lines: q.lines, timezone: ctx.timezone, ...(extra.project && { project: extra.project }), ...(extra.team ? { visit_team: { id: extra.team.id, name: extra.team.name } } : {}) },
     group,
     mode === "urgent" && b.allow_time_proposal === true,fee,
     rebook_of,
     bookingRequirements,
     isRequest ? "PENDING" : null,
     respondHours,
     intake,
     intakeNote,
     extra.series?.id ?? null,
     extra.series?.number ?? null,
   ],
      )
    ).rows[0];
    if (isRequest) {
      // Temporary capacity hold: the slot stays taken by this request on the shared calendar until the shop decides (urgent requests have no fixed slot).
      if (candidate) await allocate(db, ctx, job, candidate, { hold: true });
    } else if (tech) await allocate(db, ctx, job, tech, override ? { override: override.reason } : {});
    else
      for (const t of eligible)
   await db.query(
     "INSERT INTO offers(tenant_id,job_id,technician_id,expires_at) VALUES($1,$2,$3,now()+interval '5 minutes')",
     [ctx.tenant_id, job.id, t.id],
   );
    const autoAssigned = Boolean(tech && !b.technician_id);
    if (autoAssigned)
      await db.query(
   "UPDATE jobs SET auto_assigned=true WHERE tenant_id=$1 AND id=$2",
   [ctx.tenant_id, job.id],
      );
    if (extra.afterInsert) await extra.afterInsert(job);
    if (isRequest) {
      await audit(db, ctx, "booking.requested", job.id, { source, mode });
    } else {
      await db.query("SELECT public.record_usage('jobs',$1,1)", [job.id]); // idempotent per job: a retried command cannot consume twice
      await audit(db, ctx, "booking.created", job.id, { source, mode, intake_channel: intake, ...(intakeNote ? { intake_note: intakeNote } : {}) });
      if (override) await audit(db, ctx, "booking.overlap_override", job.id, { technician_id: tech, reason: override.reason });
    }
    job.auto_assigned = autoAssigned;
    return job;
}
function canCancelJobState(state) {
  return ["CONFIRMED", "EN_ROUTE", "SEARCHING", "ADMIN_FALLBACK", "REQUESTED"].includes(state);
}

async function cancelJob(db, ctx, job, reason) {
  const args = [ctx.tenant_id, job.id];
  const update = () => db.query(
    "UPDATE jobs SET state='CANCELLED',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *", args);
  // 077 reuses the signed cancellation path of 071 for confirmed instant bookings.
  const projectCancellation = isMarketplaceSeries(job) ||
    (job.source === "MARKETPLACE" && job.request_status === "ACCEPTED" && job.booking_series_id == null);
  const { rows: [cancelled] } = await (projectCancellation ? withEvent(db, "marketplace_series_change", update) : update());
  await db.query("UPDATE allocations SET active=false WHERE tenant_id=$1 AND job_id=$2 AND active", args);
  await db.query("UPDATE offers SET status='cancelled' WHERE tenant_id=$1 AND job_id=$2 AND status='pending'", args);
  if (job.source === "JOB_EXCHANGE" && job.engagement_id) await require("./exchange").releaseCancelledBooking(db,ctx,job,reason);
  await audit(db, ctx, "job.cancel", job.id, { from: job.state, to: "CANCELLED", reason });
  return cancelled;
}

const isMarketplaceSeries = (job) => job.source === "MARKETPLACE" && job.booking_series_id != null;

async function rescheduleSlot(db, ctx, job, date, minute, proposedBy = null, branches = null) {
  const eligible = (await candidates(db, { ...ctx, buffer_min: job.buffer_min }, date, minute, { ...job, lines: job.snapshot.lines }, {
    ignoreJob: job.id, urgent: job.mode === "urgent", urgentGroup: job.urgent_group, zone: await dispatchZone(db, ctx, job.site_id),
  })).filter((t) => (!branches || branches.includes(t.branch_id)) &&
    (!(isMarketplaceSeries(job) || job.snapshot.project) || t.after_hours_satang === job.after_hours_satang));
  const required = proposedBy || (job.snapshot.visit_team ? job.technician_id : null);
  const chosen = required ? eligible.find((t) => t.id === required) : eligible.find((t) => t.id === job.technician_id) || eligible[0];
  if (!chosen) fail(409, "CUSTOMER_SLOT_STALE");
  return chosen;
}

async function applyReschedule(db, ctx, job, chosen, fee, acceptedByTech = false, { preview = false } = {}) {
  if (chosen.after_hours_satang !== fee || (isMarketplaceSeries(job) && fee !== job.after_hours_satang))
    fail(409, "AFTER_HOURS_QUOTE_CHANGED");
  await allocate(db, ctx, { ...job, start_at: chosen.start_at, after_hours_satang: fee }, chosen.id);
  const update = () => db.query(
    "UPDATE jobs SET start_at=$3,technician_id=$4,price_satang=price_satang-after_hours_satang+$6,after_hours_satang=$6,state='CONFIRMED',technician_accepted=$5,arrival_acknowledged_at=NULL,arrival_acknowledged_by=NULL,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2",
    [ctx.tenant_id, job.id, chosen.start_at, chosen.id, acceptedByTech, fee]);
  if (isMarketplaceSeries(job)) await withEvent(db, preview ? "marketplace_series_preview" : "marketplace_series_change", update);
  else await update();
}

async function decideReschedule(db, ctx, job, proposalId, accept) {
  const { rows: [p] } = await db.query(
    "SELECT *,proposed_date::text AS date FROM reschedule_proposals WHERE tenant_id=$1 AND job_id=$2 AND id=$3 AND status='PROPOSED' AND expires_at>now() FOR UPDATE",
    [ctx.tenant_id, job.id, uuid(proposalId)]);
  if (!p || p.job_version !== job.version) fail(409, "PROPOSAL_EXPIRED_OR_STALE");
  if (p.proposed_by_tech ? !p.selected_at || job.state !== "ADMIN_FALLBACK" : job.state !== "CONFIRMED") fail(409, "INVALID_TRANSITION");
  if (typeof accept !== "boolean") fail(400, "DECISION_REQUIRED");
  const status = accept ? "APPLIED" : "DECLINED";
  if (accept) {
    const chosen = await rescheduleSlot(db, ctx, job, p.date, p.proposed_minute, p.proposed_by_tech);
    await applyReschedule(db, ctx, job, chosen, p.after_hours_satang, Boolean(p.proposed_by_tech));
  }
  await db.query("UPDATE reschedule_proposals SET status=$4 WHERE tenant_id=$1 AND job_id=$2 AND id=$3", [ctx.tenant_id, job.id, p.id, status]);
  await audit(db, ctx, accept ? "reschedule.applied" : "reschedule.declined", job.id, { proposal_id: p.id });
  return { id: p.id, status };
}

function installJobs(route, { now = () => new Date(), pool = null, limits = {} } = {}) {
  const actorPerMinute = limits.availabilityPerActorPerMinute ?? 60;
  const tenantPerMinute = limits.availabilityPerTenantPerMinute ?? 600;
  // Counters use the pool (outside the request transaction) so they persist even if the request fails.
  async function availabilityQuota(ctx) {
    if (!pool) return;
    await rateLimit(pool, `availability:actor:${ctx.tenant_id}:${ctx.user_id}`, actorPerMinute, 60, "AVAILABILITY_RATE_LIMITED");
    await rateLimit(pool, `availability:tenant:${ctx.tenant_id}`, tenantPerMinute, 60, "AVAILABILITY_RATE_LIMITED");
  }
  route("get", "/api/duration-presets", staff, async () => durationPresets);
  route(
    "post",
    "/api/availability",
    [...staff, "customer"],
    async (db, req, ctx) => {
      await availabilityQuota(ctx);
      if (req.body?.visit_quote === true) {
        const branches = await require("./branches").branchScope(db, ctx);
        if (req.body.team_id != null && ctx.role !== "owner") fail(403, "ROLE_FORBIDDEN");
        const team = req.body.team_id ? await require("./workforce").bookingTeam(db, ctx, req.body.team_id, branches) : null;
        return availabilityFor(db, ctx, req.body, { branches, team });
      }
      return availabilityFor(db, ctx, req.body);
    },
    { heavy: true },
  );
  route(
    "get",
    "/api/jobs",
    [...staff, "customer", "technician"],
    async (db, req, ctx) => {
      const customer =
        ctx.role === "customer" ? (await ownCustomer(db, ctx)).id : null;
      const branches = await require("./branches").branchScope(db, ctx);
      if (ctx.role !== "technician") await require("./booking-requests").expireRequests(db, ctx, { customerId: customer, branches });
      // FF-V5-03 calendar warnings: overlap (an owner override sharing the technician's time), late start, overrun past the planned end.
      return (
        await db.query(
          `SELECT j.*,c.name AS customer_name,s.name AS site_name,s.address,u.name AS technician_name,
      a.overlap_override,(j.state='REQUESTED') AS is_request,
      (a.active AND j.state NOT IN ('CANCELLED','ACCEPTED') AND EXISTS(SELECT 1 FROM allocations o WHERE o.tenant_id=j.tenant_id AND o.technician_id=a.technician_id AND o.active AND o.job_id<>j.id
         AND tstzrange(o.start_at,o.busy_end_at,'[)') && tstzrange(a.start_at,a.busy_end_at,'[)'))) AS overlap,
      (j.state='CONFIRMED' AND j.start_at < now()-interval '15 minutes') AS late_start,
      (j.state IN ('IN_PROGRESS','PAUSED') AND j.start_at+j.duration_min*interval '1 minute' < now()) AS overrun
    FROM jobs j JOIN customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id JOIN sites s ON s.tenant_id=j.tenant_id AND s.id=j.site_id LEFT JOIN users u ON u.id=j.technician_id
    LEFT JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id AND a.active
    WHERE j.tenant_id=$1 AND ($2::uuid IS NULL OR j.customer_id=$2) AND ($3::uuid IS NULL OR j.technician_id=$3)
      AND ($4::uuid[] IS NULL OR j.branch_id IS NULL OR j.branch_id=ANY($4)) ORDER BY j.start_at DESC LIMIT 200`,
          [
            ctx.tenant_id,
            customer,
            ctx.role === "technician" ? ctx.user_id : null,
            branches,
          ],
        )
      ).rows;
    },
  );
  route(
    "get",
    "/api/jobs/:id",
    [...staff, "customer", "technician"],
    async (db, req, ctx) => {
      const job = await jobFor(db, ctx, req.params.id);
      const evidence = (
        await db.query(
          "SELECT id,note,checklist,photo_type,created_at FROM work_evidence WHERE tenant_id=$1 AND job_id=$2 ORDER BY created_at",
          [ctx.tenant_id, job.id],
        )
      ).rows;
      const quotes = (
        await db.query(
          "SELECT * FROM change_quotes WHERE tenant_id=$1 AND job_id=$2 ORDER BY created_at",
          [ctx.tenant_id, job.id],
        )
      ).rows;
      const reschedules = (
        await db.query(
          "SELECT id,job_version,proposed_date::text,proposed_minute,status,reason,expires_at,after_hours_satang,proposed_by_tech IS NOT NULL AS offered_time,selected_at,CASE WHEN $3 THEN (SELECT name FROM users WHERE id=proposed_by_tech) END AS technician_name FROM reschedule_proposals WHERE tenant_id=$1 AND job_id=$2 AND ($3 OR proposed_by_tech IS NULL OR selected_at IS NOT NULL) ORDER BY created_at",
          [ctx.tenant_id, job.id, staff.includes(ctx.role)],
        )
      ).rows;
      const location = (
        await db.query(
          "SELECT name,address,latitude,longitude FROM sites WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, job.site_id],
        )
      ).rows[0];
      // Staff need to know whether the customer can confirm in the app or whether a staff-recorded confirmation is the only route.
      const customer_app_account = staff.includes(ctx.role)
        ? (await db.query("SELECT user_id IS NOT NULL AS a FROM customers WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, job.customer_id])).rows[0]?.a === true
        : undefined;
      return { ...job, location, evidence, quotes, reschedules, customer_app_account };
    },
  );
  route("post", "/api/jobs", [...staff, "customer"], async (db, req, ctx) => {
    await calendarLock(db, ctx);
    return idempotent(db, req, ctx, async () => {
      // Direct staff intake may omit a preview. When provided it must still match the stored catalogue.
      const extra = req.body.agreement_id ? await require("./agreements").bookingExtra(db, ctx, req.body) : { verifySubmittedQuote: true };
      return createBooking(db, ctx, req.body, extra);
    });
  });
  route("post", "/api/jobs/:id/assign", staff, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await jobFor(db, ctx, req.params.id, { lock: true });
    return idempotent(db, req, ctx, async () => {
      if (job.transfer_status) fail(409, "JOB_TRANSFERRED");
      if (!["CONFIRMED", "SEARCHING", "ADMIN_FALLBACK"].includes(job.state))
        fail(409, "INVALID_TRANSITION");
      const when = await dateMinute(db, ctx, job),
        id = uuid(req.body.technician_id);
      if (job.snapshot.visit_team) {
        const team = await require("./workforce").bookingTeam(db, ctx, job.snapshot.visit_team.id, await require("./branches").branchScope(db, ctx), { existing: true });
        if (!team.technicians.has(id)) fail(409, "TECHNICIAN_OUTSIDE_VISIT_TEAM");
      }
      const eligible = await candidates(
        db,
        { ...ctx, buffer_min: job.buffer_min },
        when.date,
        when.minute,
        { ...job, lines: job.snapshot.lines },
        { ignoreJob: job.id, publicOnly: false, urgent:job.mode==="urgent",urgentGroup:job.urgent_group,zone:await dispatchZone(db,ctx,job.site_id) },
      );
      // FF-V5-03: a busy technician who otherwise fits is reported as TECHNICIAN_BUSY so the shop is warned; only the owner may then
      // assign over the overlap with a reason (same business only, enforced by the database guard).
      let override = null;
      if (!eligible.some((t) => t.id === id)) {
        await technicianInScope(db, ctx, id);
        const fit = (await candidates(db, { ...ctx, buffer_min: job.buffer_min }, when.date, when.minute, { ...job, lines: job.snapshot.lines },
          { ignoreJob: job.id, publicOnly: false, urgent: job.mode === "urgent", urgentGroup: job.urgent_group, zone: await dispatchZone(db, ctx, job.site_id), ignoreBusyFor: id })).find((t) => t.id === id);
        if (!fit || fit.after_hours_satang !== (job.after_hours_satang || 0)) fail(409, "CUSTOMER_SLOT_STALE");
        if (!req.body.overlap_override) fail(409, "TECHNICIAN_BUSY");
        if (ctx.role !== "owner") fail(403, "OVERRIDE_OWNER_ONLY");
        const reason = typeof req.body.overlap_override.reason === "string" ? req.body.overlap_override.reason.trim() : "";
        if (reason.length < 5 || reason.length > 500) fail(400, "OVERRIDE_REASON_REQUIRED");
        override = reason;
      } else {
        const scope = await require("./branches").branchScope(db, ctx);
        if (scope && !eligible.find((t) => t.id === id)?.branch_id) fail(403, "BRANCH_SCOPE_FORBIDDEN");
        if (scope && !scope.includes(eligible.find((t) => t.id === id).branch_id)) fail(403, "BRANCH_SCOPE_FORBIDDEN");
      }
      await allocate(db, ctx, job, id, override ? { override } : {});
      if (override) await audit(db, ctx, "booking.overlap_override", job.id, { technician_id: id, reason: override });
      const r = await db.query(
        "UPDATE jobs SET technician_id=$3,state='CONFIRMED',technician_accepted=false,auto_assigned=false,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
        [ctx.tenant_id, job.id, id],
      );
      await db.query(
        "UPDATE offers SET status='cancelled' WHERE tenant_id=$1 AND job_id=$2 AND status='pending'",
        [ctx.tenant_id, job.id],
      );
      await audit(db, ctx, "job.assigned", job.id, { technician_id: id });
      await require("./network").onAssigned(db, ctx, r.rows[0], id);
      return r.rows[0];
    });
  });
  route(
    "post",
    "/api/jobs/:id/reschedule",
    [...staff, "customer"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, async () => {
        if (job.state !== "CONFIRMED") fail(409, "INVALID_TRANSITION");
        const date = dateText(req.body.date), minute = integer(req.body.minute, 0, 1439);
        const chosen = await rescheduleSlot(db, ctx, job, date, minute);
        await db.query(
          "UPDATE reschedule_proposals SET status='SUPERSEDED' WHERE tenant_id=$1 AND job_id=$2 AND status='PROPOSED'",
          [ctx.tenant_id, job.id],
        );
        const r = await db.query(
          "INSERT INTO reschedule_proposals(tenant_id,job_id,job_version,proposed_date,proposed_minute,reason,after_hours_satang) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,status",
          [
            ctx.tenant_id,
            job.id,
            job.version,
            date,
            minute,
            text(req.body.reason, 1000), chosen.after_hours_satang,
          ],
        );
        await audit(db, ctx, "reschedule.proposed", job.id, {
          proposal_id: r.rows[0].id,
        });
        return r.rows[0];
      });
    },
  );
  route(
    "post",
    "/api/jobs/:id/offer-time",
    ["technician"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, {
        lock: true,
        offer: true,
      });
      return idempotent(db, req, ctx, async () => {
        if (
          !job.allow_time_proposal ||
          !["SEARCHING", "ADMIN_FALLBACK"].includes(job.state)
        )
          fail(409, "OFFER_NOT_AVAILABLE");
        const offer = await db.query(
          "SELECT 1 FROM offers WHERE tenant_id=$1 AND job_id=$2 AND technician_id=$3 AND status='pending' AND expires_at>now()",
          [ctx.tenant_id, job.id, ctx.user_id],
        );
        if (!offer.rowCount) fail(409, "OFFER_NOT_AVAILABLE");
        const date = dateText(req.body.date),
          minute = integer(req.body.minute, 0, 1439);
        const options = {
          urgent: true,
          urgentGroup: job.urgent_group,
          zone: await dispatchZone(db, ctx, job.site_id),
        };
        const eligible = await candidates(
          db,
          { ...ctx, buffer_min: job.buffer_min },
          date,
          minute,
          { ...job, lines: job.snapshot.lines },
          options,
        );
        const tech = eligible.find((row) => row.id === ctx.user_id);
        if (!tech || +tech.start_at === +job.start_at)
          fail(409, "ALTERNATE_TIME_UNAVAILABLE");
        await db.query(
          "UPDATE offers SET status='declined' WHERE tenant_id=$1 AND job_id=$2 AND technician_id=$3 AND status='pending'",
          [ctx.tenant_id, job.id, ctx.user_id],
        );
        let proposalVersion = job.version;
        if (job.state === "SEARCHING") {
          await db.query(
            "UPDATE jobs SET state='ADMIN_FALLBACK',version=version+1 WHERE tenant_id=$1 AND id=$2",
            [ctx.tenant_id, job.id],
          );
          proposalVersion++;
        }
        const result = await db.query(
          "INSERT INTO reschedule_proposals(tenant_id,job_id,job_version,proposed_date,proposed_minute,reason,proposed_by_tech,after_hours_satang) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [
            ctx.tenant_id,
            job.id,
            proposalVersion,
            date,
            minute,
            text(req.body.reason, 1000),
            ctx.user_id,tech.after_hours_satang,
          ],
        );
        await audit(db, ctx, "offer.time_proposed", job.id, {
          proposal_id: result.rows[0].id,
        });
        return result.rows[0];
      });
    },
  );
  route(
    "post",
    "/api/jobs/:id/reschedule/:proposalId/select",
    ["owner", "admin"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, async () => {
        if (job.state !== "ADMIN_FALLBACK") fail(409, "INVALID_TRANSITION");
        const result = await db.query(
          "UPDATE reschedule_proposals SET selected_at=now() WHERE tenant_id=$1 AND job_id=$2 AND id=$3 AND job_version=$4 AND proposed_by_tech IS NOT NULL AND selected_at IS NULL AND status='PROPOSED' AND expires_at>now() RETURNING id",
          [ctx.tenant_id, job.id, uuid(req.params.proposalId), job.version],
        );
        if (!result.rowCount) fail(409, "PROPOSAL_EXPIRED_OR_STALE");
        await db.query(
          "UPDATE reschedule_proposals SET status='SUPERSEDED' WHERE tenant_id=$1 AND job_id=$2 AND id<>$3 AND status='PROPOSED'",
          [ctx.tenant_id, job.id, result.rows[0].id],
        );
        await db.query(
          "UPDATE offers SET status='cancelled' WHERE tenant_id=$1 AND job_id=$2 AND status='pending'",
          [ctx.tenant_id, job.id],
        );
        await audit(db, ctx, "offer.time_selected", job.id, {
          proposal_id: result.rows[0].id,
        });
        return result.rows[0];
      });
    },
  );
  route(
    "post",
    "/api/jobs/:id/reschedule/:proposalId/decision",
    ["customer"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, () => decideReschedule(db, ctx, job, req.params.proposalId, req.body.accept));
    },
  );
  route(
    "post",
    "/api/jobs/:id/transition",
    [...staff, "technician", "customer"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, async () => {
        if (job.transfer_status) fail(409,"JOB_TRANSFERRED");
        const action = req.body.action;
        if (action === "acknowledge_arrival") {
          if (ctx.role !== "customer" || job.state !== "EN_ROUTE")
            fail(403, "CUSTOMER_ARRIVAL_ACK_REQUIRED");
          const r = await db.query(
            "UPDATE jobs SET arrival_acknowledged_at=now(),arrival_acknowledged_by=$3,arrival_ack_method='CUSTOMER',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
            [ctx.tenant_id, job.id, ctx.user_id],
          );
          await audit(db, ctx, "arrival.acknowledged", job.id, {
            scope_version: job.version,
            price_satang: job.price_satang,
          });
          return r.rows[0];
        }
        // M08: "alternate reviewed evidence" (Blueprint V2 §7.2) for a customer who has NO app account (booked by phone or walk-in, the CWF admin flow).
        // Only owner/admin/dispatcher, never the technician doing the work; a reviewed evidence note is mandatory; a customer with an account must act in the app.
        if (action === "record_arrival" || action === "record_acceptance") {
          if (!["owner", "admin", "dispatcher"].includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
          const account = (await db.query("SELECT user_id FROM customers WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, job.customer_id])).rows[0];
          if (account?.user_id) fail(409, "CUSTOMER_APP_ACTION_REQUIRED");
          const note = typeof req.body.note === "string" ? req.body.note.trim() : "";
          if (note.length < 3 || note.length > 500) fail(400, "EVIDENCE_NOTE_REQUIRED");
          if (action === "record_arrival") {
            if (job.state !== "EN_ROUTE" || job.arrival_acknowledged_at) fail(409, "INVALID_TRANSITION");
            const r = await db.query(
              "UPDATE jobs SET arrival_acknowledged_at=now(),arrival_acknowledged_by=$3,arrival_ack_method='STAFF_RECORDED',arrival_ack_note=$4,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
              [ctx.tenant_id, job.id, ctx.user_id, note],
            );
            await audit(db, ctx, "arrival.acknowledged", job.id, { scope_version: job.version, price_satang: job.price_satang, method: "STAFF_RECORDED", note });
            return r.rows[0];
          }
          if (job.state !== "COMPLETION_SUBMITTED") fail(409, "INVALID_TRANSITION");
          const r = await db.query(
            "UPDATE jobs SET state='ACCEPTED',acceptance_method='STAFF_RECORDED',acceptance_note=$4,accepted_by=$3,accepted_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
            [ctx.tenant_id, job.id, ctx.user_id, note],
          );
          // Same audit action as the customer's own approval, so warranty issuance, retention and the completion notice follow unchanged.
          await audit(db, ctx, "job.approve", job.id, { from: job.state, to: "ACCEPTED", method: "STAFF_RECORDED", note });
          return r.rows[0];
        }
        if (action === "accept_assignment") {
          if (ctx.role !== "technician" || job.state !== "CONFIRMED")
            fail(403, "ROLE_OR_STATE_FORBIDDEN");
          const r = await db.query(
            "UPDATE jobs SET technician_accepted=true,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
            [ctx.tenant_id, job.id],
          );
          await audit(db, ctx, "assignment.accepted", job.id);
          return r.rows[0];
        }
        const transitions = {
          travel: ["CONFIRMED", "EN_ROUTE"],
          checkin: ["EN_ROUTE", "IN_PROGRESS"],
          pause: ["IN_PROGRESS", "PAUSED"],
          resume: ["PAUSED", "IN_PROGRESS"],
          complete: ["IN_PROGRESS", "COMPLETION_SUBMITTED"],
          approve: ["COMPLETION_SUBMITTED", "ACCEPTED"],
        };
        let next;
        if (action === "cancel") {
          if (!["owner", "admin", "dispatcher", "customer"].includes(ctx.role))
            fail(403, "ROLE_FORBIDDEN");
          if (job.state === "CANCELLED") return job;
          // An open request is withdrawn by the customer; the shop answers it with decline (or accept / propose a time) instead.
          if (job.state === "REQUESTED" && ctx.role !== "customer") fail(409, "USE_REQUEST_DECISION");
          if (!canCancelJobState(job.state)) fail(409, "INVALID_TRANSITION");
          text(req.body.reason, 1000);
          if (job.state === "REQUESTED") return require("./booking-requests").withdrawRequest(db, ctx, job, req.body.reason);
          return cancelJob(db, ctx, job, req.body.reason);
        } else {
          const pair = transitions[action];
          if (!pair || job.state !== pair[0]) fail(409, "INVALID_TRANSITION");
          next = pair[1];
          if (action === "approve") {
            if (ctx.role !== "customer")
              fail(403, "CUSTOMER_APPROVAL_REQUIRED");
          } else if (ctx.role !== "technician" || !job.technician_accepted)
            fail(403, "ASSIGNED_ACCEPTED_TECHNICIAN_REQUIRED");
          if (action === "travel") {
            const scheduled = await dateMinute(db, ctx, job);
            const today = new Intl.DateTimeFormat("en-CA", {
              timeZone: ctx.timezone,
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(now());
            if (scheduled.date !== today) fail(409, "SCHEDULED_DATE_REQUIRED");
          }
          if (action === "checkin" && !job.arrival_acknowledged_at)
            fail(409, "CUSTOMER_ARRIVAL_ACK_REQUIRED");
          if (["pause", "resume"].includes(action)) text(req.body.reason, 1000);
          if (action === "complete") {
            if (
              !(
                await db.query(
                  'SELECT 1 FROM work_evidence WHERE tenant_id=$1 AND job_id=$2 AND photo IS NOT NULL AND checklist @> \'{"safety":true,"service":true,"cleanup":true}\'::jsonb',
                  [ctx.tenant_id, job.id],
                )
              ).rowCount
            )
              fail(409, "COMPLETION_EVIDENCE_REQUIRED");
            if (
              (
                await db.query(
                  "SELECT 1 FROM change_quotes WHERE tenant_id=$1 AND job_id=$2 AND status='PROPOSED' AND expires_at>now()",
                  [ctx.tenant_id, job.id],
                )
              ).rowCount
            )
              fail(409, "QUOTE_DECISION_REQUIRED");
          }
        }
        const r = await db.query(
          next === "ACCEPTED"
            ? "UPDATE jobs SET state=$3,acceptance_method='CUSTOMER',accepted_by=$4,accepted_at=now(),version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *"
            : "UPDATE jobs SET state=$3,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
          next === "ACCEPTED" ? [ctx.tenant_id, job.id, next, ctx.user_id] : [ctx.tenant_id, job.id, next],
        );
        // Completion/approval deliberately retain the booked travel buffer.
        await audit(db, ctx, `job.${action}`, job.id, {
          from: job.state,
          to: next,
          reason: req.body.reason || null,
        });
        return r.rows[0];
      });
    },
  );
  route(
    "post",
    "/api/jobs/:id/evidence",
    ["technician"],
    async (db, req, ctx) => {
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, async () => {
        if (job.state !== "IN_PROGRESS") fail(409, "INVALID_TRANSITION");
        const b = req.body,
          checklist = b.checklist;
        if (
          !checklist ||
          ["safety", "service", "cleanup"].some(
            (k) => typeof checklist[k] !== "boolean",
          )
        )
          fail(400, "CHECKLIST_REQUIRED");
        let photo = null,
          type = null;
        if (b.photo_base64) {
          if (
            typeof b.photo_base64 !== "string" ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(b.photo_base64)
          )
            fail(400, "INVALID_PHOTO");
          photo = Buffer.from(b.photo_base64, "base64");
          if (photo.length > 1048576) fail(413, "PHOTO_TOO_LARGE");
          type = photo
            .subarray(0, 8)
            .equals(Buffer.from("89504e470d0a1a0a", "hex"))
            ? "image/png"
            : photo[0] === 255 && photo[1] === 216 && photo[2] === 255
              ? "image/jpeg"
              : null;
          if (!type) fail(400, "INVALID_PHOTO");
        }
        const r = await db.query(
          "INSERT INTO work_evidence(tenant_id,job_id,actor_id,note,checklist,photo,photo_type) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,job_id,note,checklist,photo_type,created_at",
          [
            ctx.tenant_id,
            job.id,
            ctx.user_id,
            text(b.note, 4000),
            Object.fromEntries(
              ["safety", "service", "cleanup"].map((k) => [k, checklist[k]]),
            ),
            photo,
            type,
          ],
        );
        await audit(db, ctx, "evidence.created", job.id, {
          evidence_id: r.rows[0].id,
        });
        return r.rows[0];
      });
    },
  );
  route(
    "get",
    "/api/jobs/:id/evidence/:evidenceId",
    [...staff, "customer", "technician"],
    async (db, req, ctx) => {
      const job = await jobFor(db, ctx, req.params.id);
      const r = await db.query(
        "SELECT id,note,checklist,photo_type,encode(photo,'base64') AS photo_base64 FROM work_evidence WHERE tenant_id=$1 AND job_id=$2 AND id=$3",
        [ctx.tenant_id, job.id, uuid(req.params.evidenceId)],
      );
      if (!r.rowCount) fail(404, "NOT_FOUND");
      return r.rows[0];
    },
  );
  route(
    "post",
    "/api/jobs/:id/quotes",
    [...staff, "technician"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, async () => {
        if (job.state !== "IN_PROGRESS") fail(409, "INVALID_TRANSITION");
        if (job.snapshot.project) fail(409, "PROJECT_PRICE_FIXED");
        const delta = integer(req.body.delta_satang, 0, 100000000),
          extra = integer(req.body.extra_min, 0, 720);
        let afterHoursChange = 0;
        if (extra) {
          // The extended job must still fit the technician's effective schedule and calendar.
          const extended = { ...job, duration_min: integer(job.duration_min + extra, 1, 1440) };
          const fit = await placement(db, ctx, extended, job.technician_id);
          if (!fit) fail(409, "QUOTE_OUTSIDE_SCHEDULE");
          const free = (
            await db.query(
              "SELECT public.resource_available($1,$2,$2::timestamptz+$3*interval '1 minute',$4) AS ok",
              [job.technician_id, job.start_at, extended.duration_min + job.buffer_min, job.id],
            )
          ).rows[0].ok;
          if (!free) fail(409, "QUOTE_OUTSIDE_SCHEDULE");
          afterHoursChange = Math.max(0, fit.fee - (job.after_hours_satang || 0));
        }
        integer(job.price_satang + delta + afterHoursChange, 0, 2147483647);
        await db.query(
          "UPDATE change_quotes SET status='SUPERSEDED' WHERE tenant_id=$1 AND job_id=$2 AND status='PROPOSED'",
          [ctx.tenant_id, job.id],
        );
        const r = await db.query(
          "INSERT INTO change_quotes(tenant_id,job_id,reason,delta_satang,extra_min,after_hours_change_satang) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
          [ctx.tenant_id, job.id, text(req.body.reason, 1000), delta, extra, afterHoursChange],
        );
        await audit(db, ctx, "quote.proposed", job.id, {
          quote_id: r.rows[0].id,
        });
        return r.rows[0];
      });
    },
  );
  route(
    "post",
    "/api/jobs/:id/quotes/:quoteId/decision",
    ["customer"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const job = await jobFor(db, ctx, req.params.id, { lock: true });
      return idempotent(db, req, ctx, async () => {
        if (job.state !== "IN_PROGRESS") fail(409, "INVALID_TRANSITION");
        const qr = await db.query(
          "SELECT * FROM change_quotes WHERE tenant_id=$1 AND job_id=$2 AND id=$3 AND status='PROPOSED' AND expires_at>now() FOR UPDATE",
          [ctx.tenant_id, job.id, uuid(req.params.quoteId)],
        );
        if (!qr.rowCount) fail(409, "QUOTE_EXPIRED_OR_DECIDED");
        const q = qr.rows[0];
        if (typeof req.body.accept !== "boolean")
          fail(400, "DECISION_REQUIRED");
        if (req.body.accept) {
          integer(job.duration_min + q.extra_min, 1, 1440);
          integer(job.price_satang + q.delta_satang + q.after_hours_change_satang, 0, 2147483647);
          // Extensions are re-validated in this transaction; a fee that differs from the quote is refused,
          // never applied silently. A quote without extra time keeps the booked schedule and fee snapshot.
          if (q.extra_min) await allocate(
            db,
            ctx,
            {
              ...job,
              duration_min: job.duration_min + q.extra_min,
              after_hours_satang: (job.after_hours_satang || 0) + q.after_hours_change_satang,
            },
            job.technician_id,
          );
          await db.query(
            "UPDATE jobs SET duration_min=duration_min+$3,price_satang=price_satang+$4+$5,after_hours_satang=after_hours_satang+$5,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2",
            [ctx.tenant_id, job.id, q.extra_min, q.delta_satang, q.after_hours_change_satang],
          );
        }
        const r = await db.query(
          "UPDATE change_quotes SET status=$4 WHERE tenant_id=$1 AND job_id=$2 AND id=$3 RETURNING *",
          [
            ctx.tenant_id,
            job.id,
            q.id,
            req.body.accept ? "APPLIED" : "DECLINED",
          ],
        );
        await audit(
          db,
          ctx,
          req.body.accept ? "quote.applied" : "quote.declined",
          job.id,
          { quote_id: q.id },
        );
        return r.rows[0];
      });
    },
  );
  route(
    "post",
    "/api/technicians/ready",
    ["technician"],
    async (db, req, ctx) => {
      if (typeof req.body.ready !== "boolean") fail(400, "INVALID_READY");
      const r = await db.query(
        "UPDATE technicians SET urgent_ready_until=CASE WHEN $3 THEN now()+interval '4 hours' ELSE NULL END WHERE tenant_id=$1 AND id=$2 RETURNING urgent_ready_until",
        [ctx.tenant_id, ctx.user_id, req.body.ready],
      );
      if (!r.rowCount) fail(404, "TECHNICIAN_PROFILE_REQUIRED");
      await audit(db, ctx, "technician.readiness", ctx.user_id, {
        ready: req.body.ready,
      });
      return r.rows[0];
    },
  );
  route(
    "get",
    "/api/offers",
    ["technician"],
    async (db, req, ctx) =>
      (
        await db.query(
          `SELECT o.id,o.job_id,o.expires_at,j.version AS job_version,j.allow_time_proposal,j.start_at,j.duration_min,
            jsonb_build_object('lines',(SELECT jsonb_agg(jsonb_build_object('name',line->>'name','quantity',line->'quantity') ORDER BY position)
              FROM jsonb_array_elements(j.snapshot->'lines') WITH ORDINALITY AS items(line,position))) AS snapshot
           FROM offers o JOIN jobs j ON j.tenant_id=o.tenant_id AND j.id=o.job_id WHERE o.tenant_id=$1 AND o.technician_id=$2 AND o.status='pending' AND o.expires_at>now() AND j.state IN ('SEARCHING','ADMIN_FALLBACK') ORDER BY o.expires_at`,
          [ctx.tenant_id, ctx.user_id],
        )
      ).rows,
  );
  route("post", "/api/jobs/:id/offer", ["technician"], async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await jobFor(db, ctx, req.params.id, {
      lock: true,
      offer: true,
    });
    return idempotent(db, req, ctx, async () => {
      await expireOffers(db, ctx, job.id);
      const offer = await db.query(
        "SELECT id FROM offers WHERE tenant_id=$1 AND job_id=$2 AND technician_id=$3 AND status='pending' AND expires_at>now() FOR UPDATE",
        [ctx.tenant_id, job.id, ctx.user_id],
      );
      if (
        !offer.rowCount ||
        !["SEARCHING", "ADMIN_FALLBACK"].includes(job.state)
      )
        fail(409, "OFFER_NOT_AVAILABLE");
      if (typeof req.body.accept !== "boolean") fail(400, "DECISION_REQUIRED");
      if (req.body.accept) {
        const when = await dateMinute(db, ctx, job),
          eligible = await candidates(
            db,
            { ...ctx, buffer_min: job.buffer_min },
            when.date,
            when.minute,
            { ...job, lines: job.snapshot.lines },
            {
              urgent: true,
              urgentGroup: job.urgent_group,
              zone: await dispatchZone(db, ctx, job.site_id),
            },
          );
        if (!eligible.some((t) => t.id === ctx.user_id))
          fail(409, "CUSTOMER_SLOT_STALE");
        await allocate(db, ctx, job, ctx.user_id);
        await db.query(
          "UPDATE jobs SET state='CONFIRMED',technician_id=$3,technician_accepted=true,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, job.id, ctx.user_id],
        );
        await db.query(
          "UPDATE offers SET status=CASE WHEN technician_id=$3 THEN 'accepted' ELSE 'cancelled' END WHERE tenant_id=$1 AND job_id=$2 AND status='pending'",
          [ctx.tenant_id, job.id, ctx.user_id],
        );
      } else {
        await db.query(
          "UPDATE offers SET status='declined' WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, offer.rows[0].id],
        );
        await expireOffers(db, ctx, job.id);
      }
      await audit(
        db,
        ctx,
        req.body.accept ? "offer.accepted" : "offer.declined",
        job.id,
      );
      return { id: job.id, accepted: req.body.accept };
    });
  });
  route("post", "/api/jobs/:id/dispatch", staff, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const job = await jobFor(db, ctx, req.params.id, { lock: true });
    return idempotent(db, req, ctx, async () => {
      if (!["SEARCHING", "ADMIN_FALLBACK"].includes(job.state))
        fail(409, "INVALID_TRANSITION");
      const when = await dateMinute(db, ctx, job),
        eligible = await candidates(
          db,
          { ...ctx, buffer_min: job.buffer_min },
          when.date,
          when.minute,
          { ...job, lines: job.snapshot.lines },
          {
            urgent: true,
            urgentGroup: job.urgent_group,
            zone: await dispatchZone(db, ctx, job.site_id),
          },
        );
      await db.query(
        "UPDATE offers SET status='cancelled' WHERE tenant_id=$1 AND job_id=$2 AND status='pending'",
        [ctx.tenant_id, job.id],
      );
      for (const tech of eligible)
        await db.query(
          "INSERT INTO offers(tenant_id,job_id,technician_id,expires_at) VALUES($1,$2,$3,now()+interval '5 minutes') ON CONFLICT(tenant_id,job_id,technician_id) DO UPDATE SET status='pending',expires_at=EXCLUDED.expires_at",
          [ctx.tenant_id, job.id, tech.id],
        );
      await db.query(
        "UPDATE jobs SET state=$3,version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2",
        [
          ctx.tenant_id,
          job.id,
          eligible.length ? "SEARCHING" : "ADMIN_FALLBACK",
        ],
      );
      await audit(db, ctx, "dispatch.rebroadcast", job.id, {
        offer_count: eligible.length,
      });
      return { id: job.id, offer_count: eligible.length };
    });
  });
  route("post", "/api/dispatch/sweep", staff, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const pending = await db.query(
      "SELECT id FROM jobs WHERE tenant_id=$1 AND state='SEARCHING' FOR UPDATE",
      [ctx.tenant_id],
    );
    for (const job of pending.rows) await expireOffers(db, ctx, job.id);
    return { checked: pending.rowCount };
  });
  route(
    "get",
    "/api/work-days",
    [...staff, "technician"],
    async (db, req, ctx) =>
      (
        await db.query(
          "SELECT w.*,w.date::text AS date FROM work_days w WHERE tenant_id=$1 AND ($2::uuid IS NULL OR technician_id=$2) ORDER BY w.date DESC LIMIT 200",
          [ctx.tenant_id, ctx.role === "technician" ? ctx.user_id : null],
        )
      ).rows,
  );
  route(
    "post",
    "/api/work-days",
    [...staff, "technician"],
    async (db, req, ctx) => {
      await calendarLock(db, ctx);
      const b = req.body,
        tech = ctx.role === "technician" ? ctx.user_id : uuid(b.technician_id),
        date = dateText(b.date);
      if (typeof b.available !== "boolean") fail(400, "INVALID_AVAILABILITY");
      if ("urgent_allowed" in b && typeof b.urgent_allowed !== "boolean")
        fail(400, "INVALID_AVAILABILITY");
      const start = integer(b.start_min, 0, 1439),
        end = integer(b.end_min, 1, 1440),
        max = integer(b.max_jobs, 1, 20),
        units = b.max_units == null ? null : integer(b.max_units, 1, 99);
      const usage = (
        await db.query(
          `SELECT count(*)::int AS jobs_count,COALESCE(sum(j.units),0)::int AS units_count,min(extract(hour from j.start_at AT TIME ZONE $3)*60+extract(minute from j.start_at AT TIME ZONE $3))::int AS earliest_start_min,
    max(extract(hour from j.start_at AT TIME ZONE $3)*60+extract(minute from j.start_at AT TIME ZONE $3)+j.duration_min)::int AS latest_end_min
    FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id WHERE j.tenant_id=$1 AND a.technician_id=$2 AND a.active AND (j.start_at AT TIME ZONE $3)::date=$4::date`,
          [ctx.tenant_id, tech, ctx.timezone, date],
        )
      ).rows[0];
      const extra = b.extra_windows ?? [];
      if (start >= end || !Array.isArray(extra) || extra.length > 12)
        fail(400, "INVALID_WORK_WINDOW");
      const additional = extra.map((w) => {
        const startMin = integer(w?.startMin, 0, 1439),
          endMin = integer(w?.endMin, 1, 1440);
        if (startMin >= endMin) fail(400, "INVALID_WORK_WINDOW");
        return { startMin, endMin };
      });
      const windows = mergeMinIntervals([
        { startMin: start, endMin: end },
        ...additional,
      ]);
      const safe = validateLockedDaySafeEdit(
        {
          can_accept_advance_job: b.available,
          day_status: b.available ? "advance_only" : "unavailable",
          start_time: hhmm(windows[0].startMin),
          end_time: hhmm(windows.at(-1).endMin),
          max_jobs_per_day: max,
          max_units_per_day: units,
        },
        usage,
      );
      if (!safe.ok) fail(409, safe.code);
      if (usage.jobs_count) {
        const assigned = await db.query(
          "SELECT (extract(hour from j.start_at AT TIME ZONE $3)*60+extract(minute from j.start_at AT TIME ZONE $3))::int AS minute,j.duration_min + CASE WHEN j.mode='urgent' THEN j.buffer_min ELSE 0 END AS required_minutes FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id WHERE j.tenant_id=$1 AND a.technician_id=$2 AND a.active AND (j.start_at AT TIME ZONE $3)::date=$4::date",
          [ctx.tenant_id, tech, ctx.timezone, date],
        );
        if (
          assigned.rows.some(
            (j) =>
              !windows.some(
                (w) =>
                  w.startMin <= j.minute &&
                  w.endMin >= j.minute + j.required_minutes,
              ),
          )
        )
          fail(409, "LOCKED_DAY_WINDOW_CUTS_JOB");
      }
      const r = await db.query(
        "INSERT INTO work_days(tenant_id,technician_id,date,available,start_min,end_min,max_jobs,max_units,urgent_allowed,extra_windows) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(tenant_id,technician_id,date) DO UPDATE SET available=EXCLUDED.available,start_min=EXCLUDED.start_min,end_min=EXCLUDED.end_min,max_jobs=EXCLUDED.max_jobs,max_units=EXCLUDED.max_units,urgent_allowed=EXCLUDED.urgent_allowed,extra_windows=EXCLUDED.extra_windows RETURNING *",
        [
          ctx.tenant_id,
          tech,
          date,
          b.available,
          start,
          end,
          max,
          units,
          b.urgent_allowed ?? true,
          JSON.stringify(additional),
        ],
      );
      await audit(db, ctx, "calendar.updated", tech, { date });
      return r.rows[0];
    },
  );
}
module.exports = { installJobs, jobFor, idempotent, availabilityFor, createBooking, technicianInScope, dispatchZone, canCancelJobState, cancelJob, rescheduleSlot, applyReschedule, decideReschedule, isMarketplaceSeries };
