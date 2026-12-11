"use strict";
// M04 Phase C: skill profiles, service skill requirements (enforced inside the scheduling engine via environment()/fits()), certifications with manual
// verification evidence, teams and capabilities, workload and factual performance evidence, membership lifecycle history.
// No KYC claim: a certification is VERIFIED only by tenant staff through MANUAL_REVIEW. Performance is evidence (counts), never an automatic penalty.
const { fail, text, integer, uuid, audit } = require("./lib");
const { calendarLock } = require("./scheduling/core");

const admins = ["owner", "admin"];
const staff = ["owner", "admin", "dispatcher", "accountant"];
const optText = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
const date = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) fail(400, "INVALID_DATE");
  return v;
};
const EFFECTIVE = "CASE WHEN c.status='VERIFIED' AND c.expires_on IS NOT NULL AND c.expires_on<(now() AT TIME ZONE t.timezone)::date THEN 'EXPIRED' ELSE c.status END";

async function bookingTeam(db, ctx, id, branches, { existing = false } = {}) {
  if (!existing) await require("./subscription").enforce(db, ctx, { path: "/api/teams", method: "GET" });
  const { rows: [team] } = await db.query(
    "SELECT id,name,branch_id,lead_technician_id FROM teams WHERE tenant_id=$1 AND id=$2 AND active",
    [ctx.tenant_id, uuid(id)]);
  if (!team || (branches && !branches.includes(team.branch_id))) fail(404, "TEAM_NOT_AVAILABLE");
  const members = (await db.query(
    "SELECT technician_id FROM team_members WHERE tenant_id=$1 AND team_id=$2",
    [ctx.tenant_id, team.id])).rows;
  return { id: team.id, name: team.name, technicians: new Set([team.lead_technician_id, ...members.map((m) => m.technician_id)].filter(Boolean)) };
}

function installWorkforce(route) {
  // --- skills catalog ---
  route("get", "/api/skills", [...staff, "technician"], async (db, req, ctx) => (await db.query("SELECT id,code,name,active FROM skills WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/skills", admins, async (db, req, ctx) => {
    const r = await db.query("INSERT INTO skills(tenant_id,code,name) VALUES($1,$2,$3) RETURNING id,code,name,active", [ctx.tenant_id, text(req.body.code, 40), text(req.body.name, 120)]);
    await audit(db, ctx, "skill.created", r.rows[0].id);
    return r.rows[0];
  });
  route("post", "/api/skills/:id/deactivate", admins, async (db, req, ctx) => {
    const r = await db.query("UPDATE skills SET active=false WHERE tenant_id=$1 AND id=$2 RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { deactivated: true };
  });
  // --- technician skill profile ---
  route("get", "/api/skills/technician/:id", [...staff, "technician"], async (db, req, ctx) => {
    const id = uuid(req.params.id);
    if (ctx.role === "technician" && id !== ctx.user_id) fail(403, "ROLE_FORBIDDEN");
    return (await db.query("SELECT ts.skill_id,s.code,s.name,ts.level,ts.note,EXISTS(SELECT 1 FROM technician_certifications c WHERE c.tenant_id=ts.tenant_id AND c.technician_id=ts.technician_id AND c.skill_id=ts.skill_id AND c.status='VERIFIED' AND (c.expires_on IS NULL OR c.expires_on>=(now() AT TIME ZONE t.timezone)::date)) AS certified FROM technician_skills ts JOIN skills s ON s.tenant_id=ts.tenant_id AND s.id=ts.skill_id JOIN tenants t ON t.id=ts.tenant_id WHERE ts.tenant_id=$1 AND ts.technician_id=$2 ORDER BY s.name", [ctx.tenant_id, id])).rows;
  });
  route("put", "/api/skills/technician/:id", admins, async (db, req, ctx) => {
    const id = uuid(req.params.id);
    if (!Array.isArray(req.body.skills) || req.body.skills.length > 100) fail(400, "INVALID_SKILLS");
    if (!(await db.query("SELECT 1 FROM technicians WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    await db.query("DELETE FROM technician_skills WHERE tenant_id=$1 AND technician_id=$2", [ctx.tenant_id, id]);
    for (const s of req.body.skills) await db.query("INSERT INTO technician_skills(tenant_id,technician_id,skill_id,level,note,updated_by) VALUES($1,$2,$3,$4,$5,$6)", [ctx.tenant_id, id, uuid(s.skill_id), integer(s.level, 1, 5), optText(s.note, 300), ctx.user_id]);
    await audit(db, ctx, "skills.profile_set", id, { count: req.body.skills.length });
    return { count: req.body.skills.length };
  });
  // --- service requirements (enforced by the scheduling engine for every channel) ---
  route("get", "/api/skills/service/:id", [...staff, "technician"], async (db, req, ctx) => (await db.query("SELECT r.skill_id,s.code,s.name,r.min_level,r.require_certified FROM service_skill_requirements r JOIN skills s ON s.tenant_id=r.tenant_id AND s.id=r.skill_id WHERE r.tenant_id=$1 AND r.service_id=$2 ORDER BY s.name", [ctx.tenant_id, uuid(req.params.id)])).rows);
  route("put", "/api/skills/service/:id", admins, async (db, req, ctx) => {
    const id = uuid(req.params.id);
    if (!Array.isArray(req.body.requirements) || req.body.requirements.length > 30) fail(400, "INVALID_REQUIREMENTS");
    if (!(await db.query("SELECT 1 FROM services WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    await db.query("DELETE FROM service_skill_requirements WHERE tenant_id=$1 AND service_id=$2", [ctx.tenant_id, id]);
    for (const r of req.body.requirements) await db.query("INSERT INTO service_skill_requirements(tenant_id,service_id,skill_id,min_level,require_certified) VALUES($1,$2,$3,$4,$5)", [ctx.tenant_id, id, uuid(r.skill_id), integer(r.min_level ?? 1, 1, 5), r.require_certified === true]);
    await audit(db, ctx, "skills.requirements_set", id, { count: req.body.requirements.length });
    return { count: req.body.requirements.length };
  });
  // --- certifications ---
  route("get", "/api/certifications", [...staff, "technician"], async (db, req, ctx) => {
    const tech = ctx.role === "technician" ? ctx.user_id : req.query.technician_id ? uuid(req.query.technician_id) : null;
    return (await db.query(`SELECT c.id,c.technician_id,c.skill_id,c.name,c.issuer,c.certificate_no,c.issued_on::text,c.expires_on::text,c.evidence_note,c.status AS recorded_status,${EFFECTIVE} AS status,c.verification_method,c.reviewed_by,c.reviewed_at,c.review_note,c.created_at
      FROM technician_certifications c JOIN tenants t ON t.id=c.tenant_id WHERE c.tenant_id=$1 AND ($2::uuid IS NULL OR c.technician_id=$2) ORDER BY c.created_at DESC LIMIT 200`, [ctx.tenant_id, tech])).rows;
  });
  route("post", "/api/certifications", [...admins, "technician"], async (db, req, ctx) => {
    const b = req.body, tech = ctx.role === "technician" ? ctx.user_id : uuid(b.technician_id);
    if (!(await db.query("SELECT 1 FROM technicians WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, tech])).rowCount) fail(404, "NOT_FOUND");
    const r = await db.query("INSERT INTO technician_certifications(tenant_id,technician_id,skill_id,name,issuer,certificate_no,issued_on,expires_on,evidence_note,submitted_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,status", [ctx.tenant_id, tech, b.skill_id ? uuid(b.skill_id) : null, text(b.name, 160), optText(b.issuer, 160), optText(b.certificate_no, 80), b.issued_on ? date(b.issued_on) : null, b.expires_on ? date(b.expires_on) : null, optText(b.evidence_note, 1000), ctx.user_id]);
    await audit(db, ctx, "certification.submitted", r.rows[0].id);
    return r.rows[0];
  });
  // Review is a human decision by tenant staff; self-review by the certificate holder is refused.
  route("post", "/api/certifications/:id/review", admins, async (db, req, ctx) => {
    const decision = req.body.decision;
    if (!["VERIFIED", "REJECTED", "REVOKED"].includes(decision)) fail(400, "INVALID_DECISION");
    const c = (await db.query("SELECT technician_id,status FROM technician_certifications WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!c) fail(404, "NOT_FOUND");
    if (c.technician_id === ctx.user_id) fail(403, "SELF_REVIEW_FORBIDDEN");
    if (decision === "REVOKED" && c.status !== "VERIFIED") fail(409, "CERTIFICATION_STATE_INVALID");
    if (decision !== "REVOKED" && c.status !== "PENDING") fail(409, "CERTIFICATION_STATE_INVALID");
    const r = await db.query("UPDATE technician_certifications SET status=$3,verification_method=CASE WHEN $3='VERIFIED' THEN 'MANUAL_REVIEW' ELSE verification_method END,reviewed_by=$4,reviewed_at=now(),review_note=$5 WHERE tenant_id=$1 AND id=$2 RETURNING id,status", [ctx.tenant_id, req.params.id, decision, ctx.user_id, text(req.body.note, 500)]);
    await audit(db, ctx, "certification." + decision.toLowerCase(), r.rows[0].id);
    return r.rows[0];
  });
  // --- teams and capabilities ---
  route("get", "/api/teams", [...staff, "technician"], async (db, req, ctx) => (await db.query("SELECT t.id,t.name,t.branch_id,t.lead_technician_id,t.active,(SELECT count(*)::int FROM team_members m WHERE m.tenant_id=t.tenant_id AND m.team_id=t.id) AS members FROM teams t WHERE t.tenant_id=$1 ORDER BY t.name", [ctx.tenant_id])).rows);
  route("post", "/api/teams", admins, async (db, req, ctx) => {
    const r = await db.query("INSERT INTO teams(tenant_id,name,branch_id,lead_technician_id) VALUES($1,$2,$3,$4) RETURNING id,name", [ctx.tenant_id, text(req.body.name, 120), req.body.branch_id ? uuid(req.body.branch_id) : null, req.body.lead_technician_id ? uuid(req.body.lead_technician_id) : null]);
    await audit(db, ctx, "team.created", r.rows[0].id);
    return r.rows[0];
  });
  route("put", "/api/teams/:id/members", admins, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const id = uuid(req.params.id);
    if (!(await db.query("SELECT 1 FROM teams WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    if (!Array.isArray(req.body.technician_ids) || req.body.technician_ids.length > 200) fail(400, "INVALID_MEMBERS");
    await db.query("DELETE FROM team_members WHERE tenant_id=$1 AND team_id=$2", [ctx.tenant_id, id]);
    for (const t of new Set(req.body.technician_ids)) await db.query("INSERT INTO team_members(tenant_id,team_id,technician_id) VALUES($1,$2,$3)", [ctx.tenant_id, id, uuid(t)]);
    await audit(db, ctx, "team.members_set", id, { count: req.body.technician_ids.length });
    return { count: new Set(req.body.technician_ids).size };
  });
  route("get", "/api/teams/:id/capabilities", staff, async (db, req, ctx) => {
    const id = uuid(req.params.id);
    const skills = (await db.query(`SELECT s.id AS skill_id,s.code,s.name,max(ts.level)::int AS best_level,count(*)::int AS members_with_skill,
      count(*) FILTER (WHERE EXISTS(SELECT 1 FROM technician_certifications c WHERE c.tenant_id=ts.tenant_id AND c.technician_id=ts.technician_id AND c.skill_id=ts.skill_id AND c.status='VERIFIED' AND (c.expires_on IS NULL OR c.expires_on>=(now() AT TIME ZONE z.timezone)::date)))::int AS members_certified
      FROM team_members m JOIN technician_skills ts ON ts.tenant_id=m.tenant_id AND ts.technician_id=m.technician_id JOIN skills s ON s.tenant_id=ts.tenant_id AND s.id=ts.skill_id JOIN tenants z ON z.id=m.tenant_id
      WHERE m.tenant_id=$1 AND m.team_id=$2 GROUP BY s.id,s.code,s.name ORDER BY s.name`, [ctx.tenant_id, id])).rows;
    const services = (await db.query(`SELECT v.id,v.name FROM services v WHERE v.tenant_id=$1 AND v.active AND NOT EXISTS(
      SELECT 1 FROM service_skill_requirements r WHERE r.tenant_id=v.tenant_id AND r.service_id=v.id AND NOT EXISTS(
        SELECT 1 FROM team_members m JOIN technician_skills ts ON ts.tenant_id=m.tenant_id AND ts.technician_id=m.technician_id AND ts.skill_id=r.skill_id AND ts.level>=r.min_level
        WHERE m.tenant_id=v.tenant_id AND m.team_id=$2 AND (NOT r.require_certified OR EXISTS(SELECT 1 FROM technician_certifications c JOIN tenants z ON z.id=c.tenant_id WHERE c.tenant_id=ts.tenant_id AND c.technician_id=ts.technician_id AND c.skill_id=ts.skill_id AND c.status='VERIFIED' AND (c.expires_on IS NULL OR c.expires_on>=(now() AT TIME ZONE z.timezone)::date)))))
      ORDER BY v.name`, [ctx.tenant_id, id])).rows;
    return { team_id: id, skills, deliverable_services: services, note: "A service is deliverable by the team when some member meets each of its skill requirements." };
  });
  // --- eligibility explanation, workload and performance evidence ---
  route("get", "/api/team-insights/eligibility", staff, async (db, req, ctx) => {
    const svc = uuid(req.query.service_id);
    const reqs = (await db.query("SELECT r.skill_id,s.name,r.min_level,r.require_certified FROM service_skill_requirements r JOIN skills s ON s.tenant_id=r.tenant_id AND s.id=r.skill_id WHERE r.tenant_id=$1 AND r.service_id=$2", [ctx.tenant_id, svc])).rows;
    const techs = (await db.query("SELECT t.id,u.name FROM technicians t JOIN users u ON u.id=t.id WHERE t.tenant_id=$1 ORDER BY u.name", [ctx.tenant_id])).rows;
    const out = [];
    for (const t of techs) {
      const have = (await db.query("SELECT ts.skill_id,ts.level,EXISTS(SELECT 1 FROM technician_certifications c JOIN tenants z ON z.id=c.tenant_id WHERE c.tenant_id=ts.tenant_id AND c.technician_id=ts.technician_id AND c.skill_id=ts.skill_id AND c.status='VERIFIED' AND (c.expires_on IS NULL OR c.expires_on>=(now() AT TIME ZONE z.timezone)::date)) AS certified FROM technician_skills ts WHERE ts.tenant_id=$1 AND ts.technician_id=$2", [ctx.tenant_id, t.id])).rows;
      const gaps = reqs.filter((r) => { const h = have.find((x) => x.skill_id === r.skill_id); return !h || h.level < r.min_level || (r.require_certified && !h.certified); }).map((r) => ({ skill: r.name, min_level: r.min_level, require_certified: r.require_certified }));
      out.push({ technician_id: t.id, name: t.name, eligible: gaps.length === 0, gaps });
    }
    return out;
  });
  route("get", "/api/team-insights/workload", staff, async (db, req, ctx) => {
    const from = date(req.query.from), to = date(req.query.to);
    if (to < from || Date.parse(to) - Date.parse(from) > 92 * 86400000) fail(400, "INVALID_PERIOD");
    return {
      basis: "technician working window and weekdays; booked minutes from non-cancelled jobs",
      rows: (await db.query(`SELECT t.id AS technician_id,u.name,
        (SELECT count(*)::int FROM jobs j WHERE j.tenant_id=t.tenant_id AND j.technician_id=t.id AND j.state<>'CANCELLED' AND (j.start_at AT TIME ZONE z.timezone)::date BETWEEN $2 AND $3) AS jobs,
        (SELECT COALESCE(sum(j.duration_min),0)::int FROM jobs j WHERE j.tenant_id=t.tenant_id AND j.technician_id=t.id AND j.state<>'CANCELLED' AND (j.start_at AT TIME ZONE z.timezone)::date BETWEEN $2 AND $3) AS booked_minutes,
        ((SELECT count(*) FROM generate_series($2::date,$3::date,interval '1 day') d WHERE extract(dow FROM d)::int=ANY(t.work_days))*(t.work_end-t.work_start))::int AS available_minutes
        FROM technicians t JOIN users u ON u.id=t.id JOIN tenants z ON z.id=t.tenant_id WHERE t.tenant_id=$1 ORDER BY u.name`, [ctx.tenant_id, from, to])).rows.map((r) => ({ ...r, utilization_bp: r.available_minutes ? Math.round((r.booked_minutes * 10000) / r.available_minutes) : null })),
    };
  });
  route("get", "/api/team-insights/performance", staff, async (db, req, ctx) => {
    const from = date(req.query.from), to = date(req.query.to);
    return {
      note: "Factual counts from job, warranty and SLA records. They are evidence for review, not a score, and trigger no automatic action.",
      rows: (await db.query(`SELECT t.id AS technician_id,u.name,
        count(j.id)::int AS assigned,
        count(j.id) FILTER (WHERE j.state IN ('COMPLETION_SUBMITTED','ACCEPTED'))::int AS completed,
        count(j.id) FILTER (WHERE j.state='CANCELLED')::int AS cancelled,
        (SELECT count(*)::int FROM warranty_requests wr JOIN warranties w ON w.tenant_id=wr.tenant_id AND w.id=wr.warranty_id JOIN jobs oj ON oj.tenant_id=w.tenant_id AND oj.id=w.job_id WHERE oj.tenant_id=t.tenant_id AND oj.technician_id=t.id AND (oj.start_at AT TIME ZONE z.timezone)::date BETWEEN $2 AND $3) AS warranty_requests,
        (SELECT count(*)::int FROM sla_breaches b JOIN jobs bj ON bj.tenant_id=b.tenant_id AND bj.id=b.job_id WHERE bj.tenant_id=t.tenant_id AND bj.technician_id=t.id AND (bj.start_at AT TIME ZONE z.timezone)::date BETWEEN $2 AND $3) AS sla_breaches,
        (SELECT count(*)::int FROM technician_certifications c WHERE c.tenant_id=t.tenant_id AND c.technician_id=t.id AND c.status='VERIFIED' AND (c.expires_on IS NULL OR c.expires_on>=(now() AT TIME ZONE z.timezone)::date)) AS valid_certifications
        FROM technicians t JOIN users u ON u.id=t.id JOIN tenants z ON z.id=t.tenant_id
        LEFT JOIN jobs j ON j.tenant_id=t.tenant_id AND j.technician_id=t.id AND (j.start_at AT TIME ZONE z.timezone)::date BETWEEN $2 AND $3
        WHERE t.tenant_id=$1 GROUP BY t.id,t.tenant_id,u.name,z.timezone ORDER BY u.name`, [ctx.tenant_id, from, to])).rows,
    };
  });
  route("get", "/api/membership-events", admins, async (db, req, ctx) => (await db.query("SELECT e.at,e.user_id,u.name,e.event,e.role,e.actor_id FROM membership_events e JOIN users u ON u.id=e.user_id WHERE e.tenant_id=$1 AND ($2::uuid IS NULL OR e.user_id=$2) ORDER BY e.seq DESC LIMIT 200", [ctx.tenant_id, req.query.user_id ? uuid(req.query.user_id) : null])).rows);
}
module.exports = { installWorkforce, bookingTeam };
