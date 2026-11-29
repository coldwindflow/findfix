"use strict";
// Public booking ticket and tracking links (M02 Phase C).
const crypto = require("node:crypto");
const { fail, uuid, hash, audit } = require("./lib");
const { rateLimit } = require("./auth");
const notify = require("./notify");

const LINK_DAYS_AFTER_START = 30;
const keyBytes = () => {
  const key = process.env.TRACKING_LINK_KEY;
  return /^[a-f0-9]{64}$/.test(key || "") ? Buffer.from(key, "hex") : null;
};
const enabled = () => !!keyBytes();
const tokenFor = (tenantId, jobId, linkId) =>
  crypto.createHmac("sha256", keyBytes()).update(`track:v1:${tenantId}:${jobId}:${linkId}`).digest("base64url");
const urlFor = (origin, token) => `${origin}/track.html#t=${token}`;
const expiryFor = (job) => new Date(new Date(job.start_at).getTime() + LINK_DAYS_AFTER_START * 86400e3);

// Returns the active link URL for a job, creating the first link automatically. A job whose links were all revoked or expired
// gets no new link unless staff explicitly issue one, so a revoked link is never silently resurrected by the next notification.
async function ensureLink(db, ctx, job, origin, { force = false, reference = false } = {}) {
  if (!enabled()) return null;
  const rows = (await db.query("SELECT id,revoked_at,expires_at FROM tracking_links WHERE tenant_id=$1 AND job_id=$2 ORDER BY created_at DESC", [ctx.tenant_id, job.id])).rows;
  let active = rows.find((r) => !r.revoked_at && new Date(r.expires_at) > new Date());
  if (active) {
    const wanted = expiryFor(job);
    if (new Date(active.expires_at) < wanted) await db.query("UPDATE tracking_links SET expires_at=$3 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, active.id, wanted]);
  } else if (!rows.length || force) {
    const id = crypto.randomUUID();
    await db.query("INSERT INTO tracking_links(tenant_id,id,job_id,token_hash,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6)", [ctx.tenant_id, id, job.id, hash(tokenFor(ctx.tenant_id, job.id, id)), ctx.user_id, expiryFor(job)]);
    active = { id };
  }
  if (!active) return null;
  return reference ? origin + "/#ticket-" + active.id : urlFor(origin, tokenFor(ctx.tenant_id, job.id, active.id));
}
async function ownJobOrStaff(db, ctx, jobId) {
  const job = (await db.query("SELECT j.id,j.start_at,j.state,j.customer_id,c.user_id AS customer_user FROM jobs j JOIN customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id WHERE j.tenant_id=$1 AND j.id=$2", [ctx.tenant_id, uuid(jobId)])).rows[0];
  if (!job || (ctx.role === "customer" && job.customer_user !== ctx.user_id)) fail(404, "NOT_FOUND");
  return job;
}
// Resolve references only in an authenticated inbox and only for the originating job.
async function renderInbox(db, ctx, rows, origin) {
  const marker = origin + "/#ticket-";
  const jobs = rows.filter(r => r.entity_id && r.recipient_kind === "customer" && (r.body.includes(marker) || r.subject.includes(marker))).map(r => r.entity_id);
  const links = enabled() && jobs.length ? (await db.query(
    "SELECT id,job_id FROM tracking_links WHERE tenant_id=$1 AND job_id=ANY($2::uuid[]) AND revoked_at IS NULL AND expires_at>now()",
    [ctx.tenant_id, jobs],
  )).rows : [];
  const byId = new Map(links.map(link => [link.id, link.job_id]));
  return rows.map(({ entity_id, recipient_kind, ...row }) => {
    const renderText = value => value.replace(/https?:\/\/[^\s/]+\/#ticket-([0-9a-f-]{36})/g, (ref, id) =>
      recipient_kind === "customer" && byId.get(id) === entity_id && ref.startsWith(marker) ? urlFor(origin, tokenFor(ctx.tenant_id, entity_id, id)) : origin + "/");
    return { ...row, subject: renderText(row.subject), body: renderText(row.body) };
  });
}
function installTracking(app, db, route, config) {
  notify.hooks.trackingUrl = async (client, ctx, job) => (await ensureLink(client, ctx, job, config.origin, { reference: true })) || "";
  notify.hooks.renderInbox = (client, ctx, rows) => renderInbox(client, ctx, rows, config.origin);
  // Authenticated ticket: the customer (own jobs) or staff. Includes the shareable link when the feature is configured.
  route("get", "/api/jobs/:id/ticket", ["owner", "admin", "dispatcher", "customer"], async (client, req, ctx) => {
    const job = await ownJobOrStaff(client, ctx, req.params.id);
    const url = await ensureLink(client, ctx, job, config.origin);
    return { reference: job.id.replaceAll("-", "").slice(0, 8).toUpperCase(), tracking_url: url, tracking_enabled: enabled() };
  });
  route("post", "/api/jobs/:id/tracking-link", ["owner", "admin", "dispatcher"], async (client, req, ctx) => {
    if (!enabled()) fail(409, "TRACKING_NOT_CONFIGURED");
    const job = await ownJobOrStaff(client, ctx, req.params.id);
    const action = req.body.action;
    if (!["issue", "revoke"].includes(action)) fail(400, "INVALID_ACTION");
    await client.query("UPDATE tracking_links SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND job_id=$2 AND revoked_at IS NULL", [ctx.tenant_id, job.id, ctx.user_id]);
    const url = action === "issue" ? await ensureLink(client, ctx, job, config.origin, { force: true }) : null;
    await audit(client, ctx, action === "issue" ? "tracking.link_issued" : "tracking.link_revoked", job.id);
    return { tracking_url: url };
  });
  // Public read: capability token in the request body (never in the URL), uniform failure, per-client throttling, fixed projection.
  app.post("/api/public/tracking", async (req, res, next) => {
    try {
      if (!enabled()) return res.status(404).json({ error: "NOT_FOUND" });
      await rateLimit(db.pool, `track:${req.ip}`, 120, 60, "TOO_MANY_REQUESTS");
      const token = typeof req.body?.token === "string" ? req.body.token : "";
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        await rateLimit(db.pool, `track-miss:${req.ip}`, 20, 900, "TOO_MANY_REQUESTS");
        return res.status(404).json({ error: "NOT_FOUND" });
      }
      const view = (await db.pool.query("SELECT public.tracking_view($1) AS v", [hash(token)])).rows[0].v;
      if (!view) {
        await rateLimit(db.pool, `track-miss:${req.ip}`, 20, 900, "TOO_MANY_REQUESTS");
        return res.status(404).json({ error: "NOT_FOUND" });
      }
      res.json(view);
    } catch (e) {
      next(e);
    }
  });
}
module.exports = { installTracking, ensureLink, tokenFor, enabled, LINK_DAYS_AFTER_START };
