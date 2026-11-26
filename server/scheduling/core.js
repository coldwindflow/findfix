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
async function quote(db, ctx, items) {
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
      unit_price_satang: s.price_satang,
      duration_min: mins,
      asset_id: item.asset_id ? uuid(item.asset_id) : null,
    });
    total += s.price_satang * quantity;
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
async function candidates(
  db,
  ctx,
  date,
  minute,
  q,
  {
    urgent = false,
    urgentGroup = "all",
    zone = null,
    ignoreJob = null,
    publicOnly = true,
    schedule = null,
  } = {},
) {
  const time = await instant(db, ctx, date, minute);
  if (time.start_at.getTime() < time.current_time.getTime()) return [];
  const local=civil(+time.start_at,ctx.timezone);
  if(local.day!==date || local.minute!==minute || minute%ctx.step_min!==0) return [];
  const env=schedule||await environment(db,ctx,date);
  const r = await db.query(
    `SELECT t.*,u.name,w.date IS NOT NULL AS published,w.urgent_allowed,w.extra_windows,
   COALESCE(w.available,extract(dow from $2::date)::int=ANY(t.work_days)) AS available,
   COALESCE(w.start_min,t.work_start) AS start_min, COALESCE(w.end_min,t.work_end) AS end_min,
   COALESCE(w.max_jobs,t.max_jobs) AS daily_jobs,CASE WHEN w.date IS NOT NULL THEN w.max_units ELSE t.max_units END AS daily_units
   FROM technicians t JOIN memberships m ON m.tenant_id=t.tenant_id AND m.user_id=t.id JOIN users u ON u.id=t.id
   LEFT JOIN work_days w ON w.tenant_id=t.tenant_id AND w.technician_id=t.id AND w.date=$2::date
   WHERE t.tenant_id=$1 AND m.active AND m.role='technician' AND (NOT $3 OR t.visible)
   AND (NOT $4 OR t.urgent_ready_until>now())
   AND NOT EXISTS(SELECT 1 FROM unnest($5::uuid[]) needed(id) WHERE NOT EXISTS(SELECT 1 FROM technician_services s WHERE s.tenant_id=t.tenant_id AND s.technician_id=t.id AND s.service_id=needed.id))`,
    [ctx.tenant_id, date, publicOnly, urgent, q.lines.map((l) => l.service_id)],
  );
  const available = [];
  for (const t of r.rows) {

    if (
      urgent &&
      ctx.zone_filter &&
      (!zone || (!t.allow_out_of_zone && !t.service_zones.includes(zone)))
    )
      continue;
    if (urgent && !isUrgentEmploymentEligible(t.employment_type, urgentGroup))
      continue;
    const fit=fits(env,ctx,t,q.lines.map(l=>l.service_id),time.start_at,q.duration_min,urgent||q.mode==="urgent",ctx.buffer_min);
    if (!fit) continue;
    const usage = (
      await db.query(
        `SELECT count(*)::int AS jobs_count,COALESCE(sum(j.units),0)::int AS units_count,COALESCE(sum(j.duration_min),0)::int AS scheduled_minutes,
    max(CASE WHEN j.auto_assigned AND j.mode='scheduled' THEN extract(epoch from j.created_at)*1000 END) AS last_auto_assign_ms,
    max(CASE WHEN (extract(hour from j.start_at AT TIME ZONE $3)*60+extract(minute from j.start_at AT TIME ZONE $3)+j.duration_min)<=$6
      THEN extract(hour from j.start_at AT TIME ZONE $3)*60+extract(minute from j.start_at AT TIME ZONE $3)+j.duration_min END) AS previous_job_end_min
    FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id
    WHERE j.tenant_id=$1 AND a.technician_id=$2 AND a.active AND (j.start_at AT TIME ZONE $3)::date=$4::date AND ($5::uuid IS NULL OR j.id<>$5)`,
        [ctx.tenant_id, t.id, ctx.timezone, date, ignoreJob, minute],
      )
    ).rows[0];
    if (
      usage.jobs_count >= t.daily_jobs ||
      (t.daily_units != null && usage.units_count + q.units > t.daily_units)
    )
      continue;
    const busy = (
      await db.query(
        `SELECT extract(epoch from (a.start_at-$3::timestamptz))/60+$4 AS "startMin",extract(epoch from (a.busy_end_at-$3::timestamptz))/60+$4 AS "busyEndMin"
    FROM allocations a WHERE a.tenant_id=$1 AND a.technician_id=$2 AND a.active AND ($5::uuid IS NULL OR a.job_id<>$5)
    AND a.start_at<$3::timestamptz+interval '2 days' AND a.busy_end_at>$3::timestamptz-interval '2 days'`,
        [ctx.tenant_id, t.id, time.start_at, minute, ignoreJob],
      )
    ).rows;
    // Preserve CWF collision start intervals, including the conservative boundary convention.
    const ranges = buildStartIntervalsByCollision(
      busy,
      0,
      1440,
      q.duration_min,
      ctx.buffer_min,
    );
    if (
      !ranges.some(
        (range) => minute >= range.startMin && minute <= range.endMin,
      )
    )
      continue;
    const global = (
      await db.query(
        "SELECT public.resource_available($1,$2,$2::timestamptz+$3*interval '1 minute',$4) AS available",
        [t.id, time.start_at, q.duration_min + ctx.buffer_min, ignoreJob],
      )
    ).rows[0];
    if (!global.available) continue;
    available.push({ ...t, ...usage, after_hours_satang:fit.fee, username: t.id, start_at: time.start_at });
  }
  if (urgent) {
    const priority = (tech) => {
      if (zone && tech.service_zones[0] === zone) return 0;
      if (zone && tech.service_zones[1] === zone) return 1;
      return tech.allow_out_of_zone ? 2 : 3;
    };
    return available
      .sort((a, b) => priority(a) - priority(b) || a.id.localeCompare(b.id))
      .slice(0, 30);
  }
  return rankCustomerScheduledCandidates(available, {
    date,
    start: hhmm(minute),
    duration_min: q.duration_min,
    requested_units: q.units,
    criteria: q.lines.map((l) => l.service_id),
  });
}
async function allocate(db, ctx, job, technicianId) {
  const tech=(await db.query("SELECT * FROM technicians WHERE tenant_id=$1 AND id=$2",[ctx.tenant_id,technicianId])).rows[0];
  const day=civil(+new Date(job.start_at),ctx.timezone).day;
  const env=await environment(db,ctx,day);
  const fit=tech && fits(env,ctx,tech,job.snapshot.lines.map(l=>l.service_id),new Date(job.start_at),job.duration_min,job.mode==="urgent",job.buffer_min);
  if(!fit) fail(409,"CUSTOMER_SLOT_STALE");
  if(fit.fee!==(job.after_hours_satang||0)) fail(409,"AFTER_HOURS_QUOTE_CHANGED");
  await db.query(
    `INSERT INTO allocations(tenant_id,job_id,technician_id,start_at,busy_end_at)
   VALUES($1,$2,$3,$4,$4::timestamptz+$5*interval '1 minute')
   ON CONFLICT(tenant_id,job_id) DO UPDATE SET technician_id=EXCLUDED.technician_id,start_at=EXCLUDED.start_at,busy_end_at=EXCLUDED.busy_end_at,active=true`,
    [
      ctx.tenant_id,
      job.id,
      technicianId,
      job.start_at,
      job.duration_min + job.buffer_min,
    ],
  );
}
module.exports = {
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
