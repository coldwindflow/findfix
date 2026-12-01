"use strict";
// N0 pre-registration: e-mail OTP delivery for the existing OTP boundary (server/integrations.js `otp`). It changes none of the OTP rules in server/acquisition.js
// (6-digit code, keyed hash only, 10-minute expiry, 5 attempts, single use, per IP / contact / global limits); it only delivers the code.
// Provider: any HTTPS gateway that follows the same JSON contract as the notification gateway (server/notify/adapters/http-gateway.js): POST with
// Authorization: Bearer <key> and Idempotency-Key, body {channel:"EMAIL", to, subject, body, reference}; 2xx = accepted. Nothing is sent unless the operator confirms
// the provider explicitly (FINDFIX_OTP_PROVIDER_CONFIRMED=true), so selecting or paying for a provider is a separate Founder decision.
// The code and the address never appear in logs, errors or API responses; the API answers only { challenge_id }.
const fs = require("node:fs");
const { fail } = require("./lib");
const { otp } = require("./integrations");
const { validEndpoint } = require("./notify/adapters/http-gateway");

const SUBJECT = "รหัสยืนยันการลงทะเบียน FindFix";
const body = (code) => `รหัสยืนยันของคุณคือ ${code}\nใช้ได้ภายใน 10 นาที และใช้ได้ครั้งเดียว\nกรุณาอย่าบอกรหัสนี้กับผู้อื่น หากคุณไม่ได้ขอรหัสนี้ ไม่ต้องดำเนินการใดๆ`;

function createEmailOtpAdapter({ endpoint, secret, fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
  return {
    name: "email-otp-gateway",
    contact_kinds: ["EMAIL"],
    async send({ to, kind, code, challenge_id }) {
      if (kind !== "EMAIL") fail(400, "CONTACT_KIND_NOT_SUPPORTED");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST", redirect: "error", signal: controller.signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}`, "Idempotency-Key": challenge_id },
          body: JSON.stringify({ channel: "EMAIL", to, subject: SUBJECT, body: body(code), reference: challenge_id }),
        });
      } catch {
        fail(503, "OTP_DELIVERY_FAILED");
      } finally { clearTimeout(timer); }
      // Any non-2xx answer is a failure of THIS request; the transaction rolls back, so no challenge remains and nothing is claimed as sent.
      if (!response.ok) fail(503, "OTP_DELIVERY_FAILED");
    },
  };
}
// Local synthetic verification only: codes go to a file the developer reads. Never available in production.
function createSandboxOtpAdapter(file) {
  return { name: "otp-sandbox-file", contact_kinds: ["EMAIL", "PHONE"], async send({ to, kind, code, challenge_id }) { fs.appendFileSync(file, JSON.stringify({ to, kind, code, challenge_id, at: new Date().toISOString() }) + "\n"); } };
}
// What the environment asks for, without any secret value. `problems` are fail-closed reasons (the adapter is then NOT registered).
function describe(env = process.env) {
  const production = env.NODE_ENV === "production";
  const problems = [];
  const sandbox = env.FINDFIX_OTP_SANDBOX_FILE;
  const url = env.FINDFIX_OTP_EMAIL_GATEWAY_URL, key = env.FINDFIX_OTP_EMAIL_API_KEY;
  if (sandbox && production) return { mode: "none", problems: ["FINDFIX_OTP_SANDBOX_FILE is refused in production"], ready: false };
  if (sandbox && !production) return { mode: "sandbox", problems, ready: problems.length === 0 };
  if (!url && !key && env.FINDFIX_OTP_PROVIDER_CONFIRMED !== "true") return { mode: "none", problems: ["no OTP provider configured"], ready: false };
  if (!url || !validEndpoint(url, env)) problems.push("FINDFIX_OTP_EMAIL_GATEWAY_URL must be an https URL without credentials");
  if (typeof key !== "string" || key.length < 16) problems.push("FINDFIX_OTP_EMAIL_API_KEY is missing or too short");
  if (env.FINDFIX_OTP_PROVIDER_CONFIRMED !== "true") problems.push("FINDFIX_OTP_PROVIDER_CONFIRMED=true (Founder approval of the provider) is required");
  return { mode: "email-gateway", problems, ready: problems.length === 0 };
}
function registerConfiguredOtp(env = process.env, options = {}) {
  const d = describe(env);
  otp.clear();
  if (!d.ready) return d;
  otp.register(d.mode === "sandbox" ? createSandboxOtpAdapter(env.FINDFIX_OTP_SANDBOX_FILE) : createEmailOtpAdapter({ endpoint: env.FINDFIX_OTP_EMAIL_GATEWAY_URL, secret: env.FINDFIX_OTP_EMAIL_API_KEY, ...options }));
  return d;
}
module.exports = { createEmailOtpAdapter, createSandboxOtpAdapter, describe, registerConfiguredOtp, SUBJECT };
