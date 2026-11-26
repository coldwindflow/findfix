"use strict";
// M01-R1: tenant-owned effective scheduling policy — pure unit tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fits, civil, validate, defaults } = require("../server/scheduling/policy");

const dayMs = 86400000;
const shift = (day, n) => new Date(Date.parse(day) + n * dayMs).toISOString().slice(0, 10);
const weekly = (day) => "w" + new Date(day).getUTCDay();

// Reference oracle: the per-minute evaluator delivered in Codex checkpoint 5dac0fb (verbatim logic).
function oracle(env, ctx, tech, serviceIds, start, duration, urgent, buffer) {
  const policy = env.policy, ot = policy.ot,
    scopes = ["tenant", ...(tech.branch_id ? ["branch:" + tech.branch_id] : []), ...Object.entries(policy.teams).filter(([, t]) => t.members.includes(tech.id)).map(([k]) => "team:" + k), "tech:" + tech.id, ...serviceIds.map((id) => "service:" + id)];
  const cache = new Map();
  function dayRule(scope, day) {
    const key = scope + "|" + day;
    if (cache.has(key)) return cache.get(key);
    const layer = policy.layers[scope] || {}, daily = env.days.get(tech.id + ":" + day);
    let rule = layer[day] ?? layer[weekly(day)];
    let hard = Object.hasOwn(layer, day);
    if (scope === "tech:" + tech.id) {
      const legacy = daily ? [[daily.start_min, daily.end_min], ...daily.extra_windows.map((w) => [w.startMin, w.endMin])] : tech.work_days.includes(new Date(day).getUTCDay()) ? [[tech.work_start, tech.work_end]] : [];
      if ((ctx.published_days_only && !daily && !layer[day]) || (daily && (!daily.available || (urgent && !daily.urgent_allowed)))) { rule = { regular: [], overtime: [] }; hard = true; }
      else if (!rule) { rule = { regular: legacy, overtime: [] }; hard = Boolean(daily); }
      else if (daily) {
        const intersect = (xs) => xs.flatMap(([a, b]) => legacy.map(([c, d]) => [Math.max(a, c), Math.min(b, d)]).filter(([a, b]) => a < b));
        rule = { regular: intersect(rule.regular), overtime: intersect(rule.overtime) }; hard = true;
      }
    }
    const value = { rule: rule || { regular: [[0, 1440]], overtime: [] }, hard };
    cache.set(key, value);
    return value;
  }
  let outside = 0, beganOutside = false;
  const count = duration + (ot.buffer === "always" || (urgent && ot.buffer === "urgent") ? buffer : 0);
  for (let i = 0; i < count; i++) {
    const ms = +start + i * 60000;
    const point = civil(ms, ctx.timezone);
    point.previous = shift(point.day, -1);
    let regular = true;
    for (const scope of scopes) {
      const today = dayRule(scope, point.day), yesterday = today.hard ? null : dayRule(scope, point.previous).rule;
      const has = (kind) => today.rule[kind].some(([a, b]) => a <= point.minute && point.minute < b) || yesterday?.[kind].some(([a, b]) => a <= point.minute + 1440 && point.minute + 1440 < b);
      if (has("regular")) continue;
      if (!has("overtime")) return null;
      regular = false;
    }
    if (!regular) {
      if (i === 0) beganOutside = true;
      if (++outside > ot.max || (beganOutside ? !(ot.start || (urgent && ot.emergency)) : !ot.finish)) return null;
      if (ot.approval && !env.approved.has(tech.id + ":" + point.day)) return null;
    }
  }
  return { overtime_minutes: outside, fee: outside ? ot.fee : 0 };
}

// Instant of a local wall-clock time; null when the local time does not exist (DST gap).
function localInstant(day, minute, tz) {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minute);
  for (let off = -14 * 60; off <= 14 * 60; off += 15) {
    const ms = guess - off * 60000, c = civil(ms, tz);
    if (c.day === day && c.minute === minute) return new Date(ms);
  }
  return null;
}
function env(policy, date, days = new Map(), approved = new Set()) {
  return { policy, version: 1, date, base: shift(date, -1), days, approved, compiled: new Map() };
}
const tech = (over = {}) => ({ id: randomUUID(), branch_id: null, work_days: [0, 1, 2, 3, 4, 5, 6], work_start: 0, work_end: 1440, ...over });
const policyWith = (layers = {}, ot = {}, teams = {}) => ({ layers, teams, ot: { ...defaults().ot, ...ot } });
const BKK = { timezone: "Asia/Bangkok", published_days_only: false };
const D = "2026-12-07"; // Monday
const at = (day, hhmm, tz = "Asia/Bangkok") => localInstant(day, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), tz);
const all = (rule) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((i) => ["w" + i, rule]));

test("strict window fit: 09:00-18:00, 120 min → last valid start 16:00, exact boundary completion allowed", () => {
  const t = tech({ work_start: 540, work_end: 1080 }), p = policyWith(), e = env(p, D);
  assert.deepEqual(fits(e, BKK, t, [], at(D, "16:00"), 120, false, 30), { overtime_minutes: 0, fee: 0 });
  assert.equal(fits(e, BKK, t, [], at(D, "16:30"), 120, false, 30), null);
  assert.equal(fits(e, BKK, t, [], at(D, "08:30"), 60, false, 30), null);
  // urgent counts the travel buffer inside the window by default policy ("urgent")
  assert.equal(fits(e, BKK, t, [], at(D, "16:00"), 120, true, 30), null);
  assert.ok(fits(e, BKK, t, [], at(D, "15:30"), 120, true, 30));
});
test("overnight shift 20:00-06:00 next day → last valid 120-min start 04:00; cross-midnight placement", () => {
  const t = tech(), p = policyWith({ tenant: all({ regular: [[1200, 1800]], overtime: [] }) });
  const next = shift(D, 1), e = env(p, next);
  assert.ok(fits(e, BKK, t, [], at(next, "04:00"), 120, false, 30));
  assert.equal(fits(e, BKK, t, [], at(next, "04:30"), 120, false, 30), null);
  const e2 = env(p, D);
  assert.ok(fits(e2, BKK, t, [], at(D, "23:00"), 180, false, 30), "job crossing midnight inside the shift");
  assert.equal(fits(e2, BKK, t, [], at(D, "19:30"), 60, false, 30), null);
});
test("24-hour business, multiple windows and lunch break", () => {
  const t = tech();
  const open = env(policyWith({ tenant: all({ regular: [[0, 1440]], overtime: [] }) }), D);
  assert.ok(fits(open, BKK, t, [], at(D, "23:00"), 120, false, 30), "24h tenant + 24h technician spans midnight");
  const split = env(policyWith({ tenant: all({ regular: [[480, 720], [780, 1080]], overtime: [] }) }), D);
  assert.ok(fits(split, BKK, t, [], at(D, "10:00"), 120, false, 30));
  assert.equal(fits(split, BKK, t, [], at(D, "11:00"), 120, false, 30), null, "must not straddle lunch 12:00-13:00");
  assert.ok(fits(split, BKK, t, [], at(D, "13:00"), 60, false, 30));
});
test("layer intersection: branch, team, technician and service schedules each restrict; holiday and leave close", () => {
  const branch = randomUUID(), team = randomUUID(), svc = randomUUID();
  const t = tech({ branch_id: branch, work_start: 480, work_end: 1200 });
  const base = { tenant: all({ regular: [[420, 1320]], overtime: [] }) };
  const ok = (layers, teams, s, hhmm, dur = 60) => Boolean(fits(env(policyWith({ ...base, ...layers }, {}, teams), D), BKK, t, s, at(D, hhmm), dur, false, 30));
  assert.ok(ok({}, {}, [], "19:00"));
  assert.equal(ok({ ["branch:" + branch]: all({ regular: [[540, 1080]], overtime: [] }) }, {}, [], "17:30"), false);
  assert.equal(ok({ ["team:" + team]: all({ regular: [[600, 900]], overtime: [] }) }, { [team]: { name: "A", members: [t.id] } }, [], "09:00"), false);
  assert.ok(ok({ ["team:" + team]: all({ regular: [[600, 900]], overtime: [] }) }, { [team]: { name: "A", members: [] } }, [], "09:00"), "non-member unaffected");
  assert.equal(ok({ ["service:" + svc]: all({ regular: [[540, 720]], overtime: [] }) }, {}, [svc], "13:00"), false);
  assert.ok(ok({ ["service:" + svc]: all({ regular: [[540, 720]], overtime: [] }) }, {}, [], "13:00"), "service window applies only to that service");
  assert.equal(ok({ tenant: { ...base.tenant, [D]: { regular: [], overtime: [] } } }, {}, [], "10:00"), false, "tenant holiday");
  assert.equal(ok({ ["tech:" + t.id]: { [D]: { regular: [], overtime: [] } } }, {}, [], "10:00"), false, "technician leave");
  const days = new Map([[t.id + ":" + D, { available: false, urgent_allowed: true, start_min: 480, end_min: 1200, extra_windows: [] }]]);
  assert.equal(fits(env(policyWith(base), D, days), BKK, t, [], at(D, "10:00"), 60, false, 30), null, "legacy day-off override");
});
test("holiday cuts the previous night's spill; ordinary next day does not", () => {
  const t = tech(), next = shift(D, 1);
  const night = { regular: [[1200, 1800]], overtime: [] };
  const plainNight = env(policyWith({ tenant: all(night) }), next);
  assert.ok(fits(plainNight, BKK, t, [], at(next, "01:00"), 60, false, 30));
  const holiday = env(policyWith({ tenant: { ...all(night), [next]: { regular: [], overtime: [] } } }), next);
  assert.equal(fits(holiday, BKK, t, [], at(next, "01:00"), 60, false, 30), null);
});
test("overtime: finish-late, start-in-OT, disabled, maximum, emergency and approval are independent", () => {
  const t = tech();
  const layers = { tenant: all({ regular: [[540, 1080]], overtime: [[1080, 1200]] }) };
  const f = (ot, hhmm, dur, urgent = false, approved = new Set()) => fits(env(policyWith(layers, ot), D, new Map(), approved), BKK, t, [], at(D, hhmm), dur, urgent, 30);
  assert.equal(f({}, "17:00", 120), null, "OT disabled → strict");
  assert.deepEqual(f({ finish: true, max: 120, fee: 50000 }, "17:00", 120), { overtime_minutes: 60, fee: 50000 }, "finish until 20:00 allowed");
  assert.equal(f({ finish: true, max: 120 }, "18:30", 60), null, "finish-late does not permit starting after hours");
  assert.ok(f({ start: true, max: 120 }, "18:30", 60), "start-in-OT permitted separately");
  assert.equal(f({ finish: true, max: 30 }, "17:00", 120), null, "OT maximum enforced");
  assert.equal(f({ finish: true, max: 300 }, "19:00", 120), null, "beyond OT window never allowed");
  assert.equal(f({ emergency: true, max: 120 }, "18:30", 60, false), null, "emergency flag does not open scheduled OT");
  assert.ok(f({ emergency: true, max: 120 }, "18:30", 60, true), "emergency start for urgent jobs");
  assert.equal(f({ finish: true, max: 120, approval: true }, "17:00", 120), null, "approval required");
  assert.ok(f({ finish: true, max: 120, approval: true }, "17:00", 120, false, new Set([t.id + ":" + D])));
  const techNoOt = tech({ work_start: 540, work_end: 1080 });
  assert.equal(fits(env(policyWith(layers, { finish: true, max: 120 }), D), BKK, techNoOt, [], at(D, "17:00"), 120, false, 30), null, "technician's own hours are not overridden by business OT");
});
test("timezones: DST gap/overlap and non-hour offsets handled", () => {
  const t = tech();
  const p = policyWith({ tenant: all({ regular: [[0, 1440]], overtime: [] }) });
  const NY = { timezone: "America/New_York", published_days_only: false };
  assert.equal(localInstant("2026-03-08", 150, "America/New_York"), null, "02:30 does not exist on US spring-forward day");
  const s = localInstant("2026-03-08", 60, "America/New_York");
  assert.deepEqual(fits(env(p, "2026-03-08"), NY, t, [], s, 120, false, 0), { overtime_minutes: 0, fee: 0 });
  const strict = policyWith({ tenant: all({ regular: [[0, 180]], overtime: [] }) });
  // 01:00 + 120 real minutes on spring-forward ends 04:00 local → outside a 00:00-03:00 window.
  assert.equal(fits(env(strict, "2026-03-08"), NY, t, [], s, 120, false, 0), null);
  const fall = localInstant("2026-11-01", 60, "America/New_York");
  // fall-back: 01:00 + 120 real minutes ends 02:00 local → inside 00:00-03:00
  assert.ok(fits(env(strict, "2026-11-01"), NY, t, [], fall, 120, false, 0));
  const KTM = { timezone: "Asia/Kathmandu", published_days_only: false };
  assert.ok(fits(env(strict, D), KTM, t, [], localInstant(D, 60, "Asia/Kathmandu"), 120, false, 0));
});
test("validate rejects malformed or out-of-range policy input", () => {
  const good = policyWith({ tenant: { w1: { regular: [[540, 1080]], overtime: [[1080, 1200]] } } }, { finish: true, max: 60 });
  assert.deepEqual(validate(good).layers.tenant.w1.regular, [[540, 1080]]);
  for (const bad of [
    { ...good, layers: { tenant: { w9: { regular: [], overtime: [] } } } },
    { ...good, layers: { tenant: { w1: { regular: [[600, 500]], overtime: [] } } } },
    { ...good, layers: { tenant: { w1: { regular: [[0, 2900]], overtime: [] } } } },
    { ...good, layers: { "tech:not-a-uuid": {} } },
    { ...good, layers: { ["team:" + randomUUID()]: {} } },
    { ...good, ot: { ...good.ot, max: -1 } },
    { ...good, ot: { ...good.ot, buffer: "sometimes" } },
  ])
    assert.throws(() => validate(bad));
});

// Property test: interval evaluator ≡ per-minute oracle across random policies, zones and DST dates.
test("interval-based fits() is equivalent to the per-minute reference on 20,000 random cases", () => {
  let seed = 20261127;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const zones = ["Asia/Bangkok", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kathmandu"];
  const dates = ["2026-03-08", "2026-11-01", "2026-03-29", "2026-10-25", "2026-04-05", "2026-10-04", "2026-12-07", "2026-12-31"];
  const windows = () => Array.from({ length: int(0, 3) }, () => { const a = int(0, 47) * 30, b = Math.min(2879, a + int(1, 48) * 30); return [a, b]; });
  const rule = () => ({ regular: windows(), overtime: windows() });
  let compared = 0, placed = 0;
  for (let n = 0; n < 20000; n++) {
    const tz = pick(zones), date = pick(dates);
    const branch = randomUUID(), team = randomUUID(), svc = randomUUID();
    const t = tech({ branch_id: rnd() < 0.5 ? branch : null, work_days: [0, 1, 2, 3, 4, 5, 6].filter(() => rnd() < 0.8), work_start: int(0, 24) * 30, work_end: 0 });
    t.work_end = Math.min(1440, t.work_start + int(1, 48) * 30);
    const layers = {};
    for (const scope of ["tenant", "branch:" + branch, "team:" + team, "tech:" + t.id, "service:" + svc]) {
      if (rnd() < 0.4) continue;
      const layer = {};
      for (let i = 0; i < int(0, 4); i++) layer[rnd() < 0.6 ? "w" + int(0, 6) : shift(date, int(-1, 2))] = rule();
      layers[scope] = layer;
    }
    const days = new Map(), approved = new Set();
    for (let i = -1; i <= 2; i++) {
      const day = shift(date, i);
      if (rnd() < 0.2) { const s = int(0, 40) * 30; days.set(t.id + ":" + day, { available: rnd() < 0.8, urgent_allowed: rnd() < 0.7, start_min: s, end_min: Math.min(1440, s + int(1, 30) * 30), extra_windows: rnd() < 0.3 ? [{ startMin: 1200, endMin: 1380 }] : [] }); }
      if (rnd() < 0.5) approved.add(t.id + ":" + day);
    }
    const policy = policyWith(layers, { finish: rnd() < 0.5, start: rnd() < 0.5, emergency: rnd() < 0.5, approval: rnd() < 0.3, max: pick([0, 30, 60, 120, 300, 1440]), fee: pick([0, 15000]), buffer: pick(["never", "urgent", "always"]) }, rnd() < 0.5 ? { [team]: { name: "T", members: [t.id] } } : {});
    const ctx = { timezone: tz, published_days_only: rnd() < 0.15 };
    const start = localInstant(date, int(0, 47) * 30, tz);
    if (!start) continue;
    const services = rnd() < 0.5 ? [svc] : [];
    const dur = int(1, 40) * 15, buf = pick([0, 15, 30, 60]), urgent = rnd() < 0.4;
    const expected = oracle({ policy, days, approved }, ctx, t, services, start, dur, urgent, buf);
    const actual = fits(env(policy, date, days, approved), ctx, t, services, start, dur, urgent, buf);
    assert.deepEqual(actual, expected, JSON.stringify({ n, tz, date, start, dur, buf, urgent, policy, days: [...days], approved: [...approved], t }));
    compared++;
    if (expected) placed++;
  }
  assert.ok(compared > 19000 && placed > 1000, `compared ${compared}, placeable ${placed}`);
});
