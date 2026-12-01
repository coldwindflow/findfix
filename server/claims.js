"use strict";
// M04 Phase H: ONE claims lifecycle (complaint / warranty / damage) mounted on three scopes: tenant jobs (customers and business staff), network engagements
// (consumer, provider, platform). Fault and remedy are human, recorded decisions that need an investigation and evidence or a response; amounts are
// recommendations (settlement NOT_AUTHORIZED) and nothing here deducts wages or moves money. Reviews need a completed service and are moderated.
const { fail, text, integer, uuid, audit } = require("./lib");
const { asEvent, locked } = require("./network");

const REMEDIES = ["NONE", "REPAIR", "REPLACE", "GOODWILL_RECORD", "REFUND_RECOMMENDED", "COMPENSATION_RECOMMENDED"];
const optText = (v, max) => (v === undefined || v === null || v === "" ? null : text(v, max));
const staff = ["owner", "admin", "dispatcher"];
const decider = ["owner", "admin"];

const log = (db, claimId, actorKind, actorId, event, detail = {}) => db.query("INSERT INTO claim_events(claim_id,actor_kind,actor_id,event,detail) VALUES($1,$2,$3,$4,$5)", [claimId, actorKind, actorId, event, detail]);
async function load(db, id, networkOnly = false) {
  const c = (await db.query("SELECT * FROM claims WHERE id=$1 AND (NOT $2::boolean OR engagement_id IS NOT NULL)", [uuid(id), networkOnly])).rows[0];
  if (!c) fail(404, "NOT_FOUND");
  return c;
}
async function detail(db, id, networkOnly = false) {
  const c = await load(db, id, networkOnly);
  const q = async (sql) => (await db.query(sql, [c.id])).rows;
  return {
    ...c,
    evidence: await q("SELECT id,submitted_by_kind,kind,description,reference,created_at FROM claim_evidence WHERE claim_id=$1 ORDER BY created_at"),
    responses: await q("SELECT id,responder_kind,body,proposed_remedy,created_at FROM claim_responses WHERE claim_id=$1 ORDER BY created_at"),
    investigation: (await q("SELECT opened_at,findings,completed_at FROM claim_investigations WHERE claim_id=$1"))[0] ?? null,
    resolutions: await q("SELECT id,version,decided_by_kind,decided_at,outcome,responsible_party,reasoning,remedy,recommended_amount_satang,settlement_state,supersedes FROM claim_resolutions WHERE claim_id=$1 ORDER BY version"),
    appeals: await q("SELECT id,resolution_id,appellant_kind,appealed_at,grounds,decision,decided_at,decision_note FROM claim_appeals WHERE claim_id=$1 ORDER BY appealed_at"),
    history: await q("SELECT at,actor_kind,event,detail FROM claim_events WHERE claim_id=$1 ORDER BY seq"),
  };
}
const setStatus = (db, c, status, extra = "") => db.query(`UPDATE claims SET status=$2,version=version+1${extra} WHERE id=$1`, [c.id, status]);

// Shared operations. `who` = { kind: label for evidence/response/appeal rows, actor: user id }.
const ops = {
  async evidence(db, c, who, b) {
    const r = await db.query("INSERT INTO claim_evidence(claim_id,submitted_by_kind,submitted_by,kind,description,reference) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [c.id, who.evidenceKind, who.actor, ["STATEMENT", "PHOTO_REFERENCE", "DOCUMENT_REFERENCE", "JOB_EVIDENCE"].includes(b.kind) ? b.kind : "STATEMENT", text(b.description, 2000), optText(b.reference, 300)]);
    await log(db, c.id, who.evidenceKind, who.actor, "evidence.added", { id: r.rows[0].id });
    return r.rows[0];
  },
  async respond(db, c, who, b) {
    if (c.status === "CLOSED" || c.status === "RESOLVED") fail(409, "CLAIM_STATE_FINAL");
    const remedy = b.proposed_remedy ?? null;
    if (remedy !== null && !REMEDIES.includes(remedy)) fail(400, "INVALID_REMEDY");
    const r = await db.query("INSERT INTO claim_responses(claim_id,responder_kind,responder,body,proposed_remedy) VALUES($1,$2,$3,$4,$5) RETURNING id", [c.id, who.responderKind, who.actor, text(b.body, 4000), remedy]);
    if (c.status === "OPEN") await setStatus(db, c, "RESPONDED");
    await log(db, c.id, who.responderKind, who.actor, "response.added", { id: r.rows[0].id });
    return r.rows[0];
  },
  async investigate(db, c, who, b) {
    if (["RESOLVED", "CLOSED"].includes(c.status)) fail(409, "CLAIM_STATE_FINAL");
    if (b.action === "open") {
      await db.query("INSERT INTO claim_investigations(claim_id,opened_by) VALUES($1,$2) ON CONFLICT(claim_id) DO NOTHING", [c.id, who.actor]);
      if (c.status !== "INVESTIGATING") await setStatus(db, c, "INVESTIGATING");
      await log(db, c.id, who.staffKind, who.actor, "investigation.opened");
    } else if (b.action === "complete") {
      const r = await db.query("UPDATE claim_investigations SET findings=$2,completed_by=$3,completed_at=now() WHERE claim_id=$1 AND completed_at IS NULL RETURNING claim_id", [c.id, text(b.findings, 4000), who.actor]);
      if (!r.rowCount) fail(409, "INVESTIGATION_NOT_OPEN");
      await log(db, c.id, who.staffKind, who.actor, "investigation.completed");
    } else fail(400, "INVALID_ACTION");
    return { status: (await load(db, c.id)).status };
  },
  async resolve(db, c, who, b) {
    if (!["INVESTIGATING", "RESPONDED", "OPEN", "APPEALED"].includes(c.status)) fail(409, "CLAIM_STATE_INVALID");
    if (!["UPHELD", "PARTIALLY_UPHELD", "DISMISSED", "WITHDRAWN"].includes(b.outcome)) fail(400, "INVALID_OUTCOME");
    if (!["PROVIDER", "ORIGIN_BUSINESS", "FINDFIX", "CUSTOMER", "NONE", "UNDETERMINED"].includes(b.responsible_party)) fail(400, "INVALID_RESPONSIBLE_PARTY");
    if (!REMEDIES.includes(b.remedy)) fail(400, "INVALID_REMEDY");
    const amount = b.recommended_amount_satang === undefined || b.recommended_amount_satang === null ? null : integer(b.recommended_amount_satang, 0, 2147483647);
    const prev = (await db.query("SELECT id,version FROM claim_resolutions WHERE claim_id=$1 ORDER BY version DESC LIMIT 1", [c.id])).rows[0];
    const r = await db.query("INSERT INTO claim_resolutions(claim_id,version,decided_by,decided_by_kind,outcome,responsible_party,reasoning,remedy,recommended_amount_satang,supersedes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,version", [c.id, (prev?.version ?? 0) + 1, who.actor, who.deciderKind, b.outcome, b.responsible_party, text(b.reasoning, 4000), b.remedy, amount, prev?.id ?? null]);
    await setStatus(db, c, "RESOLVED");
    await log(db, c.id, who.deciderKind, who.actor, "resolution.recorded", { version: r.rows[0].version, outcome: b.outcome, responsible_party: b.responsible_party });
    return { ...r.rows[0], settlement_state: "NOT_AUTHORIZED", note: "Recommendations only: no refund, compensation or wage deduction is executed." };
  },
  async appeal(db, c, who, b) {
    if (c.status !== "RESOLVED") fail(409, "CLAIM_STATE_INVALID");
    const res = (await db.query("SELECT id FROM claim_resolutions WHERE claim_id=$1 ORDER BY version DESC LIMIT 1", [c.id])).rows[0];
    const r = await db.query("INSERT INTO claim_appeals(claim_id,resolution_id,appellant_kind,appealed_by,grounds) VALUES($1,$2,$3,$4,$5) RETURNING id", [c.id, res.id, who.appellantKind, who.actor, text(b.grounds, 4000)]);
    await setStatus(db, c, "APPEALED");
    await log(db, c.id, who.appellantKind, who.actor, "appeal.filed", { id: r.rows[0].id });
    return r.rows[0];
  },
  // An appeal is decided by someone other than the original decider where possible; REVISED allows exactly one new resolution version that supersedes the appealed one.
  async decideAppeal(db, c, who, b) {
    if (c.status !== "APPEALED") fail(409, "CLAIM_STATE_INVALID");
    if (!["UPHELD_ORIGINAL", "REVISED", "REJECTED"].includes(b.decision)) fail(400, "INVALID_DECISION");
    const r = await db.query("UPDATE claim_appeals SET decision=$2,decided_by=$3,decided_at=now(),decision_note=$4 WHERE claim_id=$1 AND decision IS NULL RETURNING id", [c.id, b.decision, who.actor, text(b.note, 2000)]);
    if (!r.rowCount) fail(409, "APPEAL_NOT_OPEN");
    if (b.decision !== "REVISED") await setStatus(db, c, "RESOLVED");
    await log(db, c.id, who.staffKind, who.actor, "appeal.decided", { decision: b.decision });
    return { decision: b.decision, next: b.decision === "REVISED" ? "record a new resolution that supersedes the appealed one" : "resolution stands" };
  },
  async close(db, c, who) {
    if (c.status !== "RESOLVED") fail(409, "CLAIM_STATE_INVALID");
    await setStatus(db, c, "CLOSED", ",closed_at=now()");
    await log(db, c.id, who.staffKind, who.actor, "claim.closed");
    return { status: "CLOSED" };
  },
};
// quality evidence for the provider follows a recorded network resolution (never automatic fault, never an automatic penalty)
async function recordQuality(db, c, outcome, responsible) {
  if (!c.engagement_id) return;
  const award = (await db.query("SELECT provider_id FROM engagement_awards WHERE engagement_id=$1 AND status IN ('ACCEPTED','AWARDED','REPLACED') ORDER BY awarded_at DESC LIMIT 1", [c.engagement_id])).rows[0];
  if (!award) return;
  const upheld = ["UPHELD", "PARTIALLY_UPHELD"].includes(outcome) && responsible === "PROVIDER";
  await db.query("INSERT INTO provider_quality_events(provider_id,kind,ref_id) VALUES($1,$2,$3)", [award.provider_id, upheld ? "COMPLAINT_UPHELD" : "COMPLAINT_DISMISSED", c.id]);
}

function installClaims(route, app, db) {
  const dual = (method, url, roles, handler) => route(method, url, roles, handler, { network: true });
  // ---------- tenant scope ----------
  route("post", "/api/claims", ["customer", "representative", ...staff], async (client, req, ctx) => {
    const b = req.body;
    if (!["COMPLAINT", "WARRANTY", "DAMAGE"].includes(b.claim_type)) fail(400, "INVALID_CLAIM_TYPE");
    if (!["LOW", "NORMAL", "URGENT_SAFETY"].includes(b.severity || "NORMAL")) fail(400, "INVALID_SEVERITY");
    const job = (await client.query("SELECT customer_id FROM jobs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(b.job_id)])).rows[0];
    if (!job) fail(404, "NOT_FOUND");
    const r = await client.query("INSERT INTO claims(tenant_id,claim_type,severity,job_id,customer_id,warranty_id,subject,description,filed_by,escalated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $3='URGENT_SAFETY' THEN now() END) RETURNING id,status,severity,escalated_at", [ctx.tenant_id, b.claim_type, b.severity || "NORMAL", b.job_id, job.customer_id, b.warranty_id ? uuid(b.warranty_id) : null, text(b.subject, 200), text(b.description, 4000), ctx.user_id]);
    await log(client, r.rows[0].id, ["customer", "representative"].includes(ctx.role) ? "CUSTOMER" : "STAFF", ctx.user_id, "claim.filed", { type: b.claim_type, severity: b.severity || "NORMAL" });
    await audit(client, ctx, "claim.filed", r.rows[0].id, { urgent: b.severity === "URGENT_SAFETY" });
    return r.rows[0];
  });
  route("get", "/api/claims", ["customer", "representative", ...staff, "accountant"], async (client, req, ctx) =>
    (await client.query("SELECT id,claim_type,severity,subject,status,filed_at,job_id,escalated_at FROM claims WHERE tenant_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY (severity='URGENT_SAFETY') DESC,filed_at DESC LIMIT 200", [ctx.tenant_id, req.query.status ? String(req.query.status) : null])).rows);
  route("get", "/api/claims/:id", ["customer", "representative", ...staff, "accountant"], async (client, req) => detail(client, req.params.id));
  const tenantWho = (ctx) => ({ actor: ctx.user_id, evidenceKind: ["customer", "representative"].includes(ctx.role) ? "CUSTOMER" : "STAFF", responderKind: "BUSINESS", staffKind: "BUSINESS_STAFF", deciderKind: "BUSINESS_STAFF", appellantKind: "CUSTOMER" });
  route("post", "/api/claims/:id/evidence", ["customer", "representative", ...staff], async (client, req, ctx) => ops.evidence(client, await load(client, req.params.id), tenantWho(ctx), req.body));
  route("post", "/api/claims/:id/respond", staff, async (client, req, ctx) => ops.respond(client, await load(client, req.params.id), tenantWho(ctx), req.body));
  route("post", "/api/claims/:id/investigation", staff, async (client, req, ctx) => ops.investigate(client, await load(client, req.params.id), tenantWho(ctx), req.body));
  route("post", "/api/claims/:id/resolve", decider, async (client, req, ctx) => ops.resolve(client, await load(client, req.params.id), tenantWho(ctx), req.body));
  route("post", "/api/claims/:id/appeal", ["customer", "representative"], async (client, req, ctx) => ops.appeal(client, await load(client, req.params.id), tenantWho(ctx), req.body));
  route("post", "/api/claims/:id/appeal/decide", decider, async (client, req, ctx) => ops.decideAppeal(client, await load(client, req.params.id), tenantWho(ctx), req.body));
  route("post", "/api/claims/:id/close", decider, async (client, req, ctx) => ops.close(client, await load(client, req.params.id), tenantWho(ctx)));
  route("post", "/api/reviews", ["customer"], async (client, req, ctx) => {
    const r = await client.query("INSERT INTO reviews(tenant_id,job_id,author_user_id,rating,body,display_alias,text_public) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,status", [ctx.tenant_id, uuid(req.body.job_id), ctx.user_id, integer(req.body.rating, 1, 5), req.body.body ? text(req.body.body, 2000) : "", req.body.display_alias ? text(req.body.display_alias, 40) : null, req.body.publish_text === true]);
    return r.rows[0];
  });
  route("get", "/api/reviews", ["customer", ...staff], async (client, req, ctx) => (await client.query("SELECT id,job_id,rating,body,status,created_at,moderation_note FROM reviews WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 200", [ctx.tenant_id])).rows);
  route("post", "/api/reviews/:id/moderate", decider, async (client, req, ctx) => {
    if (!["PUBLISHED", "HIDDEN"].includes(req.body.status)) fail(400, "INVALID_STATUS");
    const r = await client.query("UPDATE reviews SET status=$2,moderated_by=$3,moderated_at=now(),moderation_note=$4 WHERE tenant_id=$1 AND id=$5 RETURNING id,status", [ctx.tenant_id, req.body.status, ctx.user_id, text(req.body.note, 500), uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(client, ctx, "review.moderated", r.rows[0].id, { status: req.body.status });
    return r.rows[0];
  });

  // ---------- network scope: consumer ----------
  const net = (method, url, handler) => app[method](url, (req, res, next) => require("./network").runner(db)(req, res, next, handler));
  net("post", "/api/consumer/claims", async (client, req, ctx) => {
    const b = req.body;
    if (!["COMPLAINT", "WARRANTY", "DAMAGE"].includes(b.claim_type)) fail(400, "INVALID_CLAIM_TYPE");
    if (!["LOW", "NORMAL", "URGENT_SAFETY"].includes(b.severity || "NORMAL")) fail(400, "INVALID_SEVERITY");
    return asEvent(client, async () => {
      const r = await client.query("INSERT INTO claims(engagement_id,claim_type,severity,consumer_user_id,subject,description,filed_by,escalated_at) VALUES($1,$2,$3,$4,$5,$6,$4,CASE WHEN $3='URGENT_SAFETY' THEN now() END) RETURNING id,status,severity,escalated_at", [uuid(b.engagement_id), b.claim_type, b.severity || "NORMAL", ctx.user_id, text(b.subject, 200), text(b.description, 4000)]);
      await log(client, r.rows[0].id, "CONSUMER", ctx.user_id, "claim.filed", { type: b.claim_type, severity: b.severity || "NORMAL" });
      return r.rows[0];
    });
  });
  net("get", "/api/consumer/claims", async (client) => (await client.query("SELECT id,claim_type,severity,subject,status,filed_at,engagement_id FROM claims WHERE engagement_id IS NOT NULL ORDER BY filed_at DESC LIMIT 100")).rows);
  net("get", "/api/consumer/claims/:id", async (client, req) => detail(client, req.params.id));
  const consumerWho = (ctx) => ({ actor: ctx.user_id, evidenceKind: "CONSUMER", appellantKind: "CONSUMER" });
  net("post", "/api/consumer/claims/:id/evidence", async (client, req, ctx) => asEvent(client, async () => ops.evidence(client, await load(client, req.params.id), consumerWho(ctx), req.body)));
  net("post", "/api/consumer/claims/:id/appeal", async (client, req, ctx) => asEvent(client, async () => ops.appeal(client, await load(client, req.params.id), consumerWho(ctx), req.body)));
  net("post", "/api/consumer/reviews", async (client, req, ctx) => asEvent(client, async () => (await client.query("INSERT INTO reviews(engagement_id,author_user_id,rating,body,display_alias,text_public) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status", [uuid(req.body.engagement_id), ctx.user_id, integer(req.body.rating, 1, 5), req.body.body ? text(req.body.body, 2000) : "", req.body.display_alias ? text(req.body.display_alias, 40) : null, req.body.publish_text === true])).rows[0]));
  // ---------- network scope: provider (business staff through the tenant session, independent through the network session) ----------
  const providerWho = (ctx) => ({ actor: ctx.user_id, evidenceKind: "PROVIDER", responderKind: "PROVIDER", appellantKind: "PROVIDER" });
  dual("get", "/api/network/claims", staff, async (client) => (await client.query("SELECT id,claim_type,severity,subject,status,filed_at,engagement_id FROM claims WHERE engagement_id IS NOT NULL ORDER BY (severity='URGENT_SAFETY') DESC,filed_at DESC LIMIT 100")).rows);
  dual("get", "/api/network/claims/:id", staff, async (client, req) => detail(client, req.params.id));
  dual("post", "/api/network/claims/:id/respond", staff, async (client, req, ctx) => asEvent(client, async () => ops.respond(client, await load(client, req.params.id), providerWho(ctx), req.body)));
  dual("post", "/api/network/claims/:id/evidence", staff, async (client, req, ctx) => asEvent(client, async () => ops.evidence(client, await load(client, req.params.id), providerWho(ctx), req.body)));
  dual("post", "/api/network/claims/:id/appeal", ["owner", "admin"], async (client, req, ctx) => asEvent(client, async () => ops.appeal(client, await load(client, req.params.id), providerWho(ctx), req.body)));
  dual("get", "/api/network/provider/accountability", ["owner", "admin"], async (client) => {
    const p = await require("./network").myProvider(client);
    const q = async (sql) => (await client.query(sql, [p.id])).rows;
    return {
      provider_id: p.id,
      note: "Facts from recorded decisions and reviews. Nothing here is an automatic penalty.",
      quality: await q("SELECT kind,count(*)::int AS n FROM provider_quality_events WHERE provider_id=$1 GROUP BY kind ORDER BY kind"),
      claims: await q("SELECT c.status,count(*)::int AS n FROM claims c JOIN engagement_awards a ON a.engagement_id=c.engagement_id WHERE a.provider_id=$1 GROUP BY c.status"),
      resolutions: await q("SELECT r.outcome,r.responsible_party,count(*)::int AS n FROM claim_resolutions r JOIN claims c ON c.id=r.claim_id JOIN engagement_awards a ON a.engagement_id=c.engagement_id WHERE a.provider_id=$1 AND r.version=(SELECT max(version) FROM claim_resolutions x WHERE x.claim_id=r.claim_id) GROUP BY r.outcome,r.responsible_party"),
      reviews: (await q("SELECT count(*)::int AS published,round(avg(rating)::numeric,2)::text AS average_rating FROM reviews r JOIN engagement_awards a ON a.engagement_id=r.engagement_id WHERE a.provider_id=$1 AND r.status='PUBLISHED'"))[0],
    };
  });
}
// ---------- platform scope (authorized resolution of network claims) ----------
function installPlatformClaims(proute, audit) {
  const read = ["admin", "support"], write = ["admin"];
  const who = (ctx) => ({ actor: ctx.user_id, evidenceKind: "PLATFORM", staffKind: "PLATFORM", deciderKind: "PLATFORM" });
  proute("get", "/api/platform/network/claims", read, async (client, req) => (await client.query("SELECT id,claim_type,severity,subject,status,filed_at,escalated_at,engagement_id FROM claims WHERE engagement_id IS NOT NULL AND ($1::text IS NULL OR status=$1) ORDER BY (severity='URGENT_SAFETY') DESC,filed_at DESC LIMIT 200", [req.query.status ? String(req.query.status) : null])).rows);
  proute("get", "/api/platform/network/claims/:id", read, async (client, req) => detail(client, req.params.id, true));
  proute("post", "/api/platform/network/claims/:id/evidence", write, async (client, req, ctx) => asEvent(client, async () => ops.evidence(client, await load(client, req.params.id, true), who(ctx), req.body)));
  proute("post", "/api/platform/network/claims/:id/investigation", write, async (client, req, ctx) => asEvent(client, async () => ops.investigate(client, await load(client, req.params.id, true), who(ctx), req.body)));
  proute("post", "/api/platform/network/claims/:id/resolve", write, async (client, req, ctx) => asEvent(client, async () => {
    const c = await load(client, req.params.id, true);
    const out = await ops.resolve(client, c, who(ctx), req.body);
    await recordQuality(client, c, req.body.outcome, req.body.responsible_party);
    await audit(client, ctx, "network.claim_resolved", null, { claim: c.id, outcome: req.body.outcome });
    return out;
  }));
  proute("post", "/api/platform/network/claims/:id/appeal/decide", write, async (client, req, ctx) => asEvent(client, async () => ops.decideAppeal(client, await load(client, req.params.id, true), who(ctx), req.body)));
  proute("post", "/api/platform/network/claims/:id/close", write, async (client, req, ctx) => asEvent(client, async () => ops.close(client, await load(client, req.params.id, true), who(ctx))));
  proute("get", "/api/platform/network/reviews", read, async (client) => (await client.query("SELECT id,engagement_id,rating,body,status,display_alias,text_public,created_at FROM reviews WHERE engagement_id IS NOT NULL ORDER BY (status='PENDING_MODERATION') DESC,created_at DESC LIMIT 200")).rows);
  proute("post", "/api/platform/network/reviews/:id/moderate", write, async (client, req, ctx) => {
    if (!["PUBLISHED", "HIDDEN"].includes(req.body.status)) fail(400, "INVALID_STATUS");
    const r = await client.query("UPDATE reviews SET status=$2,moderated_by=$3,moderated_at=now(),moderation_note=$4 WHERE id=$1 AND engagement_id IS NOT NULL RETURNING id,status,engagement_id", [uuid(req.params.id), req.body.status, ctx.user_id, text(req.body.note, 500)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    if (req.body.status === "PUBLISHED") await asEvent(client, async () => {
      const a = (await client.query("SELECT provider_id FROM engagement_awards WHERE engagement_id=$1 AND status='ACCEPTED' LIMIT 1", [r.rows[0].engagement_id])).rows[0];
      if (a) await client.query("INSERT INTO provider_quality_events(provider_id,kind,ref_id) VALUES($1,'REVIEW_PUBLISHED',$2)", [a.provider_id, r.rows[0].id]);
    });
    await audit(client, ctx, "network.review_moderated", null, { review: r.rows[0].id, status: req.body.status });
    return r.rows[0];
  });
}
module.exports = { installClaims, installPlatformClaims };
