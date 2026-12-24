"use strict";
const { audit, fail, integer, text, uuid } = require("./lib");
const { ownCustomer } = require("./business");
const { branchScope } = require("./branches");
const { calendarLock, dateText, instant } = require("./scheduling/core");
const { civil } = require("./scheduling/policy");
const { createBooking, idempotent, cancelJob, rescheduleSlot, applyReschedule } = require("./jobs");
const { acceptRequest, declineRequest, withdrawRequest, answerRequest, counterRequest } = require("./booking-requests");
const { bookingTeam } = require("./workforce");

const staff = ["owner", "admin", "dispatcher"];
const participants = [...staff, "customer"];
const editableStates = ["REQUESTED", "CONFIRMED", "ADMIN_FALLBACK"];
const MAX_VISITS = 12;

function shiftDate(date, days) {
  const result = new Date(date + "T12:00:00Z");
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function plan(body, role, { marketplace = false } = {}) {
  const customer = role === "customer";
  const project = body.kind === "MULTI_DAY_PROJECT" && body.billing_basis === "PROJECT" && !!body.project_quote_id && !marketplace;
  if (!project && (body.kind === "MULTI_DAY_PROJECT" || body.billing_basis === "PROJECT" || body.project_quote_id != null)) fail(409, "PROJECT_BILLING_UNAPPROVED");
  if (project && role !== "owner") fail(403, "ROLE_FORBIDDEN");
  if (!project && body.billing_basis !== undefined && body.billing_basis !== "PER_VISIT") fail(400, "INVALID_BOOKING_SERIES");
  let visits, interval = null;
  if (body.kind === "RECURRING") {
    const rule = body.recurrence;
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) fail(400, "INVALID_BOOKING_SERIES");
    const date = dateText(rule.date), minute = integer(rule.minute, 0, 1439);
    const count = integer(rule.count, 2, MAX_VISITS);
    interval = integer(rule.interval_days, 1, 365);
    if ((count - 1) * interval > 366) fail(409, "DATE_OUT_OF_RANGE");
    const quotes = rule.quotes;
    const overrides = rule.overrides;
    if (quotes !== undefined && (!Array.isArray(quotes) || quotes.length !== count)) fail(400, "VISIT_QUOTES_REQUIRED");
    if (overrides !== undefined && (!Array.isArray(overrides) || overrides.length !== count ||
        overrides.some((v) => v !== null && (!v || typeof v !== "object" || Array.isArray(v))))) fail(400, "INVALID_BOOKING_SERIES");
    visits = Array.from({ length: count }, (_, i) => ({
      quote_fingerprint: quotes?.[i]?.quote_fingerprint, after_hours_satang: quotes?.[i]?.after_hours_satang,
      date: shiftDate(date, i * interval), minute, technician_id: rule.technician_id,
      ...overrides?.[i],
    }));
  } else if (body.kind === "MULTI_VISIT" || project) {
    if (!Array.isArray(body.visits) || body.visits.length < 2 || body.visits.length > MAX_VISITS) fail(400, "INVALID_BOOKING_SERIES");
    visits = body.visits;
  } else fail(400, "INVALID_BOOKING_SERIES");
  visits = visits.map((v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) fail(400, "INVALID_BOOKING_SERIES");
    if (marketplace && v.provider_slug !== undefined && v.provider_slug !== body.provider_slug) fail(400, "SERIES_ONE_PROVIDER_REQUIRED");
    if (customer && v.technician_id != null) fail(403, "ROLE_FORBIDDEN");
    if (v.team_id != null && role !== "owner") fail(403, "ROLE_FORBIDDEN");
    if (v.team_id != null && v.technician_id != null) fail(400, "INVALID_BOOKING_SERIES");
    const visitQuote = v.visit_quote === true || v.items !== undefined || v.team_id != null;
    if ((customer || visitQuote || project) && typeof v.quote_fingerprint !== "string") fail(400, "VISIT_QUOTES_REQUIRED");
    if (visitQuote) integer(v.after_hours_satang, 0, 2147483647);
    return { date: dateText(v.date), minute: integer(v.minute, 0, 1439),
      items: v.items === undefined ? body.items : v.items,
      technician_id: v.technician_id, team_id: v.team_id, visit_quote: visitQuote,
      ...(marketplace && { service: uuid(v.service), quantity: v.quantity, attributes: v.attributes, config_hash: v.config_hash }),
      quote_fingerprint: v.quote_fingerprint, after_hours_satang: v.after_hours_satang };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute);
  if (new Set(visits.map((v) => v.date + "/" + v.minute)).size !== visits.length) fail(400, "DUPLICATE_BOOKING_VISIT");
  if (project && new Set(visits.map(v => v.date)).size < 2) fail(400, "INVALID_BOOKING_SERIES");
  return { visits, interval, project };
}

const future = (v) => +new Date(v.start_at) > Date.now();
const editable = (v) => future(v) && editableStates.includes(v.state) && !v.transfer_status;
// A future Marketplace visit awaiting dispatch can be cancelled, but not rescheduled.
const cancellable = (v) => editable(v) || (v.source === "MARKETPLACE" && v.state === "SEARCHING"
  && v.request_status === "ACCEPTED" && future(v) && !v.transfer_status);
const pending = (v) => editable(v) && v.state === "REQUESTED" && v.request_status === "PENDING";
const confirmed = (v) => editable(v) && v.state === "CONFIRMED";
const countered = (v) => editable(v) && v.state === "REQUESTED" && v.request_status === "COUNTER_PROPOSED";
const versions = (visits) => visits.map(({ id, version }) => ({ id, version }));

function requireVersions(actual, expected) {
  if (!actual.length) fail(409, "NO_SERIES_VISITS");
  if (!Array.isArray(expected)) fail(428, "EXPECTED_VERSION_REQUIRED");
  const submitted = new Map(expected.map((v) => [v?.id, v?.version]));
  if (actual.length !== expected.length || submitted.size !== actual.length
      || actual.some((v) => submitted.get(v.id) !== v.version)) fail(409, "VERSION_CONFLICT");
}

async function readSeries(db, ctx, id, lock = false) {
  const args = [ctx.tenant_id, uuid(id)];
  const { rows: [series] } = await db.query(
    "SELECT id,kind,source,visit_count,interval_days,created_at FROM booking_series WHERE tenant_id=$1 AND id=$2", args);
  if (!series) fail(404, "NOT_FOUND");
  const visits = (await db.query(`SELECT j.*,t.branch_id AS held_branch
    FROM jobs j LEFT JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id
    LEFT JOIN technicians t ON t.tenant_id=a.tenant_id AND t.id=a.technician_id
    WHERE j.tenant_id=$1 AND j.booking_series_id=$2 ORDER BY j.visit_number${lock ? " FOR UPDATE OF j" : ""}`, args)).rows;
  const branches = await branchScope(db, ctx);
  const outsideScope = branches && visits.some((v) =>
    !branches.includes(v.held_branch ?? v.branch_id) || (v.branch_id && !branches.includes(v.branch_id)));
  if (visits.length !== series.visit_count || outsideScope) fail(404, "NOT_FOUND");
  return { series, visits, branches };
}

function response(series, visits, role, proposal = null) {
  const project = visits[0]?.snapshot.project;
  return { ...series, billing_basis: project ? "PROJECT" : "PER_VISIT", timezone: visits[0]?.snapshot.timezone,
    ...(project && { kind: "MULTI_DAY_PROJECT", project }),
    scheduled_price_satang: project ? (visits.some(v => v.state === "CANCELLED") ? null : project.total_satang)
      : visits.filter((v) => v.state !== "CANCELLED").reduce((sum, v) => sum + v.price_satang, 0),
    visits: visits.map((v) => ({
    id: v.id, version: v.version, visit_number: v.visit_number, state: v.state, request_status: v.request_status,
    start_at: v.start_at, duration_min: v.duration_min, price_satang: v.price_satang,
    ...(series.source === "MARKETPLACE" && { engagement_id: v.engagement_id, request_note: v.request_note,
      request_respond_by: v.request_respond_by, proposed: v.proposed || null }),
    items: v.snapshot.lines.map(({ name, quantity, duration_min, unit_price_satang }) => ({ name, quantity, duration_min, unit_price_satang })),
    ...(role !== "customer" && v.snapshot.visit_team ? { team: v.snapshot.visit_team } : {}),
    cancellable: cancellable(v), pending: pending(v), confirmed: confirmed(v),
  })), proposal };
}

async function slots(db, ctx, visits, targets, branches, apply) {
  // Within the calendar lock and a single transaction. Releasing only the selected group's old holds
  // lets visits move into one another's former times without making those slots visible to other writers.
  await releaseSelected(db, ctx, visits);
  const byId = new Map(visits.map((v) => [v.id, v])), result = [];
  for (const target of targets) {
    const v = byId.get(target.id);
    const time = await instant(db, ctx, target.date, target.minute);
    const local = civil(+time.start_at, ctx.timezone);
    if (local.day !== target.date || local.minute !== target.minute) fail(409, "NONEXISTENT_LOCAL_TIME");
    if (time.start_at <= time.current_time) fail(409, "SLOT_IN_PAST");
    const choice = await rescheduleSlot(db, ctx, v, target.date, target.minute, target.technician_id, branches);
    const fee = apply ? target.after_hours_satang : choice.after_hours_satang;
    const price = integer(v.price_satang - (v.after_hours_satang || 0) + fee, 0, 2147483647);
    await applyReschedule(db, ctx, v, choice, fee, false, { preview: !apply });
    result.push({ ...target, technician_id: choice.id, after_hours_satang: fee, start_at: choice.start_at,
      price_satang: price });
  }
  return result;
}

const releaseSelected = (db, ctx, visits) => db.query(
  "UPDATE allocations SET active=false WHERE tenant_id=$1 AND job_id=ANY($2::uuid[]) AND active",
  [ctx.tenant_id, visits.map((v) => v.id)]);

async function insertSeries(db, ctx, { kind, interval, visits, site, customer, source = "OWN" }) {
  await require("./subscription").jobQuota(db, ctx, visits.length);
  return (await db.query(
    `INSERT INTO booking_series(tenant_id,customer_id,site_id,kind,visit_count,interval_days,created_by,source)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,kind,source,visit_count,interval_days,created_at`,
    [ctx.tenant_id, customer, site, kind, visits.length, interval, ctx.user_id, source])).rows[0];
}

async function loadSeriesView(db, ctx, id) {
  const { series, visits } = await readSeries(db, ctx, id);
  const { rows: [active] } = await db.query(
    "SELECT id,targets,reason,expires_at FROM booking_series_reschedules WHERE tenant_id=$1 AND series_id=$2 AND status='PROPOSED' AND expires_at>now()",
    [ctx.tenant_id, series.id]);
  const pendingOffer = active?.targets.every((t) => t.counter === true);
  const fresh = active && active.targets.every((t) => visits.some((v) =>
    (pendingOffer ? countered(v) : confirmed(v)) && v.id === t.id && v.version === t.version));
  const proposal = fresh ? { ...active, pending: pendingOffer, targets: active.targets.map(({ id, start_at, price_satang }) => ({ id, start_at, price_satang })) } : null;
  if (series.source === "MARKETPLACE" && ctx.role === "customer") {
    const visible = (await db.query(`SELECT DISTINCT ON (p.job_id) p.job_id,p.id,p.proposed_date::text AS date,p.proposed_minute AS minute,p.reason,p.expires_at
      FROM reschedule_proposals p JOIN jobs j ON (j.tenant_id,j.id)=(p.tenant_id,p.job_id)
      WHERE p.tenant_id=$1 AND j.booking_series_id=$2 AND p.status='PROPOSED' AND p.job_version=j.version AND p.expires_at>now()
        AND p.proposed_by_tech IS NULL AND j.state='CONFIRMED' ORDER BY p.job_id,p.created_at DESC,p.id`, [ctx.tenant_id, series.id])).rows;
    const byJob = new Map(visible.map(({ job_id, ...p }) => [job_id, p]));
    for (const visit of visits) visit.proposed = byJob.get(visit.id);
  }
  return response(series, visits, ctx.role, proposal);
}

async function changeSeries(db, req, ctx, path) {
  const command = actions.get(path);
  if (!command || !command.roles.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
  await calendarLock(db, ctx);
  const { series, visits, branches } = await readSeries(db, ctx, req.params.id, true);
  return idempotent(db, req, ctx, () => command.handle(db, req.body || {}, ctx, series, visits, branches, req.params.proposalId));
}

function installBookingSeries(route) {
  route("post", "/api/booking-series", participants, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    return idempotent(db, req, ctx, async () => {
      const b = req.body || {}, customer = ctx.role === "customer";
      if ((b.source && b.source !== "OWN") || (b.mode && b.mode !== "scheduled") || b.agreement_id) fail(400, "INVALID_BOOKING_SERIES");
      const { visits, interval, project } = plan(b, ctx.role);
      const site = uuid(b.site_id), customerId = customer ? (await ownCustomer(db, ctx)).id : uuid(b.customer_id);
      if (!(await db.query("SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2 AND customer_id=$3", [ctx.tenant_id, site, customerId])).rowCount)
        fail(404, "SITE_NOT_FOUND");
      const branches = await branchScope(db, ctx);
      const terms = project && await require("./own-project").reserve(db, ctx, customerId, b.project_quote_id, visits);
      const series = await insertSeries(db, ctx, { kind: project ? "MULTI_VISIT" : b.kind, interval, visits, site, customer: customerId });
      const jobs = [], teams = new Map();
      for (const [index, visit] of visits.entries()) {
        const teamId = visit.team_id;
        if (teamId != null && !teams.has(teamId)) teams.set(teamId, await bookingTeam(db, ctx, teamId, branches));
        jobs.push(await createBooking(db, ctx, {
          ...visit, site_id: site, customer_id: customerId, intake_channel: b.intake_channel, intake_note: b.intake_note,
        }, { series: { id: series.id, number: index + 1 }, project: terms, branchScope: branches, team: teams.get(teamId) }));
      }
      await audit(db, ctx, "booking.series_created", series.id, { kind: b.kind, visit_count: jobs.length, ...(terms && { project: terms }) });
      return response(series, jobs, ctx.role);
    });
  }, { heavy: true });

  route("get", "/api/booking-series/:id", participants, (db, req, ctx) => loadSeriesView(db, ctx, req.params.id));
  for (const [path, { roles }] of actions)
    route("post", `/api/booking-series/:id/${path}`, roles, (db, req, ctx) => changeSeries(db, req, ctx, path), { heavy: true });
}

const actions = new Map();
function defineActions(change) {
  change("confirm", staff, async (db, b, ctx, series, visits, branches) => {
    const selected = visits.filter(pending);
    requireVersions(selected, b.expected_visits);
    for (const visit of selected) await acceptRequest(db, ctx, visit, { branches });
    await audit(db, ctx, "booking.series_confirmed", series.id, { visits: versions(selected) });
    return { id: series.id, confirmed: selected.length };
  });

  change("cancel", participants, async (db, b, ctx, series, visits) => {
    const selected = visits.filter(cancellable);
    requireVersions(selected, b.expected_visits);
    const reason = text(b.reason, 500);
    for (const visit of selected) {
      if (visit.state !== "REQUESTED") await cancelJob(db, ctx, visit, reason);
      else if (ctx.role === "customer") await withdrawRequest(db, ctx, visit, reason);
      else await declineRequest(db, ctx, visit, reason);
    }
    await audit(db, ctx, "booking.series_cancelled", series.id, { visits: versions(selected), reason });
    return { id: series.id, cancelled: selected.length };
  });

  change("reschedule", staff, async (db, b, ctx, series, visits, branches) => {
    const selected = visits.filter(editable);
    const preConfirmation = series.source === "MARKETPLACE" && selected.every(pending);
    if (!preConfirmation && selected.some((v) => !confirmed(v))) fail(409, "SERIES_REQUIRES_CONFIRMED_VISITS");
    requireVersions(selected, b.expected_visits);
    const reason = text(b.reason, 500), days = integer(b.shift_days ?? 0, -365, 365);
    const minutes = integer(b.shift_minutes ?? 0, -1439, 1439);
    if (!days && !minutes) fail(400, "INVALID_SERIES_SHIFT");
    const targets = selected.map((v) => {
      const local = civil(+new Date(v.start_at), ctx.timezone);
      const adjusted = local.minute + minutes, carry = Math.floor(adjusted / 1440);
      return { id: v.id, version: v.version, date: shiftDate(local.day, days + carry), minute: adjusted - carry * 1440 };
    });
    let preview;
    if (preConfirmation) {
      // A counteroffer uses a real temporary hold on the proposed slots, just like the individual request.
      await releaseSelected(db, ctx, selected);
      preview = [];
      for (const [index, visit] of selected.entries()) {
        const target = targets[index];
        const moved = await counterRequest(db, ctx, visit, { ...target, reason }, branches);
        preview.push({ ...target, version: moved.version, counter: true, start_at: moved.start_at, price_satang: moved.price_satang });
      }
    } else {
      await db.query("SAVEPOINT series_preview");
      try { preview = await slots(db, ctx, selected, targets, branches, false); }
      finally { await db.query("ROLLBACK TO SAVEPOINT series_preview"); await db.query("RELEASE SAVEPOINT series_preview"); }
    }
    await db.query(
      "UPDATE booking_series_reschedules SET status='SUPERSEDED',decided_by=$3,decided_at=now() WHERE tenant_id=$1 AND series_id=$2 AND status='PROPOSED'",
      [ctx.tenant_id, series.id, ctx.user_id]);
    const { rows: [proposal] } = await db.query(
      "INSERT INTO booking_series_reschedules(tenant_id,series_id,targets,reason,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,expires_at",
      [ctx.tenant_id, series.id, JSON.stringify(preview), reason, ctx.user_id]);
    if (!preConfirmation) for (const visit of selected)
      await audit(db, ctx, "booking.series_reschedule_proposed", visit.id, { series_proposal_id: proposal.id });
    return proposal;
  });

  change("reschedule/:proposalId/decision", ["customer"], async (db, b, ctx, series, visits, _branches, proposalId) => {
    if (typeof b.accept !== "boolean") fail(400, "DECISION_REQUIRED");
    const q = [ctx.tenant_id, series.id, uuid(proposalId)];
    const { rows: [proposal] } = await db.query(
      "SELECT targets FROM booking_series_reschedules WHERE tenant_id=$1 AND series_id=$2 AND id=$3 AND status='PROPOSED' AND expires_at>now() FOR UPDATE", q);
    if (!proposal) fail(409, "PROPOSAL_EXPIRED_OR_STALE");
    const selected = visits.filter((v) => proposal.targets.some((t) => t.id === v.id));
    const pendingOffer = proposal.targets.every((t) => t.counter === true);
    if (selected.length !== proposal.targets.length || !selected.every(pendingOffer ? countered : confirmed)) fail(409, "PROPOSAL_EXPIRED_OR_STALE");
    requireVersions(selected, proposal.targets);
    if (pendingOffer) {
      for (const visit of selected) await answerRequest(db, ctx, visit, b.accept);
    } else if (b.accept) await slots(db, ctx, selected, proposal.targets, null, true);
    const status = b.accept ? "APPLIED" : "DECLINED";
    await db.query("UPDATE booking_series_reschedules SET status=$4,decided_by=$5,decided_at=now() WHERE tenant_id=$1 AND series_id=$2 AND id=$3",
      [...q, status, ctx.user_id]);
    if (!pendingOffer) for (const visit of selected)
      await audit(db, ctx, b.accept ? "reschedule.applied" : "reschedule.declined", visit.id, { series_proposal_id: proposalId });
    return { id: series.id, status };
  });
}
defineActions((path, roles, handle) => actions.set(path, { roles, handle }));

module.exports = { installBookingSeries, plan, insertSeries, response, readSeries, loadSeriesView, changeSeries };
