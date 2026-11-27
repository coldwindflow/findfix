"use strict";
// Generic JSON gateway adapter: the integration boundary for EMAIL/SMS/LINE/PUSH providers (M03 Phase A).
// Contract: POST <endpoint> with Authorization: Bearer <secret>, Idempotency-Key: <notification id> and a JSON body
// {channel, to, subject, body, reference}. 2xx + {"id": "..."} means accepted. 4xx (except 429) is a permanent rejection; 429, 5xx,
// network errors and timeouts are retriable. Errors never contain the secret, the address or the message body.
// The endpoint comes from operator-controlled environment configuration (never tenant input), so tenants cannot point it anywhere (no SSRF).
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
function validEndpoint(value, env = process.env) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  // Plain http is only for local synthetic contract tests against a loopback stub, never in production.
  return url.protocol === "http:" && LOOPBACK.has(url.hostname) && env.NODE_ENV !== "production";
}
function failure(code, permanent) {
  const error = new Error(code);
  error.code = code;
  error.permanent = permanent;
  return error;
}
function createHttpGatewayAdapter({ channel, endpoint, fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
  return {
    name: `http-gateway-${channel.toLowerCase()}`,
    channel,
    async send({ secret, notification }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}`, "Idempotency-Key": notification.id },
          body: JSON.stringify({ channel, to: notification.address, subject: notification.subject, body: notification.body, reference: notification.id }),
        });
      } catch {
        throw failure("PROVIDER_UNAVAILABLE", false);
      } finally {
        clearTimeout(timer);
      }
      if (response.status === 429 || response.status >= 500) throw failure("PROVIDER_UNAVAILABLE", false);
      if (!response.ok) throw failure("PROVIDER_REJECTED", true);
      let data;
      try {
        data = await response.json();
      } catch {
        throw failure("PROVIDER_BAD_RESPONSE", false);
      }
      if (typeof data?.id !== "string" || !data.id || data.id.length > 200) throw failure("PROVIDER_BAD_RESPONSE", false);
      return { providerRef: data.id };
    },
  };
}
module.exports = { createHttpGatewayAdapter, validEndpoint };
