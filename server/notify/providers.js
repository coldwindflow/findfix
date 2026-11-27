"use strict";
// Channel provider boundaries. Only IN_APP (the persisted inbox) and the local sandbox can actually handle a message.
// EMAIL, SMS, LINE and PUSH are declared boundaries: until an adapter is implemented AND its credentials exist they stay inactive.
// Credentials are read from the environment by NAME (settings.secret_ref) and never stored or logged.
const BOUNDARIES = {
  EMAIL: { name: "email", defaultSecret: "FINDFIX_EMAIL_API_KEY" },
  SMS: { name: "sms", defaultSecret: "FINDFIX_SMS_API_KEY" },
  LINE: { name: "line-oa", defaultSecret: "FINDFIX_LINE_CHANNEL_TOKEN" },
  PUSH: { name: "push", defaultSecret: "FINDFIX_PUSH_SERVER_KEY" },
};
// No external adapter is implemented in M02. Adding one means adding an entry here with a real send(); nothing else changes.
const ADAPTERS = {};
function sandboxAllowed(env = process.env) {
  return env.NODE_ENV !== "production";
}
// disabled | not_configured | provider_not_implemented | sandbox | ready
function channelState(channel, setting, env = process.env) {
  if (channel === "IN_APP") return !setting || setting.enabled !== false ? "ready" : "disabled";
  if (!setting || !setting.enabled) return "disabled";
  if (setting.mode === "sandbox") return sandboxAllowed(env) ? "sandbox" : "not_configured";
  const secret = env[setting.secret_ref || BOUNDARIES[channel]?.defaultSecret];
  if (!secret) return "not_configured";
  return ADAPTERS[channel] ? "ready" : "provider_not_implemented";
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
  if (state === "ready" && ADAPTERS[channel]) {
    const secret = env[setting.secret_ref || BOUNDARIES[channel].defaultSecret];
    const result = await ADAPTERS[channel].send({ secret, config: setting.config, notification });
    return { provider: BOUNDARIES[channel].name, providerRef: result.providerRef, delivered: false };
  }
  const error = new Error("CHANNEL_NOT_ACTIVE");
  error.code = "CHANNEL_NOT_ACTIVE";
  error.permanent = true;
  error.state = state;
  throw error;
}
module.exports = { BOUNDARIES, channelState, sendable, deliver, sandboxAllowed };
