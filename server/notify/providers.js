"use strict";
// Channel provider boundaries. Only IN_APP (the persisted inbox) and the local sandbox can handle a message by themselves.
// EMAIL, SMS, LINE and PUSH go through an adapter that is present only when the operator configures a gateway endpoint
// (FINDFIX_<CHANNEL>_GATEWAY_URL) AND the credentials exist; otherwise they stay inactive and report that state truthfully.
// The operator provides a default per channel or a tenant-specific alias.
const { createHttpGatewayAdapter, validEndpoint } = require("./adapters/http-gateway");

const BOUNDARIES = {
  EMAIL: { name: "email", defaultSecret: "FINDFIX_EMAIL_API_KEY" },
  SMS: { name: "sms", defaultSecret: "FINDFIX_SMS_API_KEY" },
  LINE: { name: "line-oa", defaultSecret: "FINDFIX_LINE_CHANNEL_TOKEN" },
  PUSH: { name: "push", defaultSecret: "FINDFIX_PUSH_SERVER_KEY" },
};
const registered = {};
// Contract tests (and a future dedicated provider) register an adapter: { name, channel, send({secret, config, notification}) -> {providerRef} }.
function registerAdapter(channel, adapter) {
  if (!BOUNDARIES[channel] || typeof adapter?.send !== "function") throw new Error("Invalid adapter");
  registered[channel] = adapter;
}
function unregisterAdapter(channel) {
  delete registered[channel];
}
function adapterFor(channel, env = process.env) {
  if (registered[channel]) return registered[channel];
  // Like CWF's prepaid LINE sender, a real gateway also needs an explicit operator confirmation flag (approval gate), not just a URL.
  const url = env[`FINDFIX_${channel}_GATEWAY_URL`];
  if (env[`FINDFIX_${channel}_PROVIDER_CONFIRMED`] !== "true") return null;
  return url && validEndpoint(url, env) ? createHttpGatewayAdapter({ channel, endpoint: url, timeoutMs: Number(env.FINDFIX_GATEWAY_TIMEOUT_MS) >= 100 ? Number(env.FINDFIX_GATEWAY_TIMEOUT_MS) : 5000 }) : null;
}
function sandboxAllowed(env = process.env) {
  return env.NODE_ENV !== "production";
}
// disabled | not_configured | provider_not_implemented | sandbox | ready
function providerSecret(channel, setting, env) {
  const standard = BOUNDARIES[channel]?.defaultSecret;
  if (!standard) return undefined;
  const alias = setting?.secret_ref;
  if (!alias || alias === standard) return env[standard];
  if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(alias) || !/^[0-9a-f-]{36}$/i.test(setting.tenant_id || "")) return undefined;
  return env["FF_NOTIFY_" + setting.tenant_id.replaceAll("-", "").toUpperCase() + "_" + channel + "_" + alias];
}
function channelState(channel, setting, env = process.env) {
  if (channel === "IN_APP") return !setting || setting.enabled !== false ? "ready" : "disabled";
  if (!setting || !setting.enabled) return "disabled";
  if (setting.mode === "sandbox") return sandboxAllowed(env) ? "sandbox" : "not_configured";
  const secret = providerSecret(channel, setting, env);
  if (!secret) return "not_configured";
  return adapterFor(channel, env) ? "ready" : "provider_not_implemented";
}
const sendable = (state) => state === "ready" || state === "sandbox";
async function deliver(db, ctx, channel, setting, notification, env = process.env) {
  const state = channelState(channel, setting, env);
  if (channel === "IN_APP" && state === "ready") return { provider: "in-app", providerRef: notification.id, delivered: true };
  if (state === "sandbox") {
    await db.query(
      "INSERT INTO notification_sandbox(tenant_id,notification_id,channel,address,subject,body) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
      [ctx.tenant_id, notification.id, channel, notification.address, notification.subject, notification.body],
    );
    return { provider: "local-sandbox", providerRef: notification.id, delivered: false, reason: "CAPTURED_LOCALLY" };
  }
  const adapter = state === "ready" ? adapterFor(channel, env) : null;
  if (adapter) {
    const secret = providerSecret(channel, setting, env);
    const result = await adapter.send({ secret, config: setting.config, notification });
    // "sent" means the provider accepted it; delivery is only claimed when a provider receipt says so (none is implemented).
    return { provider: adapter.name || BOUNDARIES[channel].name, providerRef: String(result.providerRef), delivered: false };
  }
  const error = new Error("CHANNEL_NOT_ACTIVE");
  error.code = "CHANNEL_NOT_ACTIVE";
  error.permanent = true;
  error.state = state;
  throw error;
}
module.exports = { BOUNDARIES, channelState, sendable, deliver, sandboxAllowed, registerAdapter, unregisterAdapter, adapterFor };
