"use strict";
// M05 Phase E: integration readiness. Tenant-scoped webhook endpoints that reference secrets BY NAME, signed webhook verification with replay protection and delivery callbacks,
// provider error mapping, an accurate connection status, and the OTP / identity-verification boundaries. No provider is selected: nothing becomes "live" by configuration alone.
const crypto = require("node:crypto");
const { fail, text, uuid, audit } = require("./lib");
const { signedContext } = require("./security-context");
const { rateLimit } = require("./auth");
const { channelState, sendable } = require("./notify/providers");

const REF = /^[A-Z][A-Z0-9_]{2,63}$/;
const MAX_SKEW_MS = 5 * 60 * 1000;
// Provider-specific codes are mapped to our own stable codes; nothing provider-shaped reaches the UI or the audit log unmapped.
const ERROR_MAP = { invalid_recipient: "RECIPIENT_INVALID", bounced: "RECIPIENT_BOUNCED", mailbox_full: "RECIPIENT_UNAVAILABLE", rate_limited: "PROVIDER_RATE_LIMITED", unauthorized: "PROVIDER_AUTH_FAILED", blocked: "RECIPIENT_BLOCKED" };
const mapProviderError = (code) => ERROR_MAP[String(code || "").toLowerCase()] || "PROVIDER_ERROR";
const sign = (secret, timestamp, raw) => crypto.createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest("hex");
function webhookKey(tenantId, alias, env = process.env) {
  if (typeof tenantId !== "string" || !/^[0-9a-f-]{36}$/i.test(tenantId) || !REF.test(alias || "")) return null;
  const name = "FF_WEBHOOK_" + tenantId.replaceAll("-", "").toUpperCase() + "_" + alias;
  const value = env[name];
  return typeof value === "string" && Buffer.byteLength(value) >= 32 ? value : null;
}
function verify(endpoint, timestamp, signature, raw, env = process.env) {
  const refs = [endpoint.secret_ref, endpoint.previous_secret_ref].filter(Boolean);
  const secrets = refs.map((r) => webhookKey(endpoint.tenant_id, r, env)).filter(Boolean);
  if (!secrets.length) return "NOT_CONFIGURED";
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return "INVALID";
  const got = Buffer.from(signature, "hex");
  for (const secret of secrets) {
    const want = Buffer.from(sign(secret, timestamp, raw), "hex");
    if (got.length === want.length && crypto.timingSafeEqual(got, want)) return "OK";
  }
  return "INVALID";
}
// --- OTP boundary: an adapter must be registered by code; there is no environment-based real provider yet (provider not selected). ---
let otpAdapter = null;
const otp = {
  register(adapter) { if (typeof adapter?.send !== "function") throw new Error("Invalid OTP adapter"); otpAdapter = adapter; },
  clear() { otpAdapter = null; },
  state() { return otpAdapter ? { state: "ready", adapter: otpAdapter.name || "custom" } : { state: "not_configured", reason: "No OTP provider is selected or approved" }; },
  // Contact kinds the active adapter can verify; a custom adapter that does not say otherwise is assumed to handle both.
  contactKinds() { return otpAdapter ? (otpAdapter.contact_kinds || ["EMAIL", "PHONE"]) : []; },
  async send(args) { if (!otpAdapter) fail(409, "OTP_PROVIDER_NOT_CONFIGURED"); return otpAdapter.send(args); },
};
// --- identity verification boundary (providers): reported honestly as inactive until a provider and an approved process exist ---
let identityAdapter = null;
const identity = { register(a) { identityAdapter = a; }, clear() { identityAdapter = null; }, state: () => (identityAdapter ? { state: "ready" } : { state: "not_configured", reason: "No identity-verification provider is selected; real KYC is not approved" }) };

function installIntegrations(route, app, db) {
  const admins = ["owner", "admin"];
  route("get", "/api/integrations/webhooks", admins, async (c, req, ctx) => (await c.query("SELECT id,provider,channel,secret_ref,previous_secret_ref,active,last_verified_at,created_at FROM webhook_endpoints WHERE tenant_id=$1 ORDER BY created_at DESC", [ctx.tenant_id])).rows.map((r) => ({ ...r, secret_present: !!webhookKey(ctx.tenant_id, r.secret_ref), url_path: `/api/webhooks/${r.id}` })));
  route("post", "/api/integrations/webhooks", admins, async (c, req, ctx) => {
    const b = req.body;
    if (!["EMAIL", "SMS", "LINE", "PUSH"].includes(b.channel) || !REF.test(String(b.secret_ref))) fail(400, "INVALID_WEBHOOK");
    const r = await c.query("INSERT INTO webhook_endpoints(tenant_id,provider,channel,secret_ref,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id", [ctx.tenant_id, text(b.provider, 40), b.channel, b.secret_ref, ctx.user_id]);
    await audit(c, ctx, "webhook.created", r.rows[0].id, { channel: b.channel });
    return { id: r.rows[0].id, url_path: `/api/webhooks/${r.rows[0].id}`, signature: "HMAC-SHA256 over '<timestamp>.<raw body>' with the provisioned tenant webhook key; headers X-FindFix-Timestamp and X-FindFix-Signature (hex)" };
  });
  // Rotation boundary: the new secret takes over and the old one stays valid only until the next rotation or an explicit clear.
  route("post", "/api/integrations/webhooks/:id/rotate", admins, async (c, req, ctx) => {
    if (!REF.test(String(req.body.secret_ref))) fail(400, "INVALID_SECRET_REF");
    const r = await c.query("UPDATE webhook_endpoints SET previous_secret_ref=CASE WHEN secret_ref<>$3 THEN secret_ref ELSE previous_secret_ref END,secret_ref=$3,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,secret_ref,previous_secret_ref", [ctx.tenant_id, uuid(req.params.id), req.body.secret_ref]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(c, ctx, "webhook.rotated", r.rows[0].id);
    return r.rows[0];
  });
  route("post", "/api/integrations/webhooks/:id/retire-previous", admins, async (c, req, ctx) => {
    const r = await c.query("UPDATE webhook_endpoints SET previous_secret_ref=NULL,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { retired: true };
  });
  route("post", "/api/integrations/webhooks/:id/deactivate", admins, async (c, req, ctx) => {
    const r = await c.query("UPDATE webhook_endpoints SET active=false,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { deactivated: true };
  });
  // Accurate connection status: "live" means the channel is ready AND a real (non-sandbox) provider has handled a message. Configuration alone is never reported as live.
  route("get", "/api/integrations/status", admins, async (c, req, ctx) => {
    const settings = Object.fromEntries((await c.query("SELECT * FROM notification_channel_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows.map((s) => [s.channel, s]));
    const out = [];
    for (const channel of ["EMAIL", "SMS", "LINE", "PUSH"]) {
      const state = channelState(channel, settings[channel] || null);
      const real = (await c.query("SELECT outcome,provider,at AS created_at FROM notification_attempts a WHERE a.tenant_id=$1 AND a.provider IS NOT NULL AND a.provider NOT IN ('local-sandbox','in-app') AND EXISTS(SELECT 1 FROM notifications n WHERE n.tenant_id=a.tenant_id AND n.id=a.notification_id AND n.channel=$2) ORDER BY a.at DESC LIMIT 1", [ctx.tenant_id, channel])).rows[0];
      const hooks = (await c.query("SELECT count(*)::int AS endpoints,max(last_verified_at) AS last_verified FROM webhook_endpoints WHERE tenant_id=$1 AND channel=$2 AND active", [ctx.tenant_id, channel])).rows[0];
      out.push({ channel, config_state: state, can_send: sendable(state), live: state === "ready" && !!real && ["sent", "delivered"].includes(real.outcome), last_provider_outcome: real ? { outcome: real.outcome, at: real.created_at } : null, webhooks: hooks,
        explanation: state === "sandbox" ? "Local sandbox: messages are captured, not delivered" : state === "ready" ? (real ? "Provider handled a message" : "Configured, but no provider outcome has been observed yet") : "Not active: " + state });
    }
    return { channels: out, otp: otp.state(), identity_verification: identity.state() };
  });

  // --- the public webhook (no session): authenticated only by its signature ---
  app.post("/api/webhooks/:id", async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ error: "NOT_FOUND" });
      await rateLimit(db.pool, `webhook:${id}`, 240, 60, "TOO_MANY_REQUESTS");
      const endpoint = await db.tx(null, async (c) => {
        await signedContext(c, {}, { kind: "system", scope: "notify" });
        return (await c.query("SELECT * FROM public.webhook_lookup($1)", [id])).rows[0];
      });
      if (!endpoint) return res.status(404).json({ error: "NOT_FOUND" });
      const ts = String(req.headers["x-findfix-timestamp"] || ""), raw = req.rawBody || Buffer.alloc(0);
      const state = verify(endpoint, ts, req.headers["x-findfix-signature"], raw);
      if (state === "NOT_CONFIGURED") return res.status(503).json({ error: "WEBHOOK_SECRET_NOT_CONFIGURED" });
      if (state !== "OK") return res.status(401).json({ error: "SIGNATURE_INVALID" });
      const skew = Math.abs(Date.now() - Number(ts) * 1000);
      if (!Number.isFinite(skew) || skew > MAX_SKEW_MS) return res.status(401).json({ error: "TIMESTAMP_OUT_OF_RANGE" });
      const events = Array.isArray(req.body?.events) ? req.body.events.slice(0, 100) : [req.body];
      const results = await db.tx(null, async (c) => {
        await signedContext(c, { tenant_id: endpoint.tenant_id }, { kind: "system", scope: "notify" });
        const out = [];
        for (const e of events) {
          const eventId = typeof e?.event_id === "string" ? e.event_id.slice(0, 200) : "";
          if (!eventId || typeof e.provider_ref !== "string" || !["delivered", "failed", "bounced"].includes(e.status)) { out.push({ event_id: eventId || null, outcome: "INVALID_EVENT" }); continue; }
          // Replay protection: the first time an event id is seen it is recorded; a repeat changes nothing.
          await c.query("SAVEPOINT ev");
          try {
            await c.query("INSERT INTO webhook_events(tenant_id,endpoint_id,event_id,outcome) VALUES($1,$2,$3,'RECEIVED')", [endpoint.tenant_id, id, eventId]);
            await c.query("RELEASE SAVEPOINT ev");
          } catch (err) {
            await c.query("ROLLBACK TO SAVEPOINT ev");
            if (err.code !== "23505") throw err;
            out.push({ event_id: eventId, outcome: "DUPLICATE" });
            continue;
          }
          const n = (await c.query("SELECT id,status,attempts,provider FROM notifications WHERE tenant_id=$1 AND provider_ref=$2 AND channel=$3 FOR UPDATE", [endpoint.tenant_id, e.provider_ref, endpoint.channel])).rows[0];
          let outcome;
          if (!n) outcome = "UNKNOWN_REFERENCE";
          else if (n.status !== "sent") outcome = "IGNORED_STATE_" + n.status.toUpperCase();
          else if (e.status === "delivered") {
            await c.query("UPDATE notifications SET status='delivered',delivered_at=COALESCE($3::timestamptz,now()),status_reason=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2", [endpoint.tenant_id, n.id, Number.isNaN(Date.parse(e.at)) ? null : e.at]);
            outcome = "DELIVERED";
          } else {
            const code = mapProviderError(e.error_code || e.status);
            await c.query("UPDATE notifications SET status='failed',status_reason=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2", [endpoint.tenant_id, n.id, code]);
            outcome = "FAILED:" + code;
          }
          if (n && outcome !== "UNKNOWN_REFERENCE" && !outcome.startsWith("IGNORED")) await c.query("INSERT INTO notification_attempts(tenant_id,notification_id,attempt_no,outcome,provider,provider_ref,error_code) VALUES($1,$2,$3,$4,$5,$6,$7)", [endpoint.tenant_id, n.id, n.attempts + 1, outcome === "DELIVERED" ? "delivered" : "failed", n.provider, e.provider_ref, outcome === "DELIVERED" ? null : outcome.slice(7)]);
          out.push({ event_id: eventId, outcome });
        }
        await c.query("UPDATE webhook_endpoints SET last_verified_at=now() WHERE tenant_id=$1 AND id=$2", [endpoint.tenant_id, id]);
        return out;
      });
      res.status(200).json({ results: results.map((r) => ({ event_id: r.event_id, outcome: r.outcome.split(":")[0] })) });
    } catch (e) {
      next(e);
    }
  });
}
function installPlatformIntegrations(proute) {
  proute("get", "/api/platform/integrations", ["admin", "support"], async () => ({
    otp: otp.state(), identity_verification: identity.state(),
    channels: ["EMAIL", "SMS", "LINE", "PUSH"].map((channel) => ({ channel, gateway_configured: !!process.env[`FINDFIX_${channel}_GATEWAY_URL`], provider_confirmed: process.env[`FINDFIX_${channel}_PROVIDER_CONFIRMED`] === "true" })),
    note: "No provider is selected or approved. A channel is live only after a real provider outcome (see each tenant's integration status).",
  }));
}
module.exports = { installIntegrations, installPlatformIntegrations, otp, identity, mapProviderError, verify, sign };
