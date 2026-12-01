"use strict";
// Review probes G: N0 edge request smuggling / routing tricks, OTP races, privacy residue.
const test = require("node:test");
const http = require("node:http");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { createN0App } = require("../../server/n0");
const { otp } = require("../../server/integrations");
const raw = (port, method, path, body, headers = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const r = http.request({ host: "127.0.0.1", port, method, path, headers: { ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers } }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch {} resolve({ status: res.statusCode, data: j, text: d, headers: res.headers }); }); });
  r.on("error", (e) => resolve({ status: "ERR " + e.code })); if (payload) r.write(payload); r.end();
});
const rawSocket = (port, text) => new Promise((resolve) => { const s = net.connect(port, "127.0.0.1", () => s.write(text)); let d = ""; s.on("data", (c) => (d += c)); s.on("end", () => resolve(d.split("\r\n")[0])); s.on("error", (e) => resolve("ERR " + e.code)); setTimeout(() => { s.destroy(); resolve(d.split("\r\n")[0] || "timeout"); }, 1500); });
test("probe G", async () => {
  const h = await harness(); const out = []; const rec = (k, v) => out.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const cfg = { origin: "http://127.0.0.1:0", trustProxy: ["loopback"] };
  const srv = await new Promise((r) => { const s = createN0App(h.db, cfg).listen(0, "127.0.0.1", () => r(s)); }); const port = srv.address().port; cfg.origin = `http://127.0.0.1:${port}`;
  const O = { Origin: cfg.origin };
  try {
    await admin.query("DELETE FROM auth_limits");
    // ---- routing tricks: everything must be 404/400/403, never reach another route family
    const paths = ["/api/public/waitlist/../login", "//api/login", "/API/public/waitlist/config", "/api/public/waitlist/", "/api/public/waitlist/%2e%2e/login", "/api/public/waitlist/config/../../login", "/api/public/waitlist;x=1", "/api/public/waitlist%00", "/api/public/waitlist/config%2f..%2flogin", `http://127.0.0.1:${port}/api/login`, "/api/login", "/%61pi/login", "/api/public/waitlist/manage/.", "/api/public/../public/waitlist/config"];
    const res = {};
    for (const p of paths) { const g = await raw(port, "GET", p, undefined, {}); const po = await raw(port, "POST", p, {}, O); res[p] = `${g.status}/${po.status}`; }
    rec("G1 path tricks GET/POST statuses", res);
    const method = {};
    for (const [m, hd] of [["GET", { "X-HTTP-Method-Override": "POST" }], ["POST", { "X-HTTP-Method-Override": "DELETE", ...O }], ["TRACE", {}], ["OPTIONS", { "Access-Control-Request-Method": "POST", Origin: "https://evil.example" }], ["HEAD", {}], ["PATCH", O]]) method[m + JSON.stringify(Object.keys(hd))] = (await raw(port, m, "/api/public/waitlist/config", m === "PATCH" ? {} : undefined, hd)).status;
    rec("G1 method override / CORS preflight", method);
    const cors = await raw(port, "OPTIONS", "/api/public/waitlist", undefined, { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" }); rec("G1 CORS headers returned to a foreign origin", { acao: cors.headers["access-control-allow-origin"] || null });
    const hostv = {};
    for (const hv of ["evil.example", `127.0.0.1:${port}.evil.example`, `127.0.0.1:${port}, evil.example`, "127.0.0.1", "localhost:" + port]) hostv[hv] = (await raw(port, "GET", "/api/public/waitlist/config", undefined, { Host: hv })).status;
    rec("G1 Host variants (only the exact origin host must pass)", hostv);
    const xf = await raw(port, "GET", "/api/public/waitlist/config", undefined, { "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "https", "X-Forwarded-Prefix": "/api/login" }); rec("G1 X-Forwarded-Host/Proto/Prefix influence", xf.status);
    rec("G1 raw smuggling: duplicate Content-Length / TE+CL", { dupCL: await rawSocket(port, `POST /api/public/waitlist HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${cfg.origin}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nContent-Length: 40\r\n\r\n{}`), teCl: await rawSocket(port, `POST /api/public/waitlist HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${cfg.origin}\r\nContent-Type: application/json\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\nGET /api/login HTTP/1.1\r\n\r\n`) });
    rec("G1 prototype pollution / odd JSON", { proto: (await raw(port, "POST", "/api/public/waitlist", JSON.parse('{"__proto__":{"admin":true},"constructor":{"prototype":{"x":1}},"kind":"X"}'), O)).status, arrayBody: (await raw(port, "POST", "/api/public/waitlist", [1, 2], O)).status, nullBody: (await raw(port, "POST", "/api/public/waitlist", null, O)).status });
    // ---- OTP races (collection opened on the disposable DB only)
    const root = await h.register("rvg"); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]); await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'WAITLIST_ADMIN')", [root.user_id]);
    const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" }); const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    for (const [purpose, body] of [["WAITLIST_PROCESSING", "ประกาศความเป็นส่วนตัวสังเคราะห์สำหรับการรีวิว"], ["WAITLIST_MARKETING", "ขอความยินยอมสังเคราะห์สำหรับการรีวิว"]]) { const d = (await h.request("POST", "/api/platform/privacy-notices", { purpose, body }, P, { "Idempotency-Key": randomUUID() })).data; await h.request("POST", `/api/platform/privacy-notices/${d.id}/activate`, {}, P, { "Idempotency-Key": randomUUID() }); }
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
    rec("G2 setup config", (await raw(port, "GET", "/api/public/waitlist/config", undefined, {})).text); const codes = new Map(); otp.clear(); otp.register({ name: "probe", contact_kinds: ["EMAIL", "PHONE"], async send(m) { codes.set(m.challenge_id, m.code); } });
    const post = (b, ip) => raw(port, "POST", "/api/public/waitlist", b, { ...O, "X-Forwarded-For": ip });
    const manage = (b, ip) => raw(port, "POST", "/api/public/waitlist/manage", b, { ...O, "X-Forwarded-For": ip });
    const form = (c) => ({ kind: "CONSUMER", name: "ผู้ทดสอบ", contact: c, consent_processing: true, notice_version: 1 });
    // 1. parallel correct-code submissions
    const c1 = `race1-${randomUUID().slice(0, 6)}@example.test`; const ch = (await post(form(c1), "198.51.100.1")).data.challenge_id; const code = codes.get(ch);
    const par = await Promise.all(Array.from({ length: 12 }, () => post({ ...form(c1), challenge_id: ch, code }, "198.51.100.1")));
    rec("G2 12 parallel submissions of one correct code", { statuses: par.map((r) => r.status).sort(), with_manage_code: par.filter((r) => r.data?.manage_code).length, entries: (await admin.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [c1])).rows[0].n, consents: (await admin.query("SELECT count(*)::int n FROM waitlist_consents k JOIN waitlist_entries e ON e.id=k.entry_id WHERE e.contact_value=$1", [c1])).rows[0].n });
    // 2. parallel wrong codes cannot exceed the attempt budget
    const c2 = `race2-${randomUUID().slice(0, 6)}@example.test`; const ch2 = (await post(form(c2), "198.51.100.2")).data.challenge_id; const code2 = codes.get(ch2); const wrong = code2 === "123456" ? "654321" : "123456";
    const wr = await Promise.all(Array.from({ length: 30 }, (_, i) => post({ ...form(c2), challenge_id: ch2, code: i === 29 ? code2 : wrong }, "198.51.100.2")));
    rec("G2 25 wrong + 1 right code in parallel burst (right code is the 30th request)", { statuses: wr.map((r) => r.status).sort(), entries: (await admin.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [c2])).rows[0].n, attempts: (await admin.query("SELECT attempts FROM waitlist_challenges WHERE id=$1", [ch2])).rows[0]?.attempts });
    // 3. send-limit race for one contact from many addresses
    const c3 = `race3-${randomUUID().slice(0, 6)}@example.test`; const before = codes.size;
    const sends = await Promise.all(Array.from({ length: 15 }, (_, i) => post(form(c3), `203.0.113.${i + 10}`)));
    rec("G2 15 parallel OTP requests for ONE contact from 15 addresses", { statuses: sends.map((r) => r.status).sort(), codes_issued: codes.size - before });
    // victim lock-out (known property): after 5/day the real owner of the contact cannot get a code
    const victim = await post(form(c3), "192.0.2.77"); rec("G2 legitimate owner of that e-mail afterwards", victim.status);
    // 4. global cap race
    await admin.query("DELETE FROM auth_limits"); process.env.N0_OTP_DAILY_CAP = "5"; const cap = await Promise.all(Array.from({ length: 12 }, (_, i) => post(form(`cap${i}-${randomUUID().slice(0, 5)}@example.test`), `198.18.${i}.1`))); delete process.env.N0_OTP_DAILY_CAP;
    rec("G3 global cap 5 with 12 parallel requests", cap.map((r) => r.status).sort());
    // ---- privacy residue after deletion
    await admin.query("DELETE FROM auth_limits");
    const c4 = `del-${randomUUID().slice(0, 6)}@example.test`; const ch4 = (await post({ ...form(c4), province: "เชียงใหม่", trade: "แอร์", source: { utm_source: "x" } }, "198.51.100.4")).data.challenge_id;
    const ok4 = await post({ ...form(c4), province: "เชียงใหม่", trade: "แอร์", source: { utm_source: "x" }, challenge_id: ch4, code: codes.get(ch4) }, "198.51.100.4");
    rec("G4 registration response keys", { status: ok4.status, keys: Object.keys(ok4.data || {}) }); const del = await manage({ manage_code: ok4.data.manage_code, action: "delete" }, "198.51.100.4"); rec("G4 delete via manage code", del.status);
    const row = (await admin.query("SELECT * FROM waitlist_entries WHERE ref_code=$1", [ok4.data.ref_code])).rows[0]; rec("G4 residual row after deletion", Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)));
    const dump = JSON.stringify((await admin.query("SELECT * FROM waitlist_events WHERE entry_id=$1", [row.id])).rows) + JSON.stringify((await admin.query("SELECT * FROM waitlist_challenges")).rows) + JSON.stringify((await admin.query("SELECT detail FROM platform_audit WHERE detail::text LIKE $1", ["%" + c4 + "%"])).rows);
    rec("G4 contact value still present in events/challenges/audit after deletion", dump.includes(c4));
    rec("G4 manage code reuse after deletion", (await manage({ manage_code: ok4.data.manage_code, action: "export" }, "198.51.100.4")).status);
    rec("G4 re-registration with the same contact after deletion", (await (async () => { const ch5 = (await post(form(c4), "198.51.100.5")).data.challenge_id; return (await post({ ...form(c4), challenge_id: ch5, code: codes.get(ch5) }, "198.51.100.5")).status; })()));
    // manage action probes
    rec("G4 manage with invalid code shapes", { short: (await manage({ manage_code: "abc", action: "export" }, "198.51.100.6")).status, long: (await manage({ manage_code: "a".repeat(200), action: "export" }, "198.51.100.6")).status, objectCode: (await raw(port, "POST", "/api/public/waitlist/manage", { manage_code: { $ne: "x" }, action: "export" }, O)).status });
  } catch (e) { out.push("PROBE ERROR " + e.message.slice(0, 400)); } finally { otp.clear(); console.log("PROBE-OUTPUT\n" + out.join("\n")); await new Promise((r) => srv.close(r)); await admin.end(); await h.close(); }
});
