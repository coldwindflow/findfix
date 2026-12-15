"use strict";
// M04 Phase G: gated job exchange. A business asks the network to take over a job it cannot serve (capacity or emergency replacement).
// The ORIGINAL acquisition channel of the job is never rewritten: the receiving side records JOB_EXCHANGE as its own acquisition and keeps the
// original channel in the lineage. Transfer kinds are distinct (SUBCONTRACT keeps the original business responsible; REFERRAL and TRANSFER move the
// contract to the receiver and need customer consent), multi-hop is blocked by the database unless the owner raises max_transfer_hops, and internal
// assignment is not a transfer. No commission is created anywhere in this flow.
const { fail, text, integer, uuid, audit } = require("./lib");
const { asEvent, locked, requireActive, code, optText, snapshot, myProvider } = require("./network");
const { calendarLock, quote, candidates } = require("./scheduling/core");
const { civil } = require("./scheduling/policy");
const { withEvent } = require("./security-context");

const ops = ["owner", "admin", "dispatcher"];
const lockDispatch = (db,id) => db.query("SELECT pg_advisory_xact_lock(hashtext('partner_dispatch'),hashtext($1))",[id]);

function installExchange(route) {
  const dual = (method, url, roles, handler) => route(method, url, roles, handler, { network: true });
  route("get", "/api/exchange/status", ops, async (db) => ({ network_active: (await db.query("SELECT public.network_active() AS a")).rows[0].a, max_transfer_hops: Number((await db.query("SELECT value#>>'{}' AS v FROM platform_settings WHERE key='max_transfer_hops'")).rows[0].v) }));
  // --- origin side ---
  route("post", "/api/exchange/transfers", ops, async (db, req, ctx) => require("./jobs").idempotent(db, req, ctx, async () => {
    await requireActive(db);
    const b = req.body;
    const job = (await locked(db, "SELECT j.*,c.name AS customer_name,c.phone AS customer_phone,s.address,s.name AS site_name FROM jobs j JOIN customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id JOIN sites s ON s.tenant_id=j.tenant_id AND s.id=j.site_id WHERE j.tenant_id=$1 AND j.id=$2 FOR UPDATE OF j", [ctx.tenant_id, uuid(b.job_id)])).rows[0];
    if (!job) fail(404, "NOT_FOUND");
    if (job.snapshot.project || !["CONFIRMED", "SEARCHING", "ADMIN_FALLBACK"].includes(job.state)) fail(409, "JOB_NOT_TRANSFERABLE");
    const kind = b.kind;
    if (!["SUBCONTRACT", "REFERRAL", "TRANSFER"].includes(kind)) fail(400, "INVALID_KIND");
    const reason = b.reason || "CAPACITY";
    if (!["CAPACITY", "EMERGENCY_REPLACEMENT", "OTHER"].includes(reason)) fail(400, "INVALID_REASON");
    const lineage = (await db.query("SELECT original_channel,hop FROM job_lineage WHERE tenant_id=$1 AND job_id=$2", [ctx.tenant_id, job.id])).rows[0];
    const consent = b.consent || {};
    const state = consent.state || "PENDING";
    if (!["PENDING", "GRANTED"].includes(state)) fail(400, "INVALID_CONSENT");
    if (state === "GRANTED" && String(consent.note || "").length < 3) fail(400, "CONSENT_EVIDENCE_REQUIRED");
    const emergency = reason === "EMERGENCY_REPLACEMENT";
    const minutes = integer(b.expires_minutes ?? (emergency ? 60 : 1440), 5, emergency ? 240 : 10080);
    const windowMin = integer(b.window_minutes ?? 120, 1, 1440);
    if (+job.start_at + windowMin*60000 <= Date.now()) fail(409,"JOB_NOT_TRANSFERABLE");
    const projection = { services: (job.snapshot.lines || []).map((l) => ({ name: l.name, quantity: l.quantity })), duration_min: job.duration_min, emergency };
    const r = await asEvent(db, async () => (await db.query(
      `INSERT INTO job_transfers(origin_tenant_id,origin_job_id,kind,reason,category_id,region_code,window_start,window_end,projection,contact,original_channel,consent,consent_note,consent_by,consent_at,hop,expires_at,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$7::timestamptz+$8*interval '1 minute',$9,$10,$11,$12,$13,$14,CASE WHEN $12<>'PENDING' THEN now() END,$15,
         LEAST(now()+$16*interval '1 minute',$7::timestamptz+$8*interval '1 minute'),$17) RETURNING id,status,hop,expires_at,consent`,
      [ctx.tenant_id, job.id, kind, reason, uuid(b.category_id), code(b.region_code), job.start_at, windowMin, projection, { name: job.customer_name, phone: job.customer_phone, address: job.address }, lineage?.original_channel ?? job.source, state, consent.note ? text(consent.note, 500) : null, state === "PENDING" ? null : ctx.user_id, (lineage?.hop ?? 0) + 1, minutes, ctx.user_id])).rows[0]);
    await audit(db, ctx, "exchange.requested", r.id, { kind, reason, hop: r.hop });
    return r;
  }));
  route("post", "/api/exchange/transfers/:id/consent", ops, async (db, req, ctx) => {
    const state = req.body.state;
    if (!["GRANTED", "DENIED"].includes(state)) fail(400, "INVALID_CONSENT");
    const r = await asEvent(db, async () => db.query("UPDATE job_transfers SET consent=$3,consent_note=$4,consent_by=$5,consent_at=now(),status=CASE WHEN $3='DENIED' THEN 'CANCELLED' ELSE status END,version=version+1 WHERE id=$1 AND origin_tenant_id=$2 AND consent IN ('PENDING','NOT_REQUIRED') AND status='OPEN' RETURNING id,consent,status", [uuid(req.params.id), ctx.tenant_id, state, text(req.body.note, 500), ctx.user_id]));
    if (!r.rowCount) fail(409, "CONSENT_NOT_PENDING");
    await audit(db, ctx, "exchange.consent_" + state.toLowerCase(), r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/exchange/transfers", ops, async (db) =>
    (await db.query("SELECT id,origin_job_id,kind,reason,status,consent,hop,original_channel,window_start,window_end,expires_at,created_at,resolved_at FROM job_transfers ORDER BY created_at DESC LIMIT 100")).rows);
  route("get", "/api/exchange/transfers/:id", ops, async (db, req) => {
    const t = (await db.query("SELECT id,origin_job_id,kind,reason,status,consent,consent_note,hop,original_channel,window_start,window_end,expires_at,engagement_id,projection FROM job_transfers WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!t) fail(404, "NOT_FOUND");
    return t;
  });
  route("post", "/api/exchange/transfers/:id/cancel", ops, async (db, req, ctx) => {
    return asEvent(db, async () => {
      const t = (await locked(db, `SELECT t.id FROM job_transfers t JOIN jobs j ON j.tenant_id=t.origin_tenant_id AND j.id=t.origin_job_id
        WHERE t.id=$1 AND t.origin_tenant_id=$2 AND t.status='OPEN' AND j.transfer_status IS NULL FOR UPDATE OF t`, [uuid(req.params.id), ctx.tenant_id])).rows[0];
      if (!t) fail(409, "TRANSFER_STATE_INVALID");
      await db.query("UPDATE job_transfers SET status='CANCELLED',version=version+1 WHERE id=$1", [t.id]);
      await audit(db, ctx, "exchange.cancelled", t.id);
      return { id: t.id, status: "CANCELLED" };
    });
  });
  route("post", "/api/exchange/transfers/:id/award", ops, () => fail(403, "DISPATCH_PLATFORM_REQUIRED"));
  // --- provider side ---
  dual("get", "/api/network/transfers", ops, async (db, _req, ctx) => {
    await requireActive(db);
    return (await db.query(`SELECT t.transfer_id AS id,t.kind,t.reason,t.category_id,t.category_name,t.region_code,t.window_start,t.window_end,t.projection,t.expires_at,
      o.id AS offer_id,o.status AS offer_status,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) ORDER BY s.name),'[]'::jsonb)
        FROM marketplace_services m JOIN services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id
        WHERE m.tenant_id=$1 AND m.category_id=t.category_id AND s.active) AS services
      FROM public.network_open_transfers() t LEFT JOIN transfer_offers o ON o.transfer_id=t.transfer_id AND o.provider_id=t.provider_id AND o.dispatch_start IS NOT NULL
      ORDER BY t.expires_at`, [ctx.tenant_id])).rows;
  });
  dual("post", "/api/network/transfers/:id/offers", ops, async (db, req, ctx) => {
    await requireActive(db);
    const p = await myProvider(db);
    const id = uuid(req.params.id);
    const transfer = (await db.query("SELECT * FROM public.network_open_transfers() WHERE transfer_id=$1 AND provider_id=$2", [id, p.id])).rows[0];
    if (!transfer) fail(404, "NOT_FOUND");
    const start = new Date(req.body.start_at);
    if (!Number.isFinite(+start) || +start % 60000 || start <= new Date() || start < transfer.window_start || start > transfer.window_end)
      fail(409, "OUTSIDE_TRANSFER_WINDOW");
    const amount = integer(req.body.price_satang, 0, 2147483647), note = optText(req.body.note, 500);
    const service = p.kind === "BUSINESS" ? uuid(req.body.service_id) : null;
    const proposalMinutes = p.kind === "INDEPENDENT" ? integer(req.body.duration_min, 1, 1440) : null;
    // Serialize the recipient's immutable quote. Exact retries return the original quote.
    await lockDispatch(db,id);
    const prior = (await db.query("SELECT * FROM transfer_offers WHERE transfer_id=$1 AND provider_id=$2 AND dispatch_start IS NOT NULL", [id,p.id])).rows[0];
    if (prior) {
      if (+prior.dispatch_start !== +start || prior.dispatch_service !== service || prior.price_satang !== amount || prior.note !== note
        || (proposalMinutes !== null && prior.dispatch_minutes !== proposalMinutes)) fail(409, "IDEMPOTENCY_CONFLICT");
      return { id: prior.id, status: prior.status };
    }
    let person = ctx.user_id, minutes = proposalMinutes, buffer = 0;
    if (p.kind === "BUSINESS") {
      await calendarLock(db, ctx);
      const local = civil(+start, ctx.timezone);
      const terms = await quote(db, ctx, [{ service_id: service, quantity: 1 }]);
      await require("./subscription").jobQuota(db, ctx);
      const branches = await require("./branches").branchScope(db, ctx);
      const fit = (await candidates(db, ctx, local.day, local.minute, terms,{zone:transfer.region_code}))
        .find(t => +t.start_at === +start && !t.after_hours_satang && (!branches || branches.includes(t.branch_id)));
      if (!fit) fail(409, "DISPATCH_SLOT_UNAVAILABLE");
      person = fit.id;
      minutes = terms.duration_min;
      buffer = ctx.buffer_min;
    }
    const { rows: [offer] } = await asEvent(db, () => db.query(`INSERT INTO transfer_offers(transfer_id,provider_id,price_satang,note,
      dispatch_start,dispatch_person,dispatch_service,dispatch_minutes,dispatch_buffer) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,status`,
    [id, p.id, amount, note, start, person, service, minutes, buffer]));
    return offer;
  });
  dual("post", "/api/network/offers/:id/withdraw", ops, async (db, req) => {
    const r = await db.query("UPDATE transfer_offers SET status='WITHDRAWN' WHERE id=$1 AND status='OFFERED' RETURNING id", [uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { withdrawn: true };
  });
}

const dispatchPath = "/api/platform/network/dispatch";

function installDispatch(proute, auditPlatform) {
  const read = ["admin", "support"], write = ["admin"];
  proute("get", dispatchPath, read, async db => (await db.query(`SELECT t.id,t.kind,t.reason,t.status,t.consent,t.original_channel,
    t.region_code,t.window_start,t.window_end,t.expires_at,t.dispatch_provider_id,t.engagement_id,t.resolved_at,c.name AS category,shop.name AS origin_business,
    public.dispatch_recovery_pending(t.id) AS recovery_pending,
    (SELECT a.status FROM engagements e JOIN engagement_awards a ON a.id=e.current_award_id WHERE e.id=t.engagement_id) AS award_status,
    EXISTS(SELECT 1 FROM engagements e JOIN engagement_awards a ON a.id=e.current_award_id WHERE e.id=t.engagement_id
      AND (a.status='AWARDED' OR (a.status='ACCEPTED' AND a.tenant_job_id IS NULL AND e.status IN ('ACCEPTED','SCHEDULED')))) AS releasable
    FROM job_transfers t JOIN tenants shop ON shop.id=t.origin_tenant_id JOIN service_categories c ON c.id=t.category_id
    ORDER BY recovery_pending DESC,t.created_at DESC LIMIT 200`)).rows);
  proute("get", dispatchPath+"/:id", read, async (db, req) => {
    const id = uuid(req.params.id);
    const t = (await db.query("SELECT id,status,consent,dispatch_provider_id,projection,window_start,window_end FROM job_transfers WHERE id=$1", [id])).rows[0];
    if (!t) fail(404, "NOT_FOUND");
    const providers = (await db.query("SELECT provider_id,display_name,kind FROM public.network_eligible_providers($1)", [id])).rows;
    const offers = (await db.query(`SELECT o.id,o.provider_id,p.display_name,o.price_satang,o.status,o.dispatch_start,o.dispatch_minutes
      FROM transfer_offers o JOIN provider_profiles p ON p.id=o.provider_id WHERE o.transfer_id=$1 ORDER BY o.created_at DESC`, [id])).rows;
    return { ...t, providers, offers };
  });
  const open = async (db, id) => {
    const t = (await db.query("SELECT * FROM job_transfers WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!t) fail(404, "NOT_FOUND");
    if (t.status !== "OPEN" || t.expires_at <= new Date() || t.window_end <= new Date()) fail(409, "TRANSFER_STATE_INVALID");
    if (t.consent !== "GRANTED") fail(409, "CONSENT_REQUIRED");
    return t;
  };
  proute("post", dispatchPath+"/:id/invite", write, async (db, req, ctx) => asEvent(db, async () => {
    await requireActive(db);
    const id = uuid(req.params.id);
    await lockDispatch(db,id);
    const t = await open(db,id);
    const provider = uuid(req.body.provider_id);
    const { rowCount } = await db.query("SELECT 1 FROM public.network_eligible_providers($1) WHERE provider_id=$2", [t.id, provider]);
    if (!rowCount) fail(409, "PROVIDER_NOT_MATCHED");
    const existing = (await db.query("SELECT status FROM transfer_offers WHERE transfer_id=$1 AND provider_id=$2 AND dispatch_start IS NOT NULL", [t.id, provider])).rows[0];
    if (existing && existing.status !== "OFFERED") fail(409, "OFFER_STATE_FINAL");
    if (t.dispatch_provider_id !== provider) {
      await db.query("UPDATE transfer_offers SET status='WITHDRAWN' WHERE transfer_id=$1 AND status='OFFERED' AND dispatch_start IS NOT NULL", [t.id]);
      await db.query("UPDATE job_transfers SET dispatch_provider_id=$2,version=version+1 WHERE id=$1", [t.id, provider]);
      await auditPlatform(db, ctx, "network.dispatch_invited", t.origin_tenant_id, { transfer_id:t.id, provider_id:provider });
    }
    return { id:t.id, provider_id:provider, status:t.status };
  }));
  proute("post", dispatchPath+"/:id/award", write, async (db, req, ctx) => asEvent(db, async () => {
    await requireActive(db);
    const id = uuid(req.params.id), offerId = uuid(req.body.offer_id);
    const hours = integer(req.body.accept_hours ?? 2, 1, 72);
    const liability = req.body.liability_ref ? text(req.body.liability_ref,120) : null;
    await lockDispatch(db,id);
    // Lock the request before checking replay so a concurrent award observes the first committed answer.
    await db.query("SELECT id FROM job_transfers WHERE id=$1 FOR UPDATE", [id]);
    const { rows: [prior] } = await db.query(`SELECT e.id AS engagement_id,a.id AS award_id,a.provider_id,
      e.origin_evidence->>'accept_hours' AS hours,s.liability_ref
      FROM engagements e JOIN engagement_awards a ON a.id=e.current_award_id
      JOIN responsibility_snapshots s ON s.engagement_id=e.id AND s.version=1
      WHERE e.transfer_id=$1 AND e.origin_evidence->>'offer_id'=$2::text`, [id,offerId]);
    if (prior) {
      if (Number(prior.hours) !== hours || prior.liability_ref !== liability) fail(409, "IDEMPOTENCY_CONFLICT");
      return { engagement_id:prior.engagement_id,award_id:prior.award_id,provider_id:prior.provider_id };
    }
    const t = await open(db,id);
    const { rows: [offer] } = await db.query(`SELECT * FROM transfer_offers WHERE id=$1 AND transfer_id=$2
      AND provider_id=$3 AND status='OFFERED' AND dispatch_start>now() FOR UPDATE`, [offerId,id,t.dispatch_provider_id]);
    if (!offer) fail(409, "OFFER_STATE_FINAL");
    const due = new Date(Math.min(+offer.dispatch_start,+t.expires_at,Date.now()+hours*3600000));
    const evidence = { via:"platform_dispatch",transfer_id:t.id,kind:t.kind,hop:t.hop,original_channel:t.original_channel,offer_id:offer.id,accept_hours:hours };
    const { rows: [e] } = await db.query(`INSERT INTO engagements(transfer_id,original_channel,receiving_channel,origin_evidence,origin_tenant_id,category_id,region_code,price_satang,accept_due_at,start_due_at)
      VALUES($1,$2,'JOB_EXCHANGE',$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [t.id,t.original_channel,evidence,t.origin_tenant_id,t.category_id,t.region_code,offer.price_satang,due,offer.dispatch_start]);
    const { rows: [award] } = await db.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,$3) RETURNING id", [e.id,offer.provider_id,due]);
    await db.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id,award.id]);
    await db.query("UPDATE transfer_offers SET status='SELECTED' WHERE id=$1", [offer.id]);
    await db.query("UPDATE job_transfers SET status='AWARDED',engagement_id=$2,version=version+1 WHERE id=$1", [t.id,e.id]);
    const party = t.kind === "SUBCONTRACT" ? "ORIGIN_BUSINESS" : "PROVIDER";
    await snapshot(db,e.id,{contracting_party:party,awarded_provider_id:offer.provider_id,payee_kind:party,
      payee_provider_id:party==="PROVIDER"?offer.provider_id:null,warranty_party:party,liability_ref:liability,price_satang:offer.price_satang,
      terms:{kind:t.kind,transfer_id:t.id,offer_id:offer.id},reason:"transfer awarded by FindFix",created_by:ctx.user_id});
    await auditPlatform(db,ctx,"network.dispatch_awarded",t.origin_tenant_id,{transfer_id:t.id,engagement_id:e.id,provider_id:offer.provider_id});
    return { engagement_id:e.id,award_id:award.id,provider_id:offer.provider_id };
  }));
  proute("post", dispatchPath+"/:id/release", write, async (db,req,ctx) => asEvent(db, async () => {
    const id = uuid(req.params.id), reason = text(req.body.reason,300);
    const { rows: [award] } = await db.query(`SELECT a.id,a.engagement_id,a.status,a.tenant_job_id FROM job_transfers t
      JOIN engagements e ON e.id=t.engagement_id JOIN engagement_awards a ON a.id=e.current_award_id
      WHERE t.id=$1 AND (a.status='AWARDED' OR (a.status='ACCEPTED' AND a.tenant_job_id IS NULL AND e.status IN ('ACCEPTED','SCHEDULED')))
      FOR UPDATE OF a`, [id]);
    if (!award) fail(409,"TRANSFER_STATE_INVALID");
    const { rows: [t] } = await db.query("SELECT origin_tenant_id FROM job_transfers WHERE id=$1 AND engagement_id=$2 FOR UPDATE", [id,award.engagement_id]);
    if (!t) fail(409,"TRANSFER_STATE_INVALID");
    await db.query("UPDATE engagement_awards SET status='RELEASED',ended_at=now(),reason=$2 WHERE id=$1", [award.id,reason]);
    await db.query("UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1", [award.engagement_id]);
    const { rows: [{status}] } = await db.query("SELECT public.network_transfer_award_released($1) AS status", [award.engagement_id]);
    await auditPlatform(db,ctx,"network.dispatch_released",t.origin_tenant_id,{transfer_id:id,award_id:award.id,reason});
    return { id,status };
  }));
  proute("post", dispatchPath+"/:id/resolve", write, async (db,req,ctx) => {
    const id = uuid(req.params.id), reason = text(req.body.reason,300);
    const { rows: [{ outcome }] } = await withEvent(db,"dispatch_close",
      () => db.query("SELECT public.dispatch_close_origin($1,$2) AS outcome",[id,reason]));
    if (!outcome) fail(404,"NOT_FOUND");
    if (outcome.changed) await auditPlatform(db,ctx,"network.dispatch_closed_unserved",outcome.tenant_id,{transfer_id:id,reason});
    return { id,status:"CLOSED_UNSERVED" };
  });
}

async function releaseCancelledBooking(db, ctx, job, reason) {
  await asEvent(db, async () => {
    const {rows:[award]} = await db.query(`SELECT a.id,a.engagement_id FROM engagement_awards a JOIN engagements e ON e.current_award_id=a.id
      WHERE e.origin_evidence->>'via'='platform_dispatch' AND e.transfer_id IS NOT NULL AND e.status='SCHEDULED'
        AND a.status='ACCEPTED' AND a.tenant_id=$1 AND a.tenant_job_id=$2 AND a.provider_id=ANY(public.net_providers(false)) FOR UPDATE OF a`,[ctx.tenant_id,job.id]);
    if (!award) return;
    await db.query("UPDATE engagement_awards SET status='RELEASED',ended_at=now(),reason=$2 WHERE id=$1",[award.id,reason?.slice(0,500)||"receiver cancelled the booking"]);
    await db.query("UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1",[award.engagement_id]);
    await db.query("SELECT public.network_transfer_award_released($1)",[award.engagement_id]);
    await audit(db,ctx,"exchange.receiver_cancelled",job.id,{engagement_id:award.engagement_id});
  });
}
module.exports = { installExchange, installDispatch, releaseCancelledBooking };
