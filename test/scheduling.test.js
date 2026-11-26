const test = require("node:test");
const assert = require("node:assert/strict");
const { duration, durationPresets } = require("../server/scheduling/core");
const timing = require("../server/scheduling/cwf/services/jobTiming");
const {
  buildStartIntervalsByCollision,
} = require("../server/scheduling/cwf/intervals");
const {
  rankCustomerScheduledCandidates,
} = require("../server/scheduling/cwf/ranking");
const {
  normWorkDayPayload,
  resolveTechnicianCalendarCaps,
  validateLockedDaySafeEdit,
} = require("../server/scheduling/cwf/calendar");
test("FF-004 port: stepped wall/non-wall CWF duration, standard repair, manual install/parts and multi-line sums", () => {
  const examples = [
    ["normal", 60, 30],
    ["premium", 80, 50],
    ["coil", 120, 90],
    ["overhaul", 180, 120],
  ];
  for (const [variant, first, extra] of examples)
    for (let quantity = 1; quantity <= 8; quantity++) {
      const actual = timing.computeServiceDurationMin({
        job_type: "wash",
        ac_type: "wall",
        wash_variant: variant,
        machine_count: quantity,
      }).service_duration_min;
      assert.equal(actual, first + (quantity - 1) * extra);
      assert.equal(
        duration({ first_min: first, additional_min: extra }, quantity),
        actual,
      );
    }
  assert.equal(
    timing.computeServiceDurationMin({
      job_type: "wash",
      ac_type: "cassette",
      machine_count: 2,
    }).service_duration_min,
    210,
  );
  assert.equal(
    timing.computeServiceDurationMin({ job_type: "repair", machine_count: 5 })
      .service_duration_min,
    60,
  );
  assert.equal(durationPresets[6].first_min, 0);
  assert.equal(durationPresets[7].first_min, 0);
  assert.throws(() => duration({ first_min: 0 }, 1, 120, false), {
    code: "ADMIN_DURATION_REQUIRED",
  });
  assert.equal(duration({ first_min: 0 }, 1, 120, true), 120);
  assert.equal(
    timing.computeServiceDurationMinMulti(
      {
        services: [
          { job_type: "wash", ac_type: "wall", btu: 9000, machine_count: 2 },
          {
            job_type: "wash",
            ac_type: "cassette",
            btu: 9000,
            machine_count: 1,
          },
        ],
      },
      { conservative: true },
    ),
    210,
  );
});
test("FF-004 port: start window permits late finish; busy buffer prevents overlap and merges intervals", () => {
  assert.deepEqual(buildStartIntervalsByCollision([], 540, 1080, 180), [
    { startMin: 540, endMin: 1079 },
  ]);
  const result = buildStartIntervalsByCollision(
    [{ startMin: 600, busyEndMin: 690 }],
    540,
    1080,
    60,
  );
  assert.deepEqual(result, [{ startMin: 690, endMin: 1079 }]);
  assert.deepEqual(
    buildStartIntervalsByCollision(
      [
        { startMin: 720, busyEndMin: 810 },
        { startMin: 780, busyEndMin: 870 },
      ],
      540,
      1080,
      60,
    ),
    [
      { startMin: 540, endMin: 629 },
      { startMin: 870, endMin: 1079 },
    ],
  );
});
test("FF-004 port: same-day rounds up to grid; defaults/custom caps and safe calendar edit", () => {
  const now = { ymd: "2026-11-26", hour: 10, minute: 17 };
  assert.equal(
    timing.minimumStartForDate("2026-11-26", {
      now_parts: now,
      ui_start_min: 540,
      ui_end_min: 1080,
    }).minimum_start_min,
    630,
  );
  assert.equal(
    timing.minimumStartForDate("2026-11-27", {
      now_parts: now,
      ui_start_min: 540,
    }).minimum_start_min,
    540,
  );
  assert.equal(
    resolveTechnicianCalendarCaps(
      normWorkDayPayload({ can_accept_advance_job: true }),
    ).effective_max_jobs,
    4,
  );
  assert.equal(
    resolveTechnicianCalendarCaps({
      source: "technician",
      max_jobs_per_day: 1,
      max_units_per_day: 5,
    }).effective_max_jobs,
    4,
  );
  assert.equal(
    resolveTechnicianCalendarCaps({
      source: "technician_custom",
      max_jobs_per_day: 1,
      max_units_per_day: 5,
    }).effective_max_jobs,
    1,
  );
  assert.equal(
    validateLockedDaySafeEdit(
      { can_accept_advance_job: false },
      { jobs_count: 1 },
    ).code,
    "LOCKED_DAY_CANNOT_CLOSE",
  );
});
test("FF-004 port: least loaded candidate wins before deterministic rotation", () => {
  const candidates = [
    { username: "a", scheduled_minutes: 120, jobs_count: 1 },
    { username: "b", scheduled_minutes: 60, jobs_count: 1 },
  ];
  const context = { duration_min: 60, date: "2026-11-27", start: "09:00" };
  assert.equal(
    rankCustomerScheduledCandidates(candidates, context)[0].username,
    "b",
  );
  assert.deepEqual(
    rankCustomerScheduledCandidates(candidates, context),
    rankCustomerScheduledCandidates([...candidates].reverse(), context),
  );
});
