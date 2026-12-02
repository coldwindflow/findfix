"use strict";
// Synthetic stand-in for Cloudflare Turnstile siteverify, for local integration tests of the REAL N0 origin (Core c01defd server/turnstile.js,
// which accepts N0_TURNSTILE_VERIFY_URL outside production only). No Cloudflare service is contacted. The token decides the answer:
//   synthetic-pass-*     success (hostname/action as configured, fresh challenge_ts)
//   synthetic-fail-*     success:false, invalid-input-response     → origin 403 HUMAN_CHECK_FAILED
//   synthetic-expired-*  success:false, timeout-or-duplicate        → origin 403 HUMAN_CHECK_EXPIRED
//   synthetic-host-*     success:true but another hostname           → origin 403 HUMAN_CHECK_FAILED
//   synthetic-down-*     HTTP 500                                     → origin 503 HUMAN_CHECK_UNAVAILABLE
//   TURNSTILE_SECRET=<origin N0_TURNSTILE_SECRET> TS_HOSTNAME=127.0.0.1 TS_PORT=3297 node tests/integration/turnstile-verify-stub.cjs
const http = require("node:http");
const { TURNSTILE_SECRET, TS_HOSTNAME = "127.0.0.1" } = process.env;
const PORT = Number(process.env.TS_PORT || 3297);
if (!TURNSTILE_SECRET) throw new Error("TURNSTILE_SECRET is required");
http.createServer((req, res) => {
  let raw = ""; req.on("data", (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
  req.on("end", () => {
    const send = (s, b) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); };
    if (req.method !== "POST" || req.url !== "/siteverify") return send(404, {});
    const f = new URLSearchParams(raw), token = f.get("response") || "";
    if (f.get("secret") !== TURNSTILE_SECRET) return send(200, { success: false, "error-codes": ["invalid-input-secret"] });
    const ok = { success: true, hostname: TS_HOSTNAME, action: "waitlist_otp", challenge_ts: new Date().toISOString(), "error-codes": [] };
    if (token.startsWith("synthetic-pass-")) return send(200, ok);
    if (token.startsWith("synthetic-host-")) return send(200, { ...ok, hostname: "evil.example" });
    if (token.startsWith("synthetic-expired-")) return send(200, { success: false, "error-codes": ["timeout-or-duplicate"] });
    if (token.startsWith("synthetic-down-")) return send(500, {});
    return send(200, { success: false, "error-codes": ["invalid-input-response"] });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`synthetic Turnstile siteverify on 127.0.0.1:${PORT}`));
