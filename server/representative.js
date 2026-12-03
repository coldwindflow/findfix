"use strict";
// M05 Phase B: corporate representative portal. A representative signs in with their own account (invited by owner/admin), sees ONLY their organization and permitted sites
// (enforced by database policies), requests service under an active agreement, reviews the contract-priced estimate and approves within authority and limits.
// Booking stays with staff and the single scheduling engine; invoices, claims and warranties are the existing modules.
const { fail, text, integer, uuid, token, hash, email, audit } = require("./lib");
const { quote, prepare, calendarLock } = require("./scheduling/core");
const { idempotent, createBooking, availabilityFor, technicianInScope, dispatchZone } = require("./jobs");

const rep = ["representative"];
const staff = ["owner", "admin", "dispatcher"];
const note = (db, ctx, repId, action, detail = {}) => db.query("INSERT INTO representative_activity(tenant_id,representative_id,user_id,action,detail) VALUES($1,$2,$3,$4,$5)", [ctx.tenant_id, repId, ctx.user_id, action, detail]);
async function myReps(db, ctx) {
  const rows = (await db.query("SELECT * FROM customer_representatives WHERE tenant_id=$1 AND user_id=$2 AND active", [ctx.tenant_id, ctx.user_id])).rows;
  if (!rows.length) fail(403, "REPRESENTATIVE_NOT_BOUND");
  return rows;
}
const actingRep = async (db, ctx, customerId) => {
  const rows = await myReps(db, ctx);
  const r = customerId ? rows.find((x) => x.customer_id === customerId) : rows[0];
  if (!r) fail(403, "REPRESENTATIVE_NOT_AUTHORIZED");
  return r;
};

function installRepresentative(route, origin) {
  // --- staff side: invite and scope a representative ---
  route("post", "/api/representatives/:id/invite", ["owner", "admin"], async (db, req, ctx) => {
    const r = (await db.query("SELECT id,user_id,active FROM customer_representatives WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!r || !r.active) fail(404, "NOT_FOUND");
    if (r.user_id) fail(409, "REPRESENTATIVE_ALREADY_BOUND");
    const secret = token();
    const inv = await db.query("INSERT INTO invitations(tenant_id,email,role,token_hash,representative_id) VALUES($1,$2,'representative',$3,$4) RETURNING id", [ctx.tenant_id, email(req.body.email), hash(secret), r.id]);
    await audit(db, ctx, "representative.invited", r.id, { invitation: inv.rows[0].id });
    return { id: inv.rows[0].id, invitation_url: `${origin}/#invite=${secret}` };
  });
  route("put", "/api/representatives/:id/sites", ["owner", "admin"], async (db, req, ctx) => {
    const r = (await db.query("SELECT customer_id FROM customer_representatives WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    if (!Array.isArray(req.body.site_ids) || req.body.site_ids.length > 500) fail(400, "INVALID_SITES");
    await db.query("DELETE FROM representative_sites WHERE tenant_id=$1 AND representative_id=$2", [ctx.tenant_id, req.params.id]);
    for (const id of new Set(req.body.site_ids)) {
      if (!(await db.query("SELECT 1 FROM sites WHERE tenant_id=$1 AND id=$2 AND customer_id=$3", [ctx.tenant_id, uuid(id), r.customer_id])).rowCount) fail(404, "SITE_NOT_FOUND");
      await db.query("INSERT INTO representative_sites(tenant_id,representative_id,site_id) VALUES($1,$2,$3)", [ctx.tenant_id, req.params.id, id]);
    }
    await audit(db, ctx, "representative.sites_set", req.params.id, { count: new Set(req.body.site_ids).size });
    return { count: new Set(req.body.site_ids).size, note: "No sites listed means every site of the customer." };
  });
  route("patch", "/api/representatives/:id/limits", ["owner", "admin"], async (db, req, ctx) => {
    const lim = (v) => (v === null || v === undefined ? null : integer(v, 0, 2147483647));
    const r = await db.query("UPDATE customer_representatives SET approval_limit_satang=$3,monthly_limit_satang=$4,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,approval_limit_satang,monthly_limit_satang", [ctx.tenant_id, uuid(req.params.id), lim(req.body.approval_limit_satang), lim(req.body.monthly_limit_satang)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(db, ctx, "representative.limits_set", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/corporate-requests", [...staff, "accountant"], async (db, req, ctx) =>
    (await db.query("SELECT r.id,r.status,r.estimated_price_satang,r.preferred_date::text,r.note,r.created_at,r.job_id,c.name AS customer_name,s.name AS site_name,v.name AS service_name,p.name AS representative FROM corporate_requests r JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id JOIN sites s ON s.tenant_id=r.tenant_id AND s.id=r.site_id JOIN services v ON v.tenant_id=r.tenant_id AND v.id=r.service_id JOIN customer_representatives p ON p.tenant_id=r.tenant_id AND p.id=r.representative_id WHERE r.tenant_id=$1 AND ($2::text IS NULL OR r.status=$2) ORDER BY r.created_at DESC LIMIT 200", [ctx.tenant_id, req.query.status ? String(req.query.status) : null])).rows);
  // Staff turn an APPROVED request into a real booking: first available slot from the preferred date, contract pricing, SLA clock, same engine and calendar lock as every other booking.
  route("post", "/api/corporate-requests/:id/book", staff, async (db, req, ctx) => {
    await calendarLock(db, ctx);
    return idempotent(db, req, ctx, async () => {
      const r = (await db.query("SELECT *,preferred_date::text AS pref FROM corporate_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!r) fail(404, "NOT_FOUND");
      if (r.status !== "APPROVED") fail(409, "REQUEST_NOT_APPROVED");
      const items = [{ service_id: r.service_id, quantity: r.quantity }];
      const today = (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].d;
      let day = r.pref && r.pref > today ? r.pref : today, slot = null, job = null;
      const dayN = (i) => new Date(Date.parse(day + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
      const bodyAt = (d, minute) => ({ date: d, minute, site_id: r.site_id, customer_id: r.customer_id, items, agreement_id: r.agreement_id, representative_id: r.representative_id, technician_id: req.body.technician_id });
      const book = async (d, minute) => createBooking(db, ctx, bodyAt(d, minute), await require("./agreements").bookingExtra(db, ctx, bodyAt(d, minute), { approvedUpToSatang: r.estimated_price_satang }));
      if (!req.body.technician_id) {
        // Unchanged: the first team-wide slot, one booking attempt.
        for (let i = 0; i < 21 && !slot; i++) {
          const av = await availabilityFor(db, ctx, { mode: "scheduled", date: dayN(i), items, site_id: r.site_id });
          if (av.slots.length) slot = { date: dayN(i), minute: av.slots[0].minute };
        }
        if (!slot) fail(409, "NO_AVAILABILITY");
        job = await book(slot.date, slot.minute);
      } else {
        // Chosen technician (RC-002 review F2/F3). Checked once, up front: active technician member of this tenant who offers the service and is inside the
        // caller's branch scope; otherwise refused immediately (no slot scan under the tenant calendar lock). Then only slots where THIS technician is a
        // candidate are tried, within a time budget; createBooking remains the single authority.
        const tech = uuid(req.body.technician_id);
        await technicianInScope(db, ctx, tech);
        const ok = (await db.query(
          "SELECT 1 FROM technicians t JOIN memberships m ON m.tenant_id=t.tenant_id AND m.user_id=t.id WHERE t.tenant_id=$1 AND t.id=$2 AND m.active AND m.role='technician' AND EXISTS(SELECT 1 FROM technician_services s WHERE s.tenant_id=t.tenant_id AND s.technician_id=t.id AND s.service_id=$3)",
          [ctx.tenant_id, tech, r.service_id])).rowCount;
        if (!ok) fail(409, "TECHNICIAN_NOT_ELIGIBLE");
        const q = await quote(db, ctx, items), zone = await dispatchZone(db, ctx, r.site_id), deadline = Date.now() + 2000;
        for (let i = 0; i < 21 && !slot && Date.now() < deadline; i++) {
          const plan = await prepare(db, ctx, dayN(i), q, { zone });
          for (const minute of plan.grid) {
            if (Date.now() >= deadline) break;
            if ((await plan.at(minute)).some((t) => t.id === tech)) { slot = { date: dayN(i), minute }; break; }
          }
        }
        if (!slot) fail(409, "NO_AVAILABILITY");
        job = await book(slot.date, slot.minute);
      }
      await db.query("UPDATE corporate_requests SET status='SCHEDULED',job_id=$3,version=version+1 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, r.id, job.id]);
      await audit(db, ctx, "corporate_request.scheduled", r.id, { job_id: job.id });
      return { job_id: job.id, date: slot.date, minute: slot.minute, price_satang: job.price_satang };
    });
  });

  // --- the representative portal ---
  route("get", "/api/rep/overview", rep, async (db, req, ctx) => {
    const reps = await myReps(db, ctx);
    const q = async (sql) => (await db.query(sql, [ctx.tenant_id])).rows;
    return {
      representatives: reps.map((r) => ({ id: r.id, customer_id: r.customer_id, name: r.name, authority: r.authority, approval_limit_satang: r.approval_limit_satang, monthly_limit_satang: r.monthly_limit_satang })),
      organizations: await q("SELECT id,name,tax_id,billing_address FROM customers WHERE tenant_id=$1"),
      sites: await q("SELECT id,customer_id,name,address FROM sites WHERE tenant_id=$1 ORDER BY name"),
      agreements: await q("SELECT id,number,title,status,starts_on::text,ends_on::text,billing_mode,sla_snapshot FROM service_agreements WHERE tenant_id=$1 ORDER BY starts_on DESC"),
      services: await q("SELECT s.id,s.name,COALESCE((SELECT unit_price_satang FROM agreement_prices p WHERE p.tenant_id=s.tenant_id AND p.service_id=s.id AND p.agreement_id IN (SELECT id FROM service_agreements a WHERE a.tenant_id=s.tenant_id AND a.status='ACTIVE') LIMIT 1),s.price_satang) AS price_satang FROM services s WHERE s.tenant_id=$1 AND s.active ORDER BY s.name"),
    };
  });
  route("get", "/api/rep/jobs", rep, async (db, req, ctx) =>
    (await db.query("SELECT j.id,j.state,j.start_at,j.price_satang,j.site_id,s.name AS site_name,j.agreement_id,j.sla_response_due_at,j.sla_completion_due_at,(SELECT json_agg(json_build_object('kind',b.kind,'status',b.status,'due_at',b.due_at)) FROM sla_breaches b WHERE b.tenant_id=j.tenant_id AND b.job_id=j.id) AS breaches FROM jobs j JOIN sites s ON s.tenant_id=j.tenant_id AND s.id=j.site_id WHERE j.tenant_id=$1 ORDER BY j.start_at DESC LIMIT 200", [ctx.tenant_id])).rows);
  route("get", "/api/rep/equipment", rep, async (db, req, ctx) =>
    (await db.query("SELECT a.id,a.name,a.asset_type,a.brand,a.model,a.serial,a.installed_on::text,s.name AS site_name,(SELECT count(*)::int FROM agreement_assets x WHERE x.tenant_id=a.tenant_id AND x.asset_id=a.id) AS in_contract FROM assets a JOIN sites s ON s.tenant_id=a.tenant_id AND s.id=a.site_id WHERE a.tenant_id=$1 ORDER BY s.name,a.name", [ctx.tenant_id])).rows);
  route("get", "/api/rep/sla", rep, async (db, req, ctx) => {
    const rows = (await db.query("SELECT count(*) FILTER (WHERE sla_response_due_at IS NOT NULL OR sla_completion_due_at IS NOT NULL)::int AS tracked,(SELECT count(DISTINCT b.job_id)::int FROM sla_breaches b WHERE b.tenant_id=$1) AS breached FROM jobs WHERE tenant_id=$1 AND state<>'CANCELLED'", [ctx.tenant_id])).rows[0];
    return { ...rows, compliance_bp: rows.tracked ? Math.round(((rows.tracked - rows.breached) * 10000) / rows.tracked) : null, breaches: (await db.query("SELECT b.kind,b.status,b.due_at,b.actual_at,b.job_id FROM sla_breaches b WHERE b.tenant_id=$1 ORDER BY b.detected_at DESC LIMIT 100", [ctx.tenant_id])).rows };
  });
  route("get", "/api/rep/statements", rep, async (db, req, ctx) =>
    (await db.query("SELECT s.id,s.number,s.period_start::text,s.period_end::text,s.total_satang::int AS total_satang,a.number AS agreement,(SELECT count(*)::int FROM billing_statement_lines l WHERE l.tenant_id=s.tenant_id AND l.statement_id=s.id) AS documents FROM billing_statements s JOIN service_agreements a ON a.tenant_id=s.tenant_id AND a.id=s.agreement_id WHERE s.tenant_id=$1 ORDER BY s.created_at DESC", [ctx.tenant_id])).rows);
  route("get", "/api/rep/warranties", rep, async (db, req, ctx) =>
    (await db.query("SELECT id,job_id,service_name,starts_on::text,expires_on::text,status FROM warranties WHERE tenant_id=$1 ORDER BY expires_on", [ctx.tenant_id])).rows);
  route("get", "/api/rep/activity", rep, async (db, req, ctx) =>
    (await db.query("SELECT at,action,detail FROM representative_activity WHERE tenant_id=$1 AND user_id=$2 ORDER BY seq DESC LIMIT 100", [ctx.tenant_id, ctx.user_id])).rows);
  route("get", "/api/rep/requests", rep, async (db, req, ctx) =>
    (await db.query("SELECT r.id,r.status,r.estimated_price_satang,r.quantity,r.preferred_date::text,r.note,r.created_at,r.job_id,r.representative_id,s.name AS site_name,v.name AS service_name,p.name AS requested_by FROM corporate_requests r JOIN sites s ON s.tenant_id=r.tenant_id AND s.id=r.site_id JOIN services v ON v.tenant_id=r.tenant_id AND v.id=r.service_id JOIN customer_representatives p ON p.tenant_id=r.tenant_id AND p.id=r.representative_id WHERE r.tenant_id=$1 ORDER BY r.created_at DESC LIMIT 200", [ctx.tenant_id])).rows);
  // The estimate is computed by the server from the agreement's contract prices (never from the client); the request is auto-approved only within the requester's own authority and limits.
  route("post", "/api/rep/requests", rep, async (db, req, ctx) => {
    const b = req.body;
    const site = (await db.query("SELECT id,customer_id FROM sites WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(b.site_id)])).rows[0];
    if (!site) fail(404, "SITE_NOT_FOUND");
    const me = await actingRep(db, ctx, site.customer_id);
    const agreement = (await db.query("SELECT id FROM service_agreements WHERE tenant_id=$1 AND customer_id=$2 AND status='ACTIVE' AND starts_on<=current_date AND ends_on>=current_date ORDER BY starts_on DESC LIMIT 1", [ctx.tenant_id, site.customer_id])).rows[0];
    if (!agreement) fail(409, "AGREEMENT_NOT_ACTIVE");
    const prices = new Map((await db.query("SELECT service_id,unit_price_satang FROM agreement_prices WHERE tenant_id=$1 AND agreement_id=$2", [ctx.tenant_id, agreement.id])).rows.map((r) => [r.service_id, r.unit_price_satang]));
    const quantity = integer(b.quantity ?? 1, 1, 20);
    const q = await quote({ query: (sql, args) => db.query(sql, args) }, { tenant_id: ctx.tenant_id, role: "representative" }, [{ service_id: uuid(b.service_id), quantity }], prices);
    const autoOk = me.authority === "APPROVE" ? me.approval_limit_satang === null || q.price_satang <= me.approval_limit_satang : me.approval_limit_satang !== null && q.price_satang <= me.approval_limit_satang;
    const r = await db.query("INSERT INTO corporate_requests(tenant_id,customer_id,agreement_id,site_id,representative_id,service_id,quantity,preferred_date,note,estimated_price_satang,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,status,estimated_price_satang",
      [ctx.tenant_id, site.customer_id, agreement.id, site.id, me.id, b.service_id, quantity, b.preferred_date || null, b.note ? text(b.note, 1000) : "", q.price_satang, autoOk ? "APPROVED" : "PENDING_APPROVAL"]);
    await note(db, ctx, me.id, "request.created", { request: r.rows[0].id, status: r.rows[0].status });
    return { ...r.rows[0], needs_approval: !autoOk, price_basis: "contract price" };
  });
  route("post", "/api/rep/requests/:id/decide", rep, async (db, req, ctx) => {
    const r = (await db.query("SELECT * FROM corporate_requests WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    if (r.status !== "PENDING_APPROVAL") fail(409, "REQUEST_STATE_INVALID");
    if (!["APPROVED", "DECLINED"].includes(req.body.decision)) fail(400, "INVALID_DECISION");
    const me = await actingRep(db, ctx, r.customer_id);
    await db.query("UPDATE corporate_requests SET status=$3,decided_by_rep=$4,decision_note=$5,version=version+1 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, r.id, req.body.decision, me.id, req.body.note ? text(req.body.note, 500) : null]);
    await note(db, ctx, me.id, "request." + req.body.decision.toLowerCase(), { request: r.id });
    return { id: r.id, status: req.body.decision };
  });
  route("post", "/api/rep/requests/:id/cancel", rep, async (db, req, ctx) => {
    const me = (await myReps(db, ctx)).map((x) => x.id);
    const r = await db.query("UPDATE corporate_requests SET status='CANCELLED',version=version+1 WHERE tenant_id=$1 AND id=$2 AND representative_id=ANY($3::uuid[]) AND status IN ('PENDING_APPROVAL','APPROVED') RETURNING id,representative_id", [ctx.tenant_id, uuid(req.params.id), me]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await note(db, ctx, r.rows[0].representative_id, "request.cancelled", { request: r.rows[0].id });
    return { cancelled: true };
  });
  route("post", "/api/rep/viewed", rep, async (db, req, ctx) => {
    const me = await actingRep(db, ctx);
    await note(db, ctx, me.id, "viewed." + String(req.body.what || "page").replace(/[^a-z_]/g, "").slice(0, 30), {});
    return { ok: true };
  });
}
module.exports = { installRepresentative };
