"use strict";
// Tenant-owned effective scheduling policy (M01-R1).
// Layers: tenant, branch:<id>, team:<id>, tech:<id>, service:<id>. Each layer maps a weekday key
// (w0..w6) or civil date (YYYY-MM-DD) to { regular: [[a,b]...], overtime: [[a,b]...] } in local
// minutes; b may exceed 1440 (window continues into the next day, max 2879).
// Effective availability is the intersection of every applicable layer:
//   regular  = ∩ regular(layer)
//   allowed  = ∩ (regular ∪ overtime)(layer)
// A date-specific rule (or a technician day override) is "hard": it fully defines that civil
// date, so the previous day's overnight spill does not reach into it.
// A layer with no rule for a day is unrestricted, except the technician layer, which falls back
// to the technician profile (work_start/work_end/work_days) and per-day overrides (work_days).
const { fail, integer, text, uuid } = require("../lib");
const defaults = () => ({
  layers: {},
  teams: {},
  ot: { finish: false, start: false, emergency: false, max: 0, approval: false, admin: false, fee: 0, buffer: "urgent" },
});
const DAY = 1440, dayMs = 86400000;
function validDay(key) {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(Date.parse(key)) && new Date(key).toISOString().slice(0, 10) === key;
}
const shift = (day, n) => new Date(Date.parse(day) + n * dayMs).toISOString().slice(0, 10);
const weekly = (day) => "w" + new Date(day).getUTCDay();
const plain = (v) => v && typeof v === "object" && !Array.isArray(v);
function validate(policy) {
  if (!plain(policy) || !plain(policy.layers) || !plain(policy.ot) || !plain(policy.teams)) fail(400, "INVALID_POLICY");
  const base = defaults(), ot = policy.ot;
  for (const k of ["finish", "start", "emergency", "approval", "admin"]) {
    if (typeof ot[k] !== "boolean") fail(400, "INVALID_POLICY");
    base.ot[k] = ot[k];
  }
  base.ot.max = integer(ot.max, 0, 1440);
  base.ot.fee = integer(ot.fee, 0, 100000000);
  if (!["never", "always", "urgent"].includes(ot.buffer)) fail(400, "INVALID_POLICY");
  base.ot.buffer = ot.buffer;
  if (Object.keys(policy.teams).length > 100) fail(400, "INVALID_TEAM");
  for (const [id, t] of Object.entries(policy.teams)) {
    uuid(id);
    if (!plain(t) || !Array.isArray(t.members) || t.members.length > 500) fail(400, "INVALID_TEAM");
    base.teams[id] = { name: text(t.name, 80), members: [...new Set(t.members.map(uuid))] };
  }
  if (Object.keys(policy.layers).length > 1000) fail(400, "INVALID_POLICY");
  for (const [scope, rules] of Object.entries(policy.layers)) {
    if (scope !== "tenant") {
      const parts = scope.split(":");
      if (parts.length !== 2 || !["branch", "team", "tech", "service"].includes(parts[0])) fail(400, "INVALID_SCOPE");
      uuid(parts[1]);
      if (parts[0] === "team" && !base.teams[parts[1]]) fail(400, "INVALID_TEAM");
    }
    if (!plain(rules) || Object.keys(rules).length > 800) fail(400, "INVALID_POLICY");
    const layer = {};
    for (const [k, rule] of Object.entries(rules)) {
      if (!/^w[0-6]$/.test(k) && !validDay(k)) fail(400, "INVALID_DATE");
      if (!plain(rule)) fail(400, "INVALID_WORK_WINDOW");
      layer[k] = {};
      for (const type of ["regular", "overtime"]) {
        if (!Array.isArray(rule[type]) || rule[type].length > 24) fail(400, "INVALID_WORK_WINDOW");
        layer[k][type] = rule[type].map((pair) => {
          if (!Array.isArray(pair) || pair.length !== 2) fail(400, "INVALID_WORK_WINDOW");
          const a = integer(pair[0], 0, 1439), b = integer(pair[1], 1, 2879);
          if (b <= a || b - a > DAY) fail(400, "INVALID_WORK_WINDOW");
          return [a, b];
        });
      }
    }
    base.layers[scope] = layer;
  }
  return base;
}
async function current(db, ctx) {
  const row = (await db.query("SELECT policy,version FROM scheduling_policies WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
  return row || { policy: defaults(), version: 0 };
}
const formatters = new Map();
function civil(ms, tz) {
  if (!formatters.has(tz))
    formatters.set(tz, new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  const p = Object.fromEntries(formatters.get(tz).formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: p.year + "-" + p.month + "-" + p.day, minute: Number(p.hour) * 60 + Number(p.minute) };
}
// Loads the policy plus technician day overrides and overtime approvals around one civil date.
async function environment(db, ctx, date, override) {
  const loaded = override || (await current(db, ctx));
  // Holidays (tenant-wide or per branch) close those days in the same policy layers the owner configures.
  const holidays = (await db.query("SELECT branch_id,date::text AS day FROM holidays WHERE tenant_id=$1 AND date BETWEEN $2::date-1 AND $2::date+2", [ctx.tenant_id, date])).rows;
  let state = loaded;
  if (holidays.length) {
    const layers = { ...loaded.policy.layers };
    for (const h of holidays) {
      const scope = h.branch_id ? "branch:" + h.branch_id : "tenant";
      layers[scope] = { ...(layers[scope] || {}), [h.day]: { regular: [], overtime: [] } };
    }
    state = { ...loaded, policy: { ...loaded.policy, layers } };
  }
  const rows = (await db.query("SELECT w.*,date::text AS day FROM work_days w WHERE tenant_id=$1 AND date BETWEEN $2::date-1 AND $2::date+2", [ctx.tenant_id, date])).rows;
  const approvals = (await db.query("SELECT technician_id,work_date::text AS day FROM overtime_approvals WHERE tenant_id=$1 AND work_date BETWEEN $2::date AND $2::date+2", [ctx.tenant_id, date])).rows;
  // M04: skill requirements. A service with requirements is offered only by technicians whose verified, unexpired skills meet them.
  const reqRows = (await db.query("SELECT service_id,skill_id,min_level,require_certified FROM service_skill_requirements WHERE tenant_id=$1", [ctx.tenant_id])).rows;
  const skillReqs = new Map();
  for (const r of reqRows) skillReqs.set(r.service_id, [...(skillReqs.get(r.service_id) || []), r]);
  const techSkills = new Map();
  if (reqRows.length) {
    const have = (await db.query(`SELECT ts.technician_id,ts.skill_id,ts.level,
      EXISTS(SELECT 1 FROM technician_certifications c WHERE c.tenant_id=ts.tenant_id AND c.technician_id=ts.technician_id AND c.skill_id=ts.skill_id AND c.status='VERIFIED' AND (c.expires_on IS NULL OR c.expires_on>=$2::date)) AS certified
      FROM technician_skills ts WHERE ts.tenant_id=$1`, [ctx.tenant_id, date])).rows;
    for (const r of have) techSkills.set(r.technician_id, new Map([...(techSkills.get(r.technician_id) || []), [r.skill_id, r]]));
  }
  return {
    ...state,
    skillReqs,
    techSkills,
    date,
    base: shift(date, -1),
    days: new Map(rows.map((r) => [r.technician_id + ":" + r.day, r])),
    approved: new Set(approvals.map((r) => r.technician_id + ":" + r.day)),
    compiled: new Map(),
  };
}
// ---- interval helpers on half-open [a,b) minute pairs ----
function merge(list) {
  const sorted = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
function intersect(x, y) {
  const out = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    const a = Math.max(x[i][0], y[j][0]), b = Math.min(x[i][1], y[j][1]);
    if (a < b) out.push([a, b]);
    if (x[i][1] < y[j][1]) i++;
    else j++;
  }
  return out;
}
const within = (list, a, b) => list.some(([s, e]) => s <= a && b <= e);
const contains = (list, p) => list.some(([s, e]) => s <= p && p < e);
const overlap = (list, a, b) => list.reduce((n, [s, e]) => n + Math.max(0, Math.min(b, e) - Math.max(a, s)), 0);
// Effective regular/allowed intervals for one technician on the env's local timeline
// (position 0 = 00:00 of the day before env.date; 4 days are covered).
function compile(env, ctx, tech, serviceIds, urgent) {
  const key = tech.id + "|" + (urgent ? 1 : 0) + "|" + serviceIds.join(",");
  if (env.compiled.has(key)) return env.compiled.get(key);
  const policy = env.policy;
  const scopes = [
    "tenant",
    ...(tech.branch_id ? ["branch:" + tech.branch_id] : []),
    ...Object.entries(policy.teams).filter(([, t]) => t.members.includes(tech.id)).map(([k]) => "team:" + k),
    "tech:" + tech.id,
    ...serviceIds.map((id) => "service:" + id),
  ];
  const days = [0, 1, 2, 3].map((i) => shift(env.base, i));
  function dayRule(scope, day) {
    const layer = policy.layers[scope] || {}, daily = env.days.get(tech.id + ":" + day);
    let rule = layer[day] ?? layer[weekly(day)];
    let hard = Object.hasOwn(layer, day);
    if (scope === "tech:" + tech.id) {
      const legacy = daily
        ? [[daily.start_min, daily.end_min], ...(daily.extra_windows || []).map((w) => [w.startMin, w.endMin])]
        : tech.work_days.includes(new Date(day).getUTCDay()) ? [[tech.work_start, tech.work_end]] : [];
      if ((ctx.published_days_only && !daily && !layer[day]) || (daily && (!daily.available || (urgent && !daily.urgent_allowed)))) {
        rule = { regular: [], overtime: [] };
        hard = true;
      } else if (!rule) {
        rule = { regular: legacy, overtime: [] };
        hard = Boolean(daily);
      } else if (daily) {
        const clip = (xs) => xs.flatMap(([a, b]) => legacy.map(([c, d]) => [Math.max(a, c), Math.min(b, d)]).filter(([s, e]) => s < e));
        rule = { regular: clip(rule.regular), overtime: clip(rule.overtime) };
        hard = true;
      }
    }
    return { rule: rule || { regular: [[0, DAY]], overtime: [] }, hard };
  }
  let regular = null, allowed = null;
  for (const scope of scopes) {
    const rules = days.map((d) => dayRule(scope, d));
    const reg = [], all = [];
    rules.forEach(({ rule }, i) => {
      // A hard rule on the next day cuts off this day's overnight spill.
      const cap = rules[i + 1]?.hard ? (i + 1) * DAY : Infinity;
      for (const kind of ["regular", "overtime"])
        for (const [a, b] of rule[kind]) {
          const w = [i * DAY + a, Math.min(i * DAY + b, cap)];
          if (kind === "regular") reg.push(w);
          all.push(w);
        }
    });
    const r = merge(reg), a = merge(all);
    regular = regular ? intersect(regular, r) : r;
    allowed = allowed ? intersect(allowed, a) : a;
  }
  const value = { regular, allowed };
  env.compiled.set(key, value);
  return value;
}
function position(env, ctx, ms) {
  const c = civil(ms, ctx.timezone);
  return Math.round((Date.parse(c.day) - Date.parse(env.base)) / dayMs) * DAY + c.minute;
}
// Returns null when the job cannot be placed, otherwise its overtime minutes and configured fee.
function skillsOk(env, techId, serviceIds) {
  if (!env.skillReqs?.size) return true;
  const mine = env.techSkills.get(techId);
  for (const id of serviceIds)
    for (const r of env.skillReqs.get(id) || []) {
      const s = mine?.get(r.skill_id);
      if (!s || s.level < r.min_level || (r.require_certified && !s.certified)) return false;
    }
  return true;
}
function fits(env, ctx, tech, serviceIds, start, duration, urgent, buffer) {
  if (!skillsOk(env, tech.id, serviceIds)) return null;
  const ot = env.policy.ot;
  const { regular, allowed } = compile(env, ctx, tech, serviceIds, urgent);
  const count = duration + (ot.buffer === "always" || (urgent && ot.buffer === "urgent") ? buffer : 0);
  if (count <= 0) return null;
  const t0 = +start, p0 = position(env, ctx, t0);
  let segments;
  if (position(env, ctx, t0 + (count - 1) * 60000) - p0 === count - 1) segments = [[p0, p0 + count]];
  else {
    // The job crosses a UTC-offset change: map each minute to its local position exactly.
    segments = [];
    for (let i = 0; i < count; i++) {
      const p = position(env, ctx, t0 + i * 60000), last = segments[segments.length - 1];
      if (last && last[1] === p) last[1]++;
      else segments.push([p, p + 1]);
    }
  }
  if (!segments.every(([a, b]) => within(allowed, a, b))) return null;
  const outside = segments.reduce((n, [a, b]) => n + (b - a) - overlap(regular, a, b), 0);
  if (!outside) return { overtime_minutes: 0, fee: 0 };
  const beganOutside = !contains(regular, segments[0][0]);
  if (outside > ot.max || (beganOutside ? !(ot.start || (urgent && ot.emergency)) : !ot.finish)) return null;
  if (ot.approval) {
    const otDays = new Set();
    for (const [a, b] of segments)
      for (const [s, e] of intersect([[a, b]], complement(regular, a, b)))
        for (let d = Math.floor(s / DAY); d <= Math.floor((e - 1) / DAY); d++) otDays.add(d);
    for (const d of otDays) if (!env.approved.has(tech.id + ":" + shift(env.base, d))) return null;
  }
  return { overtime_minutes: outside, fee: ot.fee };
}
function complement(list, a, b) {
  const out = [];
  let cursor = a;
  for (const [s, e] of list) {
    if (e <= cursor || s >= b) continue;
    if (s > cursor) out.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (cursor < b) out.push([cursor, b]);
  return out;
}
module.exports = { skillsOk, defaults, validate, validDay, environment, current, civil, fits, compile, merge, intersect };
