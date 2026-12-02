"use strict";
// Server-side human verification (Cloudflare Turnstile siteverify) before an OTP is sent by the N0 edge. Fail closed: a missing token, an invalid/expired/replayed token, a
// hostname or action that differs from the configuration, or an unreachable verification service all refuse the OTP request. The existing rate limits stay in force.
// The verification endpoint can be overridden ONLY outside production, for synthetic verification in isolated tests (n0-config refuses the override in production).
const crypto = require("node:crypto");
const { rateLimit } = require("./auth");
const { fail } = require("./lib");
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TOKEN = /^[A-Za-z0-9._:-]{10,2048}$/;
function createTurnstile(cfg, { fetchImpl = globalThis.fetch, db } = {}) {
  const url = cfg.verifyUrl || SITEVERIFY;
  return async function humanCheck(token, remoteip) {
    if (typeof token !== "string" || !TOKEN.test(token)) fail(403, "HUMAN_CHECK_REQUIRED");
    // Local replay guard (in addition to siteverify's own single-use rule): one use per token, across instances, for longer than a token can live.
    try { await rateLimit(db.pool, "waitlist:turnstile:" + crypto.createHash("sha256").update(token).digest("hex"), 1, 900, "HUMAN_CHECK_REPLAYED"); }
    catch (e) { if (e.status === 429) fail(403, "HUMAN_CHECK_REPLAYED"); throw e; }
    let body;
    try {
      const form = new URLSearchParams({ secret: cfg.secret, response: token, idempotency_key: crypto.randomUUID() });
      if (remoteip) form.set("remoteip", remoteip);
      const res = await fetchImpl(url, { method: "POST", body: form, signal: AbortSignal.timeout(cfg.timeoutMs || 5000) });
      if (!res.ok) throw new Error("siteverify status " + res.status);
      body = await res.json();
    } catch { fail(503, "HUMAN_CHECK_UNAVAILABLE"); }
    if (body?.success !== true) fail(403, (body?.["error-codes"] || []).includes("timeout-or-duplicate") ? "HUMAN_CHECK_EXPIRED" : "HUMAN_CHECK_FAILED");
    if (body.hostname !== cfg.hostname || body.action !== cfg.action) fail(403, "HUMAN_CHECK_FAILED");
    const age = Date.now() - Date.parse(body.challenge_ts);
    if (!Number.isFinite(age) || age > cfg.maxAgeSeconds * 1000 || age < -60000) fail(403, "HUMAN_CHECK_EXPIRED");
  };
}
module.exports = { createTurnstile, SITEVERIFY };
