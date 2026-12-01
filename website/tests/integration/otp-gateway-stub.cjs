"use strict";
// Loopback stand-in for the e-mail provider gateway, for synthetic verification of the REAL Core e-mail OTP adapter
// (server/otp-email.js @ 9ab462f, contract: POST, Bearer key, Idempotency-Key, {channel:"EMAIL", to, subject, body, reference}).
// Nothing is sent anywhere: each accepted message is appended to OUTBOX so the test can read the code.
// While the file `${OUTBOX}.fail` exists the stub answers 502, so OTP_DELIVERY_FAILED can be verified.
//   OTP_GATEWAY_PORT=3293 OTP_GATEWAY_KEY=<same as FINDFIX_OTP_EMAIL_API_KEY> OUTBOX=<file> node tests/integration/otp-gateway-stub.cjs
const http = require("node:http");
const fs = require("node:fs");
const { OUTBOX, OTP_GATEWAY_KEY } = process.env;
const PORT = Number(process.env.OTP_GATEWAY_PORT || 3293);
if (!OUTBOX || !OTP_GATEWAY_KEY) throw new Error("OUTBOX and OTP_GATEWAY_KEY are required");

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; if (raw.length > 16384) req.destroy(); });
  req.on("end", () => {
    const reply = (s, b) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); };
    if (req.method !== "POST" || req.url !== "/send") return reply(404, { error: "not_found" });
    if (req.headers.authorization !== `Bearer ${OTP_GATEWAY_KEY}`) return reply(401, { error: "unauthorized" });
    if (fs.existsSync(OUTBOX + ".fail")) return reply(502, { error: "synthetic_failure" });
    let m; try { m = JSON.parse(raw); } catch { return reply(400, { error: "bad_json" }); }
    if (m.channel !== "EMAIL" || !m.to || !m.reference || req.headers["idempotency-key"] !== m.reference) return reply(400, { error: "bad_message" });
    const code = (String(m.body).match(/\b(\d{6})\b/) || [])[1];
    fs.appendFileSync(OUTBOX, JSON.stringify({ challenge_id: m.reference, to: m.to, code, subject: m.subject, at: new Date().toISOString() }) + "\n");
    reply(202, { accepted: true });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`synthetic OTP e-mail gateway on 127.0.0.1:${PORT} (writes to outbox, sends nothing)`));
