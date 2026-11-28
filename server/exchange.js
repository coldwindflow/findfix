"use strict";
// M04 Phase G: gated job exchange. A business asks the network to take over a job it cannot serve (capacity or emergency replacement).
// The ORIGINAL acquisition channel of the job is never rewritten: the receiving side records JOB_EXCHANGE as its own acquisition and keeps the
// original channel in the lineage. Transfer kinds are distinct (SUBCONTRACT keeps the original business responsible; REFERRAL and TRANSFER move the
// contract to the receiver and need customer consent), multi-hop is blocked by the database unless the owner raises max_transfer_hops, and internal
// assignment is not a transfer. No commission is created anywhere in this flow.
const { fail, text, integer, uuid, audit } = require("./lib");
const { asEvent, locked, requireActive, code, optText, snapshot } = require("./network");

const ops = ["owner", "admin", "dispatcher"];

async function sweep(db) {
  await asEvent(db, async () => {
    await db.query("UPDATE job_transfers SET status='EXPIRED',version=version+1 WHERE status='OPEN' AND expires_at<now()");
    await db.query("UPDATE transfer_offers SET status='EXPIRED' WHERE status='OFFERED' AND transfer_id IN (SELECT id FROM job_transfers WHERE status='EXPIRED')");
    // An award nobody accepted in time is released and the transfer goes back to OPEN for the other offers (until it expires).
    const stale = (await db.query("SELECT a.id,a.engagement_id,e.transfer_id FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id WHERE a.status='AWARDED' AND a.accept_by<now() AND e.transfer_id IS NOT NULL")).rows;
    for (const s of stale) {
      await db.query("UPDATE engagement_awards SET status='EXPIRED',ended_at=now(),reason='award not accepted in time' WHERE id=$1", [s.id]);
      await db.query("UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1", [s.engagement_id]);
      await db.query("SELECT public.network_transfer_award_released($1)", [s.engagement_id]);
    }
    const staleMarket = (await db.query("SELECT a.id,a.engagement_id,e.request_id,a.provider_id FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id WHERE a.status='AWARDED' AND a.accept_by<now() AND e.request_id IS NOT NULL AND e.receiving_channel='MARKETPLACE'")).rows;
    for (const s of staleMarket) {
      await db.query("UPDATE engagement_awards SET status='EXPIRED',ended_at=now(),reason='award not accepted in time' WHERE id=$1", [s.id]);
      await db.query("UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1", [s.engagement_id]);
      await db.query("SELECT public.network_sync_request($1)", [s.request_id]);
    }
  });
}

function installExchange(route) {
  const dual = (method, url, roles, handler) => route(method, url, roles, handler, { network: true });
  route("get", "/api/exchange/status", ops, async (db) => ({ network_active: (await db.query("SELECT public.network_active() AS a")).rows[0].a, max_transfer_hops: Number((await db.query("SELECT value#>>'{}' AS v FROM platform_settings WHERE key='max_transfer_hops'")).rows[0].v) }));
  route("post", "/api/exchange/sweep", ops, async (db) => {
    await sweep(db);
    return { swept: true };
  });
  // --- origin side ---
  route("post", "/api/exchange/transfers", ops, async (db, req, ctx) => {
    await requireActive(db);
    const b = req.body;
    const job = (await locked(db, "SELECT j.*,c.name AS customer_name,c.phone AS customer_phone,s.address,s.name AS site_name FROM jobs j JOIN customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id JOIN sites s ON s.tenant_id=j.tenant_id AND s.id=j.site_id WHERE j.tenant_id=$1 AND j.id=$2 FOR UPDATE OF j", [ctx.tenant_id, uuid(b.job_id)])).rows[0];
    if (!job) fail(404, "NOT_FOUND");
    if (!["CONFIRMED", "SEARCHING", "ADMIN_FALLBACK"].includes(job.state)) fail(409, "JOB_NOT_TRANSFERABLE");
    const kind = b.kind;
    if (!["SUBCONTRACT", "REFERRAL", "TRANSFER"].includes(kind)) fail(400, "INVALID_KIND");
    const reason = b.reason || "CAPACITY";
    if (!["CAPACITY", "EMERGENCY_REPLACEMENT", "OTHER"].includes(reason)) fail(400, "INVALID_REASON");
    const lineage = (await db.query("SELECT original_channel,hop FROM job_lineage WHERE tenant_id=$1 AND job_id=$2", [ctx.tenant_id, job.id])).rows[0];
    const consent = b.consent || {};
    const state = consent.state || "PENDING";
    if (!["PENDING", "GRANTED", "NOT_REQUIRED"].includes(state)) fail(400, "INVALID_CONSENT");
    if (state === "NOT_REQUIRED" && (kind !== "SUBCONTRACT" || String(consent.note || "").length < 5)) fail(400, "CONSENT_BASIS_REQUIRED");
    if (state === "GRANTED" && String(consent.note || "").length < 3) fail(400, "CONSENT_EVIDENCE_REQUIRED");
    const emergency = reason === "EMERGENCY_REPLACEMENT";
    const minutes = integer(b.expires_minutes ?? (emergency ? 60 : 1440), 5, emergency ? 240 : 10080);
    const windowMin = integer(b.window_minutes ?? 120, 0, 1440);
    const projection = { services: (job.snapshot.lines || []).map((l) => ({ name: l.name, quantity: l.quantity })), duration_min: job.duration_min, emergency };
    const r = await asEvent(db, async () => (await db.query(
      `INSERT INTO job_transfers(origin_tenant_id,origin_job_id,kind,reason,category_id,region_code,window_start,window_end,projection,contact,original_channel,consent,consent_note,consent_by,consent_at,hop,expires_at,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$7::timestamptz+$8*interval '1 minute',$9,$10,$11,$12,$13,$14,CASE WHEN $12<>'PENDING' THEN now() END,$15,now()+$16*interval '1 minute',$17) RETURNING id,status,hop,expires_at,consent`,
      [ctx.tenant_id, job.id, kind, reason, uuid(b.category_id), code(b.region_code), job.start_at, windowMin, projection, { name: job.customer_name, phone: job.customer_phone, address: job.address }, lineage?.original_channel ?? job.source, state, consent.note ? text(consent.note, 500) : null, state === "PENDING" ? null : ctx.user_id, (lineage?.hop ?? 0) + 1, minutes, ctx.user_id])).rows[0]);
    await audit(db, ctx, "exchange.requested", r.id, { kind, reason, hop: r.hop });
    return r;
  });
  route("post", "/api/exchange/transfers/:id/consent", ops, async (db, req, ctx) => {
    const state = req.body.state;
    if (!["GRANTED", "DENIED"].includes(state)) fail(400, "INVALID_CONSENT");
    const r = await asEvent(db, async () => db.query("UPDATE job_transfers SET consent=$3,consent_note=$4,consent_by=$5,consent_at=now(),status=CASE WHEN $3='DENIED' THEN 'CANCELLED' ELSE status END,version=version+1 WHERE id=$1 AND origin_tenant_id=$2 AND consent='PENDING' AND status='OPEN' RETURNING id,consent,status", [uuid(req.params.id), ctx.tenant_id, state, text(req.body.note, 500), ctx.user_id]));
    if (!r.rowCount) fail(409, "CONSENT_NOT_PENDING");
    await audit(db, ctx, "exchange.consent_" + state.toLowerCase(), r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/exchange/transfers", ops, async (db) => {
    await sweep(db);
    return (await db.query("SELECT t.id,t.origin_job_id,t.kind,t.reason,t.status,t.consent,t.hop,t.original_channel,t.window_start,t.window_end,t.expires_at,t.created_at,(SELECT count(*)::int FROM transfer_offers o WHERE o.transfer_id=t.id AND o.status='OFFERED') AS offers FROM job_transfers t ORDER BY t.created_at DESC LIMIT 100")).rows;
  });
  route("get", "/api/exchange/transfers/:id", ops, async (db, req) => {
    const t = (await db.query("SELECT id,origin_job_id,kind,reason,status,consent,consent_note,hop,original_channel,window_start,window_end,expires_at,engagement_id,projection FROM job_transfers WHERE id=$1", [uuid(req.params.id)])).rows[0];
    if (!t) fail(404, "NOT_FOUND");
    const names = new Map((await db.query("SELECT provider_id,display_name,kind,verification,completed,upheld_complaints FROM public.network_eligible_providers($1)", [t.id])).rows.map((x) => [x.provider_id, x]));
    const offers = (await db.query("SELECT id,provider_id,price_satang,note,status,created_at FROM transfer_offers WHERE transfer_id=$1 ORDER BY price_satang NULLS LAST,created_at", [t.id])).rows.map((o) => ({ ...o, provider: names.get(o.provider_id) ?? null }));
    return { ...t, offers, eligible_providers: [...names.values()] };
  });
  route("post", "/api/exchange/transfers/:id/cancel", ops, async (db, req, ctx) => {
    return asEvent(db, async () => {
      const t = (await locked(db, "SELECT * FROM job_transfers WHERE id=$1 AND origin_tenant_id=$2 AND status IN ('OPEN','AWARDED') FOR UPDATE", [uuid(req.params.id), ctx.tenant_id])).rows[0];
      if (!t) fail(409, "TRANSFER_STATE_INVALID");
      if (t.engagement_id) {
        await db.query("UPDATE engagement_awards SET status='RELEASED',ended_at=now(),reason='cancelled by origin' WHERE engagement_id=$1 AND status='AWARDED'", [t.engagement_id]);
        await db.query("UPDATE engagements SET status='CANCELLED',version=version+1 WHERE id=$1", [t.engagement_id]);
      }
      await db.query("UPDATE transfer_offers SET status='WITHDRAWN' WHERE transfer_id=$1 AND status IN ('OFFERED','SELECTED')", [t.id]);
      await db.query("UPDATE job_transfers SET status='CANCELLED',version=version+1 WHERE id=$1", [t.id]);
      await audit(db, ctx, "exchange.cancelled", t.id);
      return { id: t.id, status: "CANCELLED" };
    });
  });
  // Transfer approval: the origin business picks one offer. The engagement carries the ORIGINAL channel; the receiver's acquisition is JOB_EXCHANGE.
  route("post", "/api/exchange/transfers/:id/award", ops, async (db, req, ctx) => {
    await requireActive(db);
    const t = (await locked(db, "SELECT * FROM job_transfers WHERE id=$1 AND origin_tenant_id=$2 FOR UPDATE", [uuid(req.params.id), ctx.tenant_id])).rows[0];
    if (!t || t.status !== "OPEN") fail(409, "TRANSFER_STATE_INVALID");
    if (new Date(t.expires_at) < new Date()) fail(409, "TRANSFER_EXPIRED");
    if (!["GRANTED", "NOT_REQUIRED"].includes(t.consent)) fail(409, "CONSENT_REQUIRED");
    const offer = (await locked(db, "SELECT * FROM transfer_offers WHERE id=$1 AND transfer_id=$2 AND status='OFFERED' FOR UPDATE", [uuid(req.body.offer_id), t.id])).rows[0];
    if (!offer) fail(404, "NOT_FOUND");
    if (offer.price_satang === null) fail(409, "OFFER_PRICE_REQUIRED");
    const hours = integer(req.body.accept_hours ?? 2, 1, 72);
    return asEvent(db, async () => {
      const e = (await db.query("INSERT INTO engagements(transfer_id,original_channel,receiving_channel,origin_evidence,origin_tenant_id,category_id,region_code,price_satang,accept_due_at) VALUES($1,$2,'JOB_EXCHANGE',$3,$4,$5,$6,$7,now()+($8::int||' hours')::interval) RETURNING *",
        [t.id, t.original_channel, { via: "origin_award", transfer_id: t.id, kind: t.kind, hop: t.hop, original_channel: t.original_channel }, t.origin_tenant_id, t.category_id, t.region_code, offer.price_satang, hours])).rows[0];
      const a = (await db.query("INSERT INTO engagement_awards(engagement_id,provider_id,accept_by) VALUES($1,$2,now()+($3::int||' hours')::interval) RETURNING id", [e.id, offer.provider_id, hours])).rows[0];
      await db.query("UPDATE engagements SET current_award_id=$2 WHERE id=$1", [e.id, a.id]);
      await db.query("UPDATE transfer_offers SET status=CASE WHEN id=$2 THEN 'SELECTED' ELSE 'NOT_SELECTED' END WHERE transfer_id=$1 AND status='OFFERED'", [t.id, offer.id]);
      await db.query("UPDATE job_transfers SET status='AWARDED',engagement_id=$2,version=version+1 WHERE id=$1", [t.id, e.id]);
      const sub = t.kind === "SUBCONTRACT";
      await snapshot(db, e.id, { contracting_party: sub ? "ORIGIN_BUSINESS" : "PROVIDER", awarded_provider_id: offer.provider_id, payee_kind: sub ? "ORIGIN_BUSINESS" : "PROVIDER", payee_provider_id: sub ? null : offer.provider_id, warranty_party: sub ? "ORIGIN_BUSINESS" : "PROVIDER", liability_ref: req.body.liability_ref ? text(req.body.liability_ref, 120) : null, price_satang: offer.price_satang, terms: { kind: t.kind, transfer_id: t.id, offer_id: offer.id }, reason: `${t.kind.toLowerCase()} awarded by the origin business`, created_by: ctx.user_id });
      await audit(db, ctx, "exchange.awarded", t.id, { kind: t.kind });
      return { engagement_id: e.id, award_id: a.id, provider_id: offer.provider_id };
    });
  });
  // --- provider side ---
  dual("get", "/api/network/transfers", ops, async (db) => {
    await requireActive(db);
    await sweep(db);
    return (await db.query("SELECT transfer_id AS id,kind,reason,category_id,category_name,region_code,window_start,window_end,projection,expires_at FROM public.network_open_transfers() ORDER BY expires_at")).rows;
  });
  dual("post", "/api/network/transfers/:id/offers", ops, async (db, req, ctx) => {
    await requireActive(db);
    const p = await require("./network").myProvider(db);
    const visible = (await db.query("SELECT 1 FROM public.network_open_transfers() WHERE transfer_id=$1 AND provider_id=$2", [uuid(req.params.id), p.id])).rowCount;
    if (!visible) fail(404, "NOT_FOUND");
    const r = await db.query("INSERT INTO transfer_offers(transfer_id,provider_id,price_satang,note) VALUES($1,$2,$3,$4) RETURNING id,status", [req.params.id, p.id, integer(req.body.price_satang, 0, 2147483647), optText(req.body.note, 500)]);
    return r.rows[0];
  });
  dual("post", "/api/network/offers/:id/withdraw", ops, async (db, req) => {
    const r = await db.query("UPDATE transfer_offers SET status='WITHDRAWN' WHERE id=$1 AND status='OFFERED' RETURNING id", [uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { withdrawn: true };
  });
}
module.exports = { installExchange, sweep };
