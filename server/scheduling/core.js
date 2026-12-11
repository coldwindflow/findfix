"use strict";
const { isUrgentEmploymentEligible } = require("./cwf/urgent");
const { fail, integer, uuid } = require("../lib");
const { rankCustomerScheduledCandidates } = require("./cwf/ranking");
const {
  buildStartIntervalsByCollision,
  mergeMinIntervals,
} = require("./cwf/intervals");
const { environment, civil, fits } = require("./policy");
const timing = require("./cwf/services/jobTiming");
const durationPresets = [
  ["ล้างแอร์ติดผนัง", "wash", "wall", "normal", ""],
  ["ล้างพรีเมียม", "wash", "wall", "premium", ""],
  ["ล้างแขวนคอยล์", "wash", "wall", "coil", ""],
  ["ล้างแบบตัดล้าง", "wash", "wall", "overhaul", ""],
  ["ล้างแอร์ชนิดอื่น", "wash", "cassette", "normal", ""],
  ["ตรวจซ่อม", "repair", "wall", "", ""],
  ["ติดตั้ง (กำหนดเวลาโดยผู้ดูแล)", "install", "wall", "", ""],
  ["เปลี่ยนอะไหล่ (กำหนดเวลาโดยผู้ดูแล)", "repair", "wall", "", "parts"],
].map(([name, job_type, ac_type, wash_variant, repair_variant]) => {
  const payload = { job_type, ac_type, wash_variant, repair_variant };
  const first = timing.computeServiceDurationMin({
    ...payload,
    machine_count: 1,
  }).service_duration_min;
  const two = timing.computeServiceDurationMin({
    ...payload,
    machine_count: 2,
  }).service_duration_min;
  return { name, first_min: first, additional_min: two - first };
});
function duration(service, quantity, override, canOverride) {
  const qty = integer(quantity, 1, 99);
  if (service.first_min === 0) {
    if (!canOverride || !override) fail(409, "ADMIN_DURATION_REQUIRED");
    return integer(override, 1, 1440);
  }
  return integer(
    service.first_min + (qty - 1) * service.additional_min,
    1,
    1440,
  );
}
function dateText(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(value + "T00:00:00Z")) ||
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value
  )
    fail(400, "INVALID_DATE");
  return value;
}
const hhmm = (minute) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
async function calendarLock(db, ctx) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1),77101)", [
    ctx.tenant_id,
  ]);
}
async function quote(db, ctx, items, prices = null) {
  if (!Array.isArray(items) || !items.length || items.length > 30)
    fail(400, "ITEMS_REQUIRED");
  const lines = [];
  let total = 0,
    minutes = 0,
    units = 0;
  for (const item of items) {
    const r = await db.query(
      "SELECT * FROM services WHERE tenant_id=$1 AND id=$2 AND active FOR SHARE",
      [ctx.tenant_id, uuid(item.service_id)],
    );
    if (!r.rowCount) fail(404, "SERVICE_NOT_FOUND");
    const s = r.rows[0],
      quantity = integer(item.quantity, 1, 99);
    const mins = duration(
      s,
      quantity,
      item.duration_override,
      ctx.role !== "customer",
    );
    lines.push({
      service_id: s.id,
      name: s.name,
      version: s.version,
      quantity,
      unit_price_satang: prices?.has(s.id) ? prices.get(s.id) : s.price_satang,
      duration_min: mins,
      asset_id: item.asset_id ? uuid(item.asset_id) : null,
    });
    total += (prices?.has(s.id) ? prices.get(s.id) : s.price_satang) * quantity;
    minutes += mins;
    units += quantity;
  }
  integer(total, 0, 2147483647);
  integer(minutes, 1, 1440);
  integer(units, 1, 99);
  return { lines, price_satang: total, duration_min: minutes, units };
}
async function instant(db, ctx, date, minute) {
  dateText(date);
  integer(minute, 0, 1439);
  const r = await db.query(
    "SELECT (($1::date+$2*interval '1 minute') AT TIME ZONE $3) AS start_at, (now() AT TIME ZONE $3)::date::text AS today, now() AS current_time",
    [date, minute, ctx.timezone],
  );
  if (
    date < r.rows[0].today ||
    Date.parse(date + "T00:00:00Z") -
      Date.parse(r.rows[0].today + "T00:00:00Z") >
      366 * 86400000
  )
    fail(409, "DATE_OUT_OF_RANGE");
  return r.rows[0];
}
// Loads everything needed to evaluate one civil date for one quote, then evaluates slots in memory.
// Per date: 1 slot-instant query, 1 technician query, 1 same-day job query, 1 busy-allocation query
// and the policy environment. Only the cross-tenant busy bit (resource_available) is per candidate.
async function prepare(
  db,
  ctx,
  date,
  q,
  {
    urgent = false,
    urgentGroup = "all",
    zone = null,
    ignoreJob = null,
    publicOnly = true,
    schedule = null,
    minutes = null,
    // FF-V5-03: evaluate one technician as if their own bookings did not overlap (every other rule still applies) — used only to tell
    // "busy" from "not eligible" before an owner's reasoned overlap override; the database still refuses overlap with another business.
    ignoreBusyFor = null,
  } = {},
) {
  dateText(date);
  const grid =
    minutes ||
    Array.from({ length: Math.ceil(1440 / ctx.step_min) }, (_, i) => i * ctx.step_min);
  for (const m of grid) integer(m, 0, 1439);
  const slotRows = (
    await db.query(
      `SELECT m::int AS minute,(($1::date+m*interval '1 minute') AT TIME ZONE $2) AS start_at,
        (now() AT TIME ZONE $2)::date::text AS today, now() AS current_time FROM unnest($3::int[]) m`,
      [date, ctx.timezone, grid],
    )
  ).rows;
  const today = slotRows[0].today;
  if (
    date < today ||
    Date.parse(date + "T00:00:00Z") - Date.parse(today + "T00:00:00Z") > 366 * 86400000
  )
    fail(409, "DATE_OUT_OF_RANGE");
  const now = slotRows[0].current_time.getTime();
  const serviceIds = q.lines.map((l) => l.service_id);
  const env = schedule || (await environment(db, ctx, date));
  const effectiveUrgent = urgent || q.mode === "urgent";
  const techs = (
    await db.query(
      `SELECT t.*,u.name,
     COALESCE(w.max_jobs,t.max_jobs) AS daily_jobs,CASE WHEN w.date IS NOT NULL THEN w.max_units ELSE t.max_units END AS daily_units
     FROM technicians t JOIN memberships m ON m.tenant_id=t.tenant_id AND m.user_id=t.id JOIN users u ON u.id=t.id
     LEFT JOIN work_days w ON w.tenant_id=t.tenant_id AND w.technician_id=t.id AND w.date=$2::date
     WHERE t.tenant_id=$1 AND m.active AND m.role='technician' AND (NOT $3 OR t.visible)
     AND (NOT $4 OR t.urgent_ready_until>now())
     AND NOT EXISTS(SELECT 1 FROM unnest($5::uuid[]) needed(id) WHERE NOT EXISTS(SELECT 1 FROM technician_services s WHERE s.tenant_id=t.tenant_id AND s.technician_id=t.id AND s.service_id=needed.id))
     AND (t.branch_id IS NULL OR EXISTS(SELECT 1 FROM branches b WHERE b.tenant_id=t.tenant_id AND b.id=t.branch_id AND b.active))
     AND (t.branch_id IS NULL OR NOT EXISTS(SELECT 1 FROM unnest($5::uuid[]) needed(id) WHERE EXISTS(SELECT 1 FROM branch_services bs WHERE bs.tenant_id=t.tenant_id AND bs.branch_id=t.branch_id)
          AND NOT EXISTS(SELECT 1 FROM branch_services bs WHERE bs.tenant_id=t.tenant_id AND bs.branch_id=t.branch_id AND bs.service_id=needed.id)))
     AND (t.branch_id IS NULL OR $6::text IS NULL OR NOT EXISTS(SELECT 1 FROM branch_regions br WHERE br.tenant_id=t.tenant_id AND br.branch_id=t.branch_id)
          OR EXISTS(SELECT 1 FROM branch_regions br WHERE br.tenant_id=t.tenant_id AND br.branch_id=t.branch_id AND br.region_code=$6))`,
      [ctx.tenant_id, date, publicOnly, urgent, serviceIds, zone],
    )
  ).rows.filter(
    (t) =>
      !(
        urgent &&
        ctx.zone_filter &&
        (!zone || (!t.allow_out_of_zone && !t.service_zones.includes(zone)))
      ) && !(urgent && !isUrgentEmploymentEligible(t.employment_type, urgentGroup)),
  );
  const ids = techs.map((t) => t.id);
  const dayJobs = ids.length
    ? (
        await db.query(
          `SELECT a.technician_id,j.units,j.duration_min,j.auto_assigned,j.mode,extract(epoch from j.created_at)*1000 AS created_ms,
        (extract(hour from j.start_at AT TIME ZONE $3)*60+extract(minute from j.start_at AT TIME ZONE $3))::int AS start_min
        FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id
        WHERE j.tenant_id=$1 AND a.technician_id=ANY($2::uuid[]) AND a.active AND (j.start_at AT TIME ZONE $3)::date=$4::date AND ($5::uuid IS NULL OR j.id<>$5)`,
          [ctx.tenant_id, ids, ctx.timezone, date, ignoreJob],
        )
      ).rows
    : [];
  const busyRows = ids.length
    ? (
        await db.query(
          `SELECT technician_id,extract(epoch from start_at)/60 AS "startMin",extract(epoch from busy_end_at)/60 AS "busyEndMin"
        FROM allocations WHERE tenant_id=$1 AND technician_id=ANY($2::uuid[]) AND active AND ($3::uuid IS NULL OR job_id<>$3)
        AND start_at<(($4::date+3)::timestamp AT TIME ZONE $5) AND busy_end_at>(($4::date-2)::timestamp AT TIME ZONE $5)`,
          [ctx.tenant_id, ids, ignoreJob, date, ctx.timezone],
        )
      ).rows
    : [];
  const epochs = slotRows.map((r) => r.start_at.getTime() / 60000);
  const lo = Math.min(...epochs),
    hi = Math.max(...epochs) + 1;
  const ranges = new Map();
  for (const t of techs) {
    const busy = busyRows
      .filter((b) => b.technician_id === t.id)
      .map((b) => ({ startMin: Number(b.startMin), busyEndMin: Number(b.busyEndMin) }));
    // CWF collision kernel on absolute epoch minutes: the policy decides window fit, the kernel decides overlap.
    ranges.set(t.id, buildStartIntervalsByCollision(busy, lo, hi, q.duration_min, ctx.buffer_min));
  }
  const slots = new Map(slotRows.map((r) => [r.minute, r.start_at]));
  function usageFor(id, minute) {
    const rows = dayJobs.filter((j) => j.technician_id === id);
    const ends = rows.map((j) => j.start_min + j.duration_min).filter((e) => e <= minute);
    const auto = rows
      .filter((j) => j.auto_assigned && j.mode === "scheduled")
      .map((j) => Number(j.created_ms));
    return {
      jobs_count: rows.length,
      units_count: rows.reduce((n, j) => n + j.units, 0),
      scheduled_minutes: rows.reduce((n, j) => n + j.duration_min, 0),
      last_auto_assign_ms: auto.length ? Math.max(...auto) : null,
      previous_job_end_min: ends.length ? Math.max(...ends) : null,
    };
  }
  // Locally eligible technicians for one minute: regular time first, then CWF ranking.
  function local(minute) {
    const start = slots.get(minute);
    if (!start || start.getTime() < now || minute % ctx.step_min !== 0) return [];
    const c = civil(start.getTime(), ctx.timezone);
    if (c.day !== date || c.minute !== minute) return [];
    const epoch = start.getTime() / 60000,
      out = [];
    for (const t of techs) {
      const fit = fits(env, ctx, t, serviceIds, start, q.duration_min, effectiveUrgent, ctx.buffer_min);
      if (!fit) continue;
      const usage = usageFor(t.id, minute);
      if (
        usage.jobs_count >= t.daily_jobs ||
        (t.daily_units != null && usage.units_count + q.units > t.daily_units)
      )
        continue;
      if (t.id !== ignoreBusyFor && !ranges.get(t.id).some((r) => epoch >= r.startMin && epoch <= r.endMin)) continue;
      out.push({
        ...t,
        ...usage,
        after_hours_satang: fit.fee,
        overtime_minutes: fit.overtime_minutes,
        username: t.id,
        start_at: start,
      });
    }
    let ordered;
    if (urgent) {
      const priority = (tech) => {
        if (zone && tech.service_zones[0] === zone) return 0;
        if (zone && tech.service_zones[1] === zone) return 1;
        return tech.allow_out_of_zone ? 2 : 3;
      };
      ordered = out.sort((a, b) => priority(a) - priority(b) || a.id.localeCompare(b.id));
    } else
      ordered = rankCustomerScheduledCandidates(out, {
        date,
        start: hhmm(minute),
        duration_min: q.duration_min,
        requested_units: q.units,
        criteria: serviceIds,
      });
    // Stable: regular-time technicians before after-hours ones; CWF order preserved within each fee.
    return ordered
      .map((t, i) => [t, i])
      .sort((x, y) => x[0].after_hours_satang - y[0].after_hours_satang || x[1] - y[1])
      .map(([t]) => t);
  }
  async function globallyFree(t) {
    return (
      await db.query(
        "SELECT public.resource_available($1,$2,$2::timestamptz+$3*interval '1 minute',$4) AS available",
        [t.id, t.start_at, q.duration_min + ctx.buffer_min, ignoreJob],
      )
    ).rows[0].available;
  }
  return {
    // Full ordered candidate list (booking, assignment, dispatch, confirmation).
    async at(minute) {
      const result = [];
      for (const t of local(minute)) if (t.id === ignoreBusyFor || (await globallyFree(t))) result.push(t);
      return urgent ? result.slice(0, 30) : result;
    },
    // First bookable candidate only (availability listing): null or the cheapest option.
    async first(minute, inScope = () => true) {
      for (const t of local(minute)) if (inScope(t) && await globallyFree(t)) return t;
      return null;
    },
    grid,
  };
}
async function candidates(db, ctx, date, minute, q, options = {}) {
  integer(minute, 0, 1439);
  return (await prepare(db, ctx, date, q, { ...options, minutes: [minute] })).at(minute);
}
// Effective-policy placement of an existing or prospective job for one technician (no write).
async function placement(db, ctx, job, technicianId) {
  const tech = (await db.query("SELECT * FROM technicians WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, technicianId])).rows[0];
  if (!tech) return null;
  const day = civil(+new Date(job.start_at), ctx.timezone).day;
  const env = await environment(db, ctx, day);
  return fits(env, ctx, tech, job.snapshot.lines.map((l) => l.service_id), new Date(job.start_at), job.duration_min, job.mode === "urgent", job.buffer_min);
}
// hold: a booking request's temporary capacity hold (FF-V5-03). override: an owner's reasoned overlap override (same business only; the
// database guard enforces owner-only and refuses overlap with any other business or commitment). Every other write clears both flags.
async function allocate(db, ctx, job, technicianId, { hold = false, override = null } = {}) {
  const fit = await placement(db, ctx, job, technicianId);
  if(!fit) fail(409,"CUSTOMER_SLOT_STALE");
  if(fit.fee!==(job.after_hours_satang||0)) fail(409,"AFTER_HOURS_QUOTE_CHANGED");
  await db.query(
    `INSERT INTO allocations(tenant_id,job_id,technician_id,start_at,busy_end_at,hold,overlap_override,override_reason,override_by)
   VALUES($1,$2,$3,$4,$4::timestamptz+$5*interval '1 minute',$6,$7,$8,$9)
   ON CONFLICT(tenant_id,job_id) DO UPDATE SET technician_id=EXCLUDED.technician_id,start_at=EXCLUDED.start_at,busy_end_at=EXCLUDED.busy_end_at,active=true,
     hold=EXCLUDED.hold,overlap_override=EXCLUDED.overlap_override,override_reason=EXCLUDED.override_reason,override_by=EXCLUDED.override_by`,
    [
      ctx.tenant_id,
      job.id,
      technicianId,
      job.start_at,
      job.duration_min + job.buffer_min,
      hold,
      Boolean(override),
      override,
      override ? ctx.user_id : null,
    ],
  );
}
module.exports = {
  prepare,
  placement,
  durationPresets,
  duration,
  dateText,
  hhmm,
  calendarLock,
  quote,
  instant,
  candidates,
  allocate,
};
