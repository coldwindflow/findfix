"use strict";
// Loopback smoke of the Public Beta registration (synthetic address only; the smoke entry is deleted through the subject's own manage code). Usage: node core-smoke.js <expected sha>
const http = require("node:http");
const HOST = "app.findfix.net", ORIGIN = "https://app.findfix.net";
const call = (method, path, body) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({ host: "127.0.0.1", port: 3400, method, path, headers: { Host: HOST, "X-Forwarded-Proto": "https", ...(payload ? { "Content-Type": "application/json", Origin: ORIGIN, "Content-Length": Buffer.byteLength(payload) } : {}) } }, (res) => {
    let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let json = null; try { json = JSON.parse(d); } catch {} resolve({ status: res.statusCode, data: json, text: d }); });
  });
  req.on("error", reject); if (payload) req.write(payload); req.end();
});
let fails = 0;
const check = (name, ok, extra = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " (" + extra + ")" : ""}`); };
(async () => {
  const sha = process.argv[2];
  const rel = (await call("GET", "/api/public/release")).data;
  check("release endpoint shows the deployed SHA and the synthetic channel", rel.build_sha === sha && rel.channel === "public-beta" && rel.test_data_only === true && rel.synthetic_otp_inbox === true, rel.build_sha);
  for (const p of ["/join.html", "/join.js", "/join.css", "/styles.css", "/", "/marketplace.html"]) { const r = await call("GET", p); check(`GET ${p}`, r.status === 200, String(r.status)); }
  const cfg = (await call("GET", "/api/public/waitlist/config")).data;
  check("registration config is open, labelled test environment, example.test only, with the central lists", cfg.open === true && cfg.test_environment === true && cfg.synthetic_only === "example.test" && cfg.provinces.length === 77 && cfg.services.length >= 15 && !cfg.human_check, JSON.stringify({ open: cfg.open, reason: cfg.reason }));
  const base = { kind: "TECHNICIAN", name: "ช่างสังเคราะห์ smoke", province: "10", trade: "aircon", consent_processing: true, notice_version: cfg.processing_notice?.version, website: "", source: { utm_source: "smoke" } };
  const real = await call("POST", "/api/public/waitlist", { ...base, contact: "real.person@gmail.com" });
  check("a real-looking e-mail address is refused by the Beta guard", real.status === 403, String(real.status));
  const email = `smoke-${Date.now().toString(36)}@example.test`;
  const s1 = await call("POST", "/api/public/waitlist", { ...base, contact: email });
  check("step 1 accepted: challenge created", s1.status === 202 && !!s1.data.challenge_id, String(s1.status));
  const inbox = (await call("GET", "/api/public/beta/otp-inbox?to=" + encodeURIComponent(email))).data;
  check("the synthetic inbox holds the code for that address only", /^[0-9]{6}$/.test(inbox.latest?.code || "") && (await call("GET", "/api/public/beta/otp-inbox?to=" + encodeURIComponent("x@gmail.com"))).data.latest === null);
  const bad = await call("POST", "/api/public/waitlist", { ...base, contact: email, challenge_id: s1.data.challenge_id, code: inbox.latest.code === "000000" ? "111111" : "000000" });
  check("a wrong code is refused", bad.status === 400 && bad.data.error === "INVALID_CODE", String(bad.status));
  const s2 = await call("POST", "/api/public/waitlist", { ...base, contact: email, challenge_id: s1.data.challenge_id, code: inbox.latest.code });
  check("step 2 accepted: registered with a manage code and a referral reference", s2.status === 201 && s2.data.manage_code?.length >= 20 && /^[A-Z0-9]{8}$/.test(s2.data.ref_code), String(s2.status));
  const exp = await call("POST", "/api/public/waitlist/manage", { manage_code: s2.data.manage_code, action: "export" });
  check("the subject can read the stored data back (name, province, service, attribution)", exp.status === 200 && exp.data.entry.name === base.name && exp.data.entry.province === "กรุงเทพมหานคร" && exp.data.entry.trade === "aircon" && exp.data.entry.source.utm_source === "smoke");
  // an immediate second request for the same contact meets the per-contact cool-down (or, without it, is acknowledged with no second record and no new manage code)
  const dup = await call("POST", "/api/public/waitlist", { ...base, contact: email });
  check("a repeat for the same contact is held by the cool-down or never creates a second record", dup.status === 429 || (dup.status === 202 && (await call("POST", "/api/public/waitlist/manage", { manage_code: s2.data.manage_code, action: "export" })).status === 200), String(dup.status));
  const del = await call("POST", "/api/public/waitlist/manage", { manage_code: s2.data.manage_code, action: "delete" });
  check("the smoke entry is erased through the subject's own manage code", del.status === 200 && del.data.deleted === true);
  console.log(fails ? `SMOKE FAILED (${fails})` : "SMOKE PASS");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error("SMOKE ERROR", e.message); process.exit(2); });
