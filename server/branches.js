"use strict";
// M03 Phase E: branch management, branch-scoped staff, leave, holidays and workforce availability.
// Everything feeds the existing scheduling engine and its single calendar authority: leave becomes unavailable work days, holidays are
// merged into the policy layers, branch services/territories filter technician eligibility. No second calendar.
const { fail, text, integer, uuid, audit } = require("./lib");
const { calendarLock } = require("./scheduling/core");

const staff = ["owner", "admin", "dispatcher"];
const opt = (v, max) => (v === undefined || v === null || v === "" ? "" : text(v, max));
const dateOf = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v))) fail(400, "INVALID_DATE");
  return String(v);
};
// null = unrestricted (owners, customers, technicians, and staff without branch rows); otherwise the branches the person is limited to.
async function branchScope(db, ctx) {
  if (!["admin", "dispatcher"].includes(ctx.role)) return null;
  const rows = (await db.query("SELECT branch_id FROM membership_branches WHERE tenant_id=$1 AND user_id=$2", [ctx.tenant_id, ctx.user_id])).rows;
  return rows.length ? rows.map((r) => r.branch_id) : null;
}
async function activeJobsOnDates(db, tenantId, technicianId, from, to) {
  return (
    await db.query(
      `SELECT j.id,j.start_at FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id JOIN tenants t ON t.id=j.tenant_id
        WHERE j.tenant_id=$1 AND a.technician_id=$2 AND a.active AND (j.start_at AT TIME ZONE t.timezone)::date BETWEEN $3::date AND $4::date ORDER BY j.start_at`,
      [tenantId, technicianId, from, to],
    )
  ).rows;
}
function installBranches(route) {
  const admins = ["owner", "admin"];
  const inScope = async (db, ctx, branchId) => {
    const scope = await branchScope(db, ctx);
    if (scope && !scope.includes(branchId)) fail(403, "BRANCH_SCOPE_FORBIDDEN");
  };
  route("get", "/api/branches/overview", staff, async (db, req, ctx) => {
    const scope = await branchScope(db, ctx);
    const rows = (
      await db.query(
        `SELECT b.id,b.name,b.address,b.phone,b.active,
          (SELECT count(*)::int FROM technicians t WHERE t.tenant_id=b.tenant_id AND t.branch_id=b.id) AS technicians,
          COALESCE((SELECT json_agg(s.service_id) FROM branch_services s WHERE s.tenant_id=b.tenant_id AND s.branch_id=b.id),'[]') AS service_ids,
          COALESCE((SELECT json_agg(r.region_code) FROM branch_regions r WHERE r.tenant_id=b.tenant_id AND r.branch_id=b.id),'[]') AS region_codes
         FROM branches b WHERE b.tenant_id=$1 AND ($2::uuid[] IS NULL OR b.id=ANY($2)) ORDER BY b.name`,
        [ctx.tenant_id, scope],
      )
    ).rows;
    return rows;
  });
  route("patch", "/api/branches/:id", admins, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const id = uuid(req.params.id), b = req.body;
    const cur = (await db.query("SELECT * FROM branches WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, id])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    if (b.active !== undefined && typeof b.active !== "boolean") fail(400, "INVALID_BRANCH");
    const active = b.active ?? cur.active;
    if (cur.active && !active) {
      // A branch with future work cannot be switched off underneath it.
      const open = (await db.query("SELECT 1 FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id JOIN technicians t ON t.tenant_id=a.tenant_id AND t.id=a.technician_id WHERE j.tenant_id=$1 AND t.branch_id=$2 AND a.active AND a.busy_end_at>now() LIMIT 1", [ctx.tenant_id, id])).rowCount;
      if (open) fail(409, "BRANCH_HAS_ACTIVE_JOBS");
    }
    const r = await db.query("UPDATE branches SET name=$3,address=$4,phone=$5,active=$6,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,name,address,phone,active,version", [ctx.tenant_id, id, b.name === undefined ? cur.name : text(b.name, 120), b.address === undefined ? cur.address : text(b.address, 1000), b.phone === undefined ? cur.phone : opt(b.phone, 50), active]);
    await audit(db, ctx, "branch.updated", id, { active });
    return r.rows[0];
  });
  // Branch-specific service availability and territories. An empty list means "no restriction".
  route("put", "/api/branches/:id/services", admins, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const id = uuid(req.params.id), ids = [...new Set((req.body.service_ids || []).map(uuid))];
    if (ids.length > 200 || !(await db.query("SELECT 1 FROM branches WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    if (ids.length && (await db.query("SELECT count(*)::int n FROM services WHERE tenant_id=$1 AND id=ANY($2)", [ctx.tenant_id, ids])).rows[0].n !== ids.length) fail(400, "INVALID_SERVICE");
    await db.query("DELETE FROM branch_services WHERE tenant_id=$1 AND branch_id=$2", [ctx.tenant_id, id]);
    if (ids.length) await db.query("INSERT INTO branch_services(tenant_id,branch_id,service_id) SELECT $1,$2,unnest($3::uuid[])", [ctx.tenant_id, id, ids]);
    await audit(db, ctx, "branch.services_saved", id, { count: ids.length });
    return { service_ids: ids };
  });
  route("put", "/api/branches/:id/regions", admins, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const id = uuid(req.params.id), codes = [...new Set((req.body.region_codes || []).map((c) => text(c, 50)))];
    if (codes.length > 100 || !(await db.query("SELECT 1 FROM branches WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, id])).rowCount) fail(404, "NOT_FOUND");
    if (codes.length && (await db.query("SELECT count(*)::int n FROM service_regions WHERE tenant_id=$1 AND code=ANY($2)", [ctx.tenant_id, codes])).rows[0].n !== codes.length) fail(400, "INVALID_REGION");
    await db.query("DELETE FROM branch_regions WHERE tenant_id=$1 AND branch_id=$2", [ctx.tenant_id, id]);
    if (codes.length) await db.query("INSERT INTO branch_regions(tenant_id,branch_id,region_code) SELECT $1,$2,unnest($3::text[])", [ctx.tenant_id, id, codes]);
    await audit(db, ctx, "branch.regions_saved", id, { count: codes.length });
    return { region_codes: codes };
  });
  // Branch-scoped permissions for admins and dispatchers (owner only; owners themselves are never restricted).
  route("get", "/api/members/branches", ["owner"], async (db, req, ctx) =>
    (await db.query("SELECT m.user_id,u.name,m.role,COALESCE((SELECT json_agg(mb.branch_id) FROM membership_branches mb WHERE mb.tenant_id=m.tenant_id AND mb.user_id=m.user_id),'[]') AS branch_ids FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.active AND m.role IN ('admin','dispatcher') ORDER BY u.name", [ctx.tenant_id])).rows,
  );
  route("put", "/api/members/:userId/branches", ["owner"], async (db, req, ctx) => {
    const user = uuid(req.params.userId), ids = [...new Set((req.body.branch_ids || []).map(uuid))];
    const m = (await db.query("SELECT role FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND active", [ctx.tenant_id, user])).rows[0];
    if (!m || !["admin", "dispatcher"].includes(m.role)) fail(404, "NOT_FOUND");
    if (ids.length && (await db.query("SELECT count(*)::int n FROM branches WHERE tenant_id=$1 AND id=ANY($2)", [ctx.tenant_id, ids])).rows[0].n !== ids.length) fail(400, "INVALID_BRANCH");
    await db.query("DELETE FROM membership_branches WHERE tenant_id=$1 AND user_id=$2", [ctx.tenant_id, user]);
    if (ids.length) await db.query("INSERT INTO membership_branches(tenant_id,user_id,branch_id) SELECT $1,$2,unnest($3::uuid[])", [ctx.tenant_id, user, ids]);
    await audit(db, ctx, "membership.branch_scope_saved", user, { branches: ids.length });
    return { branch_ids: ids };
  });

  // --- leave ---------------------------------------------------------------------------------------------------------------------
  const leaveSql = `SELECT l.id,l.technician_id,u.name AS technician_name,t.branch_id,l.start_date::text AS start_date,l.end_date::text AS end_date,l.kind,l.reason,l.status,l.decided_at,l.decision_note,l.created_at
    FROM leave_requests l JOIN technicians t ON t.tenant_id=l.tenant_id AND t.id=l.technician_id JOIN users u ON u.id=l.technician_id`;
  route("get", "/api/leave", [...staff, "technician"], async (db, req, ctx) => {
    const scope = await branchScope(db, ctx);
    return (await db.query(`${leaveSql} WHERE l.tenant_id=$1 AND ($2::uuid IS NULL OR l.technician_id=$2) AND ($3::uuid[] IS NULL OR t.branch_id=ANY($3)) ORDER BY l.start_date DESC LIMIT 200`, [ctx.tenant_id, ctx.role === "technician" ? ctx.user_id : null, scope])).rows;
  });
  route("post", "/api/leave", [...staff, "technician"], async (db, req, ctx) => {
    const b = req.body, tech = ctx.role === "technician" ? ctx.user_id : uuid(b.technician_id);
    const from = dateOf(b.start_date), to = dateOf(b.end_date);
    if (to < from) fail(400, "INVALID_DATE");
    if (!["LEAVE", "SICK", "PERSONAL", "OTHER"].includes(b.kind)) fail(400, "INVALID_LEAVE_KIND");
    const t = (await db.query("SELECT branch_id FROM technicians WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, tech])).rows[0];
    if (!t) fail(404, "NOT_FOUND");
    if (ctx.role !== "technician") await inScope(db, ctx, t.branch_id);
    const r = await db.query("INSERT INTO leave_requests(tenant_id,technician_id,start_date,end_date,kind,reason,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,status", [ctx.tenant_id, tech, from, to, b.kind, opt(b.reason, 500), ctx.user_id]);
    await audit(db, ctx, "leave.requested", r.rows[0].id, { technician_id: tech, from, to });
    return r.rows[0];
  });
  route("get", "/api/leave/:id/conflicts", staff, async (db, req, ctx) => {
    const l = (await db.query("SELECT technician_id,start_date::text AS s,end_date::text AS e FROM leave_requests WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!l) fail(404, "NOT_FOUND");
    return activeJobsOnDates(db, ctx.tenant_id, l.technician_id, l.s, l.e);
  });
  route("post", "/api/leave/:id/decision", staff, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const l = (await db.query(`SELECT l.*,l.start_date::text AS s,l.end_date::text AS e,t.branch_id FROM leave_requests l JOIN technicians t ON t.tenant_id=l.tenant_id AND t.id=l.technician_id WHERE l.tenant_id=$1 AND l.id=$2 FOR UPDATE OF l`, [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!l) fail(404, "NOT_FOUND");
    await inScope(db, ctx, l.branch_id);
    const decision = req.body.decision;
    if (!["APPROVED", "REJECTED"].includes(decision)) fail(400, "INVALID_DECISION");
    if (l.status !== "PENDING") fail(409, "LEAVE_STATE_INVALID");
    if (decision === "APPROVED") {
      // Leave cannot be approved over booked work: the jobs must be reassigned first (single calendar authority).
      if ((await activeJobsOnDates(db, ctx.tenant_id, l.technician_id, l.s, l.e)).length) fail(409, "LEAVE_CONFLICT");
      await db.query(
        `INSERT INTO work_days(tenant_id,technician_id,date,available,start_min,end_min,max_jobs,leave_request_id) SELECT $1,$2,d::date,false,0,1440,1,$5 FROM generate_series($3::date,$4::date,interval '1 day') d
         ON CONFLICT(tenant_id,technician_id,date) DO UPDATE SET available=false,leave_request_id=EXCLUDED.leave_request_id`,
        [ctx.tenant_id, l.technician_id, l.s, l.e, l.id],
      );
    }
    await db.query("UPDATE leave_requests SET status=$3,decided_by=$4,decided_at=now(),decision_note=$5 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, l.id, decision, ctx.user_id, opt(req.body.note, 500) || null]);
    await audit(db, ctx, `leave.${decision.toLowerCase()}`, l.id, { technician_id: l.technician_id });
    return { id: l.id, status: decision };
  });
  route("post", "/api/leave/:id/cancel", [...staff, "technician"], async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const l = (await db.query("SELECT * FROM leave_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!l || (ctx.role === "technician" && l.technician_id !== ctx.user_id)) fail(404, "NOT_FOUND");
    if (!["PENDING", "APPROVED"].includes(l.status)) fail(409, "LEAVE_STATE_INVALID");
    await db.query("UPDATE leave_requests SET status='CANCELLED',decided_by=COALESCE(decided_by,$3),decided_at=COALESCE(decided_at,now()) WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, l.id, ctx.user_id]);
    // Free the days again (only the days this request closed, and only from today on).
    await db.query("DELETE FROM work_days w USING tenants t WHERE w.tenant_id=$1 AND w.leave_request_id=$2 AND t.id=w.tenant_id AND w.date>=(now() AT TIME ZONE t.timezone)::date", [ctx.tenant_id, l.id]);
    await audit(db, ctx, "leave.cancelled", l.id);
    return { id: l.id, status: "CANCELLED" };
  });

  // --- holidays ----------------------------------------------------------------------------------------------------------------------
  route("get", "/api/holidays", [...staff, "technician"], async (db, req, ctx) =>
    (await db.query("SELECT h.id,h.branch_id,b.name AS branch_name,h.date::text AS date,h.name FROM holidays h LEFT JOIN branches b ON b.tenant_id=h.tenant_id AND b.id=h.branch_id WHERE h.tenant_id=$1 ORDER BY h.date DESC LIMIT 400", [ctx.tenant_id])).rows,
  );
  route("post", "/api/holidays", admins, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    const date = dateOf(req.body.date), branch = req.body.branch_id ? uuid(req.body.branch_id) : null;
    if (branch && !(await db.query("SELECT 1 FROM branches WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, branch])).rowCount) fail(404, "NOT_FOUND");
    // A holiday cannot silently cover booked work; the affected jobs must be moved first.
    const booked = (await db.query(
      `SELECT count(*)::int n FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id JOIN technicians t ON t.tenant_id=a.tenant_id AND t.id=a.technician_id JOIN tenants z ON z.id=j.tenant_id
        WHERE j.tenant_id=$1 AND a.active AND (j.start_at AT TIME ZONE z.timezone)::date=$2::date AND ($3::uuid IS NULL OR t.branch_id=$3)`, [ctx.tenant_id, date, branch])).rows[0].n;
    if (booked) fail(409, "HOLIDAY_CONFLICT");
    const r = await db.query("INSERT INTO holidays(tenant_id,branch_id,date,name,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,branch_id,date::text AS date,name", [ctx.tenant_id, branch, date, text(req.body.name, 120), ctx.user_id]);
    await audit(db, ctx, "holiday.created", r.rows[0].id, { date, branch_id: branch });
    return r.rows[0];
  });
  route("delete", "/api/holidays/:id", admins, async (db, req, ctx) => {
    const r = await db.query("DELETE FROM holidays WHERE tenant_id=$1 AND id=$2 RETURNING id,date::text AS date", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(db, ctx, "holiday.deleted", r.rows[0].id, { date: r.rows[0].date });
    return { id: r.rows[0].id };
  });

  // --- workforce availability ----------------------------------------------------------------------------------------------------------
  route("get", "/api/workforce/availability", staff, async (db, req, ctx) => {
    const from = dateOf(req.query.from), to = dateOf(req.query.to);
    if (to < from || Date.parse(to) - Date.parse(from) > 31 * 86400000) fail(400, "INVALID_PERIOD");
    const scope = await branchScope(db, ctx);
    const branch = req.query.branch_id ? uuid(req.query.branch_id) : null;
    if (branch && scope && !scope.includes(branch)) fail(403, "BRANCH_SCOPE_FORBIDDEN");
    return (
      await db.query(
        `SELECT t.id AS technician_id,u.name,t.branch_id,d::date::text AS date,
          EXISTS(SELECT 1 FROM work_days w WHERE w.tenant_id=t.tenant_id AND w.technician_id=t.id AND w.date=d::date AND NOT w.available) AS unavailable,
          EXISTS(SELECT 1 FROM leave_requests l WHERE l.tenant_id=t.tenant_id AND l.technician_id=t.id AND l.status='APPROVED' AND d::date BETWEEN l.start_date AND l.end_date) AS on_leave,
          EXISTS(SELECT 1 FROM holidays h WHERE h.tenant_id=t.tenant_id AND h.date=d::date AND (h.branch_id IS NULL OR h.branch_id=t.branch_id)) AS holiday,
          (SELECT count(*)::int FROM allocations a JOIN jobs j ON j.tenant_id=a.tenant_id AND j.id=a.job_id WHERE a.tenant_id=t.tenant_id AND a.technician_id=t.id AND a.active AND (j.start_at AT TIME ZONE z.timezone)::date=d::date) AS jobs
         FROM technicians t JOIN users u ON u.id=t.id JOIN memberships m ON m.tenant_id=t.tenant_id AND m.user_id=t.id AND m.active JOIN tenants z ON z.id=t.tenant_id
         CROSS JOIN generate_series($2::date,$3::date,interval '1 day') d
         WHERE t.tenant_id=$1 AND ($4::uuid IS NULL OR t.branch_id=$4) AND ($5::uuid[] IS NULL OR t.branch_id=ANY($5)) ORDER BY u.name,d`,
        [ctx.tenant_id, from, to, branch, scope],
      )
    ).rows;
  });
}
module.exports = { installBranches, branchScope };
