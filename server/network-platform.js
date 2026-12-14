"use strict";
// M04 Phases D and F (platform side): provider approval and verification, qualification review, suspension and appeal decisions, quality history,
// service categories, and the FindFix managed-service assignment, monitoring and replacement. Platform staff act through the platform session only;
// writes to shared network tables use the signed 'network' event. No real KYC is claimed: VERIFIED needs a method that the database only accepts
// when the verification process is approved (MANUAL_REVIEW) or synthetic fixtures are explicitly allowed (tests).
const { fail, text, integer, uuid } = require("./lib");
const { asEvent, locked, requireActive, code, snapshot } = require("./network");

function install(proute, audit, trust) {
  require("./exchange").installDispatch(proute, audit);
  require("./claims").installPlatformClaims(proute, audit);
  require("./cdp").installPlatformCdp(proute, audit);
  require("./automation").installPlatformWorker(proute);
  require("./integrations").installPlatformIntegrations(proute);
  require("./partner-analytics").installPlatformAnalytics(proute);
  require("./acquisition").installPlatformAcquisition(proute, audit, trust);
  require("./founding").installPlatformFounding(proute, audit);
  require("./public-profiles").installPlatformModeration(proute, audit);
  require("./monetization").installPlatformMonetization(proute, audit);
  require("./merchant-credit").installPlatformCredit(proute, audit);
  const read = ["admin", "support"], write = ["admin"];
  const log = (client, id, event, ctx, detail = {}) => client.query("INSERT INTO provider_events(provider_id,event,actor_kind,actor_id,detail) VALUES($1,$2,'platform',$3,$4)", [id, event, ctx.user_id, detail]);
  proute("get", "/api/platform/network/settings", read, async (client) => Object.fromEntries((await client.query("SELECT key,value FROM platform_settings WHERE key IN ('network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed')")).rows.map((r) => [r.key, r.value])));
  // FF-V2-PX-001-R5: with each category, aggregate demand only (open Marketplace requests) and how many providers offer it, so FindFix sees
  // which service types customers ask for where no provider is available yet and can source providers. Counts only, no customer data.
  proute("get", "/api/platform/network/categories", read, async (client) => (await client.query(`SELECT c.id,c.code,c.name,c.active,
    (SELECT count(*) FROM provider_capabilities pc WHERE pc.category_id=c.id)::int AS providers,
    (SELECT count(*) FROM service_requests r WHERE r.category_id=c.id AND r.status='OPEN')::int AS open_requests
    FROM service_categories c ORDER BY c.name`)).rows);
  proute("post", "/api/platform/network/categories", write, async (client, req, ctx) => {
    const r = await client.query("INSERT INTO service_categories(code,name) VALUES($1,$2) RETURNING id,code,name,active", [code(req.body.code), text(req.body.name, 120)]);
    await audit(client, ctx, "network.category_created", null, { code: r.rows[0].code });
    return r.rows[0];
  });
  proute("post", "/api/platform/network/categories/:id/deactivate", write, async (client, req) => {
    if (!(await client.query("UPDATE service_categories SET active=false WHERE id=$1 RETURNING id", [uuid(req.params.id)])).rowCount) fail(404, "NOT_FOUND");
    return { deactivated: true };
  });
  proute("get", "/api/platform/network/providers", read, async (client, req) =>
    (await client.query("SELECT id,kind,display_name,participation,verification,verification_method,created_at,(SELECT count(*)::int FROM provider_qualifications q WHERE q.provider_id=p.id AND q.status='PENDING') AS pending_qualifications FROM provider_profiles p WHERE ($1::text IS NULL OR participation=$1) ORDER BY created_at DESC LIMIT 200", [req.query.participation ? String(req.query.participation) : null])).rows);
  proute("get", "/api/platform/network/providers/:id", read, async (client, req) => {
    const p = (await client.query("SELECT * FROM provider_profiles WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!p) fail(404, "NOT_FOUND");
    const q = async (sql) => (await client.query(sql, [p.id])).rows;
    return {
      ...p, capabilities: await q("SELECT c.code,c.name FROM provider_capabilities pc JOIN service_categories c ON c.id=pc.category_id WHERE pc.provider_id=$1"), territories: (await q("SELECT region_code FROM provider_territories WHERE provider_id=$1")).map((r) => r.region_code),
      qualifications: await q("SELECT id,name,issuer,number,status,review_method,evidence_note FROM provider_qualifications WHERE provider_id=$1 ORDER BY created_at DESC"),
      suspensions: await q("SELECT id,reason,status,appeal_text,decision_note FROM provider_suspensions WHERE provider_id=$1 ORDER BY imposed_at DESC"),
      events: await q("SELECT at,event,actor_kind,detail FROM provider_events WHERE provider_id=$1 ORDER BY seq DESC LIMIT 100"),
      quality: await q("SELECT kind,count(*)::int AS n FROM provider_quality_events WHERE provider_id=$1 GROUP BY kind"),
    };
  });
  proute("post", "/api/platform/network/providers/:id/participation", write, async (client, req, ctx) => {
    const id = uuid(req.params.id), action = req.body.action, note = text(req.body.note, 500);
    const next = { approve: ["SUBMITTED", "ACTIVE"], reject: ["SUBMITTED", "DRAFT"] }[action];
    if (!next) fail(400, "INVALID_ACTION");
    const r = await client.query("UPDATE provider_profiles SET participation=$3,version=version+1 WHERE id=$1 AND participation=$2 RETURNING id,participation", [id, next[0], next[1]]);
    if (!r.rowCount) fail(409, "PROVIDER_STATE_INVALID");
    await log(client, id, "participation." + action, ctx, { note });
    await audit(client, ctx, "network.provider_" + action, null, { provider: id });
    return r.rows[0];
  });
  proute("post", "/api/platform/network/providers/:id/verification", write, async (client, req, ctx) => {
    const id = uuid(req.params.id), decision = req.body.decision, note = text(req.body.note, 500);
    if (!["VERIFIED", "REJECTED"].includes(decision)) fail(400, "INVALID_DECISION");
    if (decision === "VERIFIED" && !["MANUAL_REVIEW", "SYNTHETIC_FIXTURE"].includes(req.body.method)) fail(400, "VERIFICATION_METHOD_REQUIRED");
    const r = await client.query("UPDATE provider_profiles SET verification=$2,verification_method=CASE WHEN $2='VERIFIED' THEN $3 ELSE NULL END,verified_by=CASE WHEN $2='VERIFIED' THEN $4::uuid END,verified_at=CASE WHEN $2='VERIFIED' THEN now() END,version=version+1 WHERE id=$1 AND verification IN ('PENDING_REVIEW','UNVERIFIED','VERIFIED') RETURNING id,verification,verification_method", [id, decision, req.body.method ?? null, ctx.user_id]);
    if (!r.rowCount) fail(409, "PROVIDER_STATE_INVALID");
    await log(client, id, "verification." + decision.toLowerCase(), ctx, { method: req.body.method ?? null, note });
    return r.rows[0];
  });
  proute("get", "/api/platform/network/qualifications", read, async (client) => (await client.query("SELECT q.id,q.provider_id,p.display_name,q.name,q.issuer,q.number,q.expires_on::text,q.evidence_note,q.status FROM provider_qualifications q JOIN provider_profiles p ON p.id=q.provider_id WHERE q.status='PENDING' ORDER BY q.created_at")).rows);
  proute("post", "/api/platform/network/qualifications/:id/review", write, async (client, req, ctx) => {
    const decision = req.body.decision;
    if (!["VERIFIED", "REJECTED", "REVOKED"].includes(decision)) fail(400, "INVALID_DECISION");
    if (decision === "VERIFIED" && !["MANUAL_REVIEW", "SYNTHETIC_FIXTURE"].includes(req.body.method)) fail(400, "VERIFICATION_METHOD_REQUIRED");
    const r = await client.query("UPDATE provider_qualifications SET status=$2,review_method=$3,reviewed_by=$4,reviewed_at=now(),review_note=$5 WHERE id=$1 RETURNING id,status,provider_id", [uuid(req.params.id), decision, decision === "VERIFIED" ? req.body.method : null, ctx.user_id, text(req.body.note, 500)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await log(client, r.rows[0].provider_id, "qualification." + decision.toLowerCase(), ctx, { id: r.rows[0].id });
    return r.rows[0];
  });
  proute("post", "/api/platform/network/providers/:id/suspend", write, async (client, req, ctx) => {
    const id = uuid(req.params.id), reason = text(req.body.reason, 1000);
    const s = await client.query("INSERT INTO provider_suspensions(provider_id,reason,imposed_by) VALUES($1,$2,$3) RETURNING id", [id, reason, ctx.user_id]);
    await client.query("UPDATE provider_profiles SET participation='SUSPENDED',version=version+1 WHERE id=$1 AND participation IN ('ACTIVE','SUBMITTED','DRAFT')", [id]);
    await log(client, id, "provider.suspended", ctx, { suspension: s.rows[0].id });
    await audit(client, ctx, "network.provider_suspended", null, { provider: id });
    return { suspension_id: s.rows[0].id };
  });
  proute("post", "/api/platform/network/suspensions/:id/decide", write, async (client, req, ctx) => {
    const decision = req.body.decision;
    if (!["UPHELD", "LIFTED"].includes(decision)) fail(400, "INVALID_DECISION");
    const s = (await locked(client, "SELECT * FROM provider_suspensions WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!s) fail(404, "NOT_FOUND");
    if (!["ACTIVE", "APPEALED"].includes(s.status)) fail(409, "SUSPENSION_STATE_FINAL");
    await client.query("UPDATE provider_suspensions SET status=$2,decided_by=$3,decided_at=now(),decision_note=$4 WHERE id=$1", [s.id, decision, ctx.user_id, text(req.body.note, 1000)]);
    if (decision === "LIFTED") await client.query("UPDATE provider_profiles SET participation='ACTIVE',version=version+1 WHERE id=$1 AND participation='SUSPENDED'", [s.provider_id]);
    await log(client, s.provider_id, "suspension." + decision.toLowerCase(), ctx, { suspension: s.id });
    return { id: s.id, status: decision };
  });
  // --- managed service (FINDFIX_MANAGED): FindFix is the contracting party, a provider is accountable under subcontract ---
  proute("get", "/api/platform/network/managed/requests", read, async (client) => (await client.query("SELECT r.id,r.title,r.region_code,r.status,r.preferred_date::text,r.created_at,(SELECT name FROM service_categories c WHERE c.id=r.category_id) AS category FROM service_requests r WHERE r.channel='FINDFIX_MANAGED' ORDER BY r.created_at DESC LIMIT 200")).rows);
  const matched = async (client, providerId, request) => {
    const ok = (await client.query(`SELECT public.provider_eligible($1) AS eligible,
      EXISTS(SELECT 1 FROM provider_capabilities WHERE provider_id=$1 AND category_id=$2) AS capable,EXISTS(SELECT 1 FROM provider_territories WHERE provider_id=$1 AND region_code=$3) AS territory,
      EXISTS(SELECT 1 FROM provider_work_modes WHERE provider_id=$1 AND assigned_enabled) AS assignable`, [providerId, request.category_id, request.region_code])).rows[0];
    if (!ok.eligible) fail(409, "PROVIDER_NOT_ELIGIBLE");
    if (!ok.capable || !ok.territory) fail(409, "PROVIDER_NOT_MATCHED");
    if (!ok.assignable) fail(409, "PROVIDER_ASSIGNED_MODE_OFF");
  };
  proute("post", "/api/platform/network/managed/:id/assign", write, async (client, req, ctx) => {
    await requireActive(client);
    const r = (await locked(client, "SELECT * FROM service_requests WHERE id=$1 AND channel='FINDFIX_MANAGED' AND status='OPEN' FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!r) fail(409, "REQUEST_STATE_INVALID");
    const provider = uuid(req.body.provider_id);
    await matched(client, provider, r);
    const price = integer(req.body.price_satang, 0, 2147483647), hours = integer(req.body.accept_hours ?? 4, 1, 72);
    const due = (k) => (req.body[k] ? new Date(req.body[k]) : null);
    return asEvent(client, async () => {
      const e = (await client.query("INSERT INTO engagements(request_id,original_channel,receiving_channel,origin_evidence,consumer_user_id,category_id,region_code,price_satang,accept_due_at,start_due_at,completion_due_at) VALUES($1,'FINDFIX_MANAGED','FINDFIX_MANAGED',$2,$3,$4,$5,$6,now()+($7::int||' hours')::interval,$8,$9) RETURNING *",
        [r.id, { via: "platform_assignment", request_id: r.id, assigned_by: ctx.user_id }, r.consumer_user_id, r.category_id, r.region_code, price, hours, due("start_due_at"), due("completion_due_at")])).rows[0];
      const a = (await client.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+($3::int||' hours')::interval) RETURNING id", [e.id, provider, hours])).rows[0];
      await client.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id, a.id]);
      await client.query("UPDATE service_requests SET status='AWARDED',version=version+1 WHERE id=$1", [r.id]);
      // FindFix contracts with the customer in its own name; the provider is accountable under subcontract. These are intended allocations, not statutory liability determinations.
      await snapshot(client, e.id, { contracting_party: "FINDFIX", awarded_provider_id: provider, payee_kind: "FINDFIX", payee_provider_id: null, warranty_party: "FINDFIX", liability_ref: req.body.liability_ref ? text(req.body.liability_ref, 120) : null, price_satang: price, terms: { subcontract_provider_id: provider, provider_accountable: true }, reason: "managed assignment by platform", created_by: ctx.user_id });
      await audit(client, ctx, "network.managed_assigned", null, { engagement: e.id });
      return { engagement_id: e.id, award_id: a.id };
    });
  });
  proute("post", "/api/platform/network/engagements/:id/replace", write, async (client, req, ctx) => {
    await requireActive(client);
    const e = (await locked(client, "SELECT * FROM engagements WHERE id=$1 AND receiving_channel='FINDFIX_MANAGED' FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!e) fail(404, "NOT_FOUND");
    if (["COMPLETED", "CANCELLED"].includes(e.status)) fail(409, "ENGAGEMENT_STATE_FINAL");
    const old = (await locked(client, "SELECT * FROM engagement_awards WHERE id=$1 FOR UPDATE", [e.current_award_id])).rows[0];
    const provider = uuid(req.body.provider_id);
    if (provider === old.provider_id) fail(409, "SAME_PROVIDER");
    const request = (await client.query("SELECT * FROM service_requests WHERE id=$1", [e.request_id])).rows[0];
    await matched(client, provider, request);
    const reason = text(req.body.reason, 300), hours = integer(req.body.accept_hours ?? 2, 1, 72);
    return asEvent(client, async () => {
      await client.query("UPDATE engagement_awards SET status='REPLACED',ended_at=now(),reason=$2 WHERE id=$1", [old.id, reason]);
      const a = (await client.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+($3::int||' hours')::interval) RETURNING id", [e.id, provider, hours])).rows[0];
      await client.query("UPDATE engagements SET current_award_id=$2,status='AWARDED',version=version+1 WHERE id=$1", [e.id, a.id]);
      await client.query("INSERT INTO provider_quality_events(provider_id,kind,ref_id,detail) VALUES($1,'REPLACED',$2,$3)", [old.provider_id, e.id, { reason }]);
      await snapshot(client, e.id, { awarded_provider_id: provider, payee_provider_id: null, terms: { subcontract_provider_id: provider, provider_accountable: true, replaced_provider_id: old.provider_id }, reason: "replacement: " + reason, created_by: ctx.user_id, inherit: true });
      await audit(client, ctx, "network.managed_replaced", null, { engagement: e.id });
      return { engagement_id: e.id, award_id: a.id, replaced_award_id: old.id };
    });
  });
  proute("get", "/api/platform/network/managed/monitor", read, async (client) => {
    const rows = (await client.query(`SELECT e.id,e.status,e.accept_due_at,e.start_due_at,e.completion_due_at,e.completed_at,e.created_at,a.status AS award_status,a.responded_at,
       (SELECT display_name FROM provider_profiles p WHERE p.id=a.provider_id) AS provider
       FROM engagements e JOIN engagement_awards a ON a.id=e.current_award_id WHERE e.receiving_channel='FINDFIX_MANAGED' ORDER BY e.created_at DESC LIMIT 200`)).rows;
    const now = Date.now();
    return rows.map((r) => ({ ...r, accept_overdue: r.award_status === "AWARDED" && r.accept_due_at && new Date(r.accept_due_at) < now, start_overdue: !["IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(r.status) && !!r.start_due_at && new Date(r.start_due_at) < now, completion_overdue: !["COMPLETED", "CANCELLED"].includes(r.status) && !!r.completion_due_at && new Date(r.completion_due_at) < now }));
  });
  proute("get", "/api/platform/network/engagements", read, async (client) => (await client.query("SELECT id,original_channel,receiving_channel,status,price_satang,created_at,completed_at FROM engagements ORDER BY created_at DESC LIMIT 200")).rows);
  proute("get", "/api/platform/network/engagements/:id", read, async (client, req) => {
    const e = (await client.query("SELECT * FROM engagements WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!e) fail(404, "NOT_FOUND");
    return { ...e, awards: (await client.query("SELECT id,provider_id,status,awarded_at,responded_at,ended_at,reason FROM engagement_awards WHERE engagement_id=$1 ORDER BY awarded_at", [e.id])).rows, responsibility: (await client.query("SELECT version,contracting_party,awarded_provider_id,payee_kind,warranty_party,liability_ref,price_satang,reason,performers,created_at FROM responsibility_snapshots WHERE engagement_id=$1 ORDER BY version", [e.id])).rows };
  });
}
module.exports = { install };
