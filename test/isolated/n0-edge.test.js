"use strict";
// FINDFIX-N0-CORE-001: the N0 pre-registration edge (server/n0.js) on a disposable synthetic database. No real message is sent: the "provider" is a local stub.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { createN0App, PUBLIC_ROUTES } = require("../../server/n0");
const { otp } = require("../../server/integrations");
const { createEmailOtpAdapter } = require("../../server/otp-email");

const PW = "Synthetic-password-123";
const raw = (port, method, path, body, headers = {}, rawBody) => new Promise((resolve, reject) => {
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  const req = http.request({ host: "127.0.0.1", port, method, path, headers: { ...(payload !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers } }, (res) => {
    let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let json = null; try { json = JSON.parse(d); } catch {} resolve({ status: res.statusCode, headers: res.headers, data: json, text: d }); });
  });
  req.on("error", reject); if (payload !== undefined) req.write(payload); req.end();
});
const listen = (app) => new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });

test("N0 edge: route isolation, OTP, applicant types, consent, proxy-aware rate limits, kill switch, scoped administration", async (t) => {
  // Several scenarios here re-send to one contact back to back; the per-contact cool-down added later is covered in n0-hardening.test.js.
  const gap = process.env.N0_OTP_CONTACT_GAP_SECONDS; process.env.N0_OTP_CONTACT_GAP_SECONDS = "0";
  t.after(() => { if (gap === undefined) delete process.env.N0_OTP_CONTACT_GAP_SECONDS; else process.env.N0_OTP_CONTACT_GAP_SECONDS = gap; });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const cfgA = { origin: "http://127.0.0.1:0", trustProxy: ["loopback"] }, cfgB = { origin: "http://127.0.0.1:0", trustProxy: false };
  const A = await listen(createN0App(h.db, cfgA)), B = await listen(createN0App(h.db, cfgB));
  cfgA.origin = `http://127.0.0.1:${A.address().port}`; cfgB.origin = `http://127.0.0.1:${B.address().port}`;
  const pa = A.address().port, pb = B.address().port;
  const hdr = (cfg, extra = {}) => ({ Origin: cfg.origin, ...extra });
  const post = (cfg, port, p, b, extra) => raw(port, "POST", p, b, hdr(cfg, extra));
  const count = async (sql, args = []) => (await admin.query(sql, args)).rows[0].n;
  // local stand-in for the e-mail gateway
  const sent = []; let gatewayStatus = 200;
  const gateway = http.createServer((req, res) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => { sent.push({ headers: req.headers, body: JSON.parse(d) }); res.statusCode = gatewayStatus; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ id: "msg-1" })); }); });
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
  const SECRET = "synthetic-gateway-secret-0123456789";
  const useGateway = () => { otp.clear(); otp.register(createEmailOtpAdapter({ endpoint: `http://127.0.0.1:${gateway.address().port}/send`, secret: SECRET })); };
  const codeOf = () => sent.at(-1).body.body.match(/\d{6}/)[0];
  const form = (over = {}) => ({ kind: "TECHNICIAN", name: "ช่างสังเคราะห์", contact: `${randomUUID().slice(0, 8)}@example.test`, province: "กรุงเทพมหานคร", trade: "aircon", consent_processing: true, notice_version: 1, ...over });
  const full = async (cfg, port, body, extra) => {
    const r1 = await post(cfg, port, "/api/public/waitlist", body, extra);
    if (r1.status !== 202) return r1;
    return post(cfg, port, "/api/public/waitlist", { ...body, challenge_id: r1.data.challenge_id, code: codeOf() }, extra);
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    // administration (full application, internal) with the existing scope model
    const root = await h.register("n0a"), lite = await h.register("n0b"), tenant = await h.register("n0c");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin'),($2,'support')", [root.user_id, lite.user_id]);
    const login = async (u) => { const r = await h.request("POST", "/api/platform/login", { email: u.email, password: PW }); return { cookie: r.cookie, csrf: r.data.csrf_token }; };
    const P = await login(root), S = await login(lite);
    const preq = (m, p, b, s = P) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
    await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'WAITLIST_ADMIN'),($2,'WAITLIST_ADMIN')", [root.user_id, lite.user_id]);
    for (const [purpose, body] of [["WAITLIST_PROCESSING", "ประกาศความเป็นส่วนตัวสังเคราะห์"], ["WAITLIST_MARKETING", "ขอความยินยอมสังเคราะห์"]]) {
      const d = (await preq("POST", "/api/platform/privacy-notices", { purpose, body })).data;
      await preq("POST", `/api/platform/privacy-notices/${d.id}/activate`, {});
    }

    await t.test("isolation: the edge defines exactly the approved routes; every other path and method answers 404", async () => {
      const routes = []; for (const l of createN0App(h.db, cfgA)._router.stack) if (l.route) for (const m of Object.keys(l.route.methods)) routes.push(`${m.toUpperCase()} ${l.route.path}`);
      assert.deepEqual(routes.sort(), [...PUBLIC_ROUTES.map(([m, p]) => `${m} ${p}`), "GET /api/public/waitlist/config"].filter((x, i, a) => a.indexOf(x) === i).sort());
      const denied = [["POST", "/api/login"], ["POST", "/api/register"], ["GET", "/api/platform/waitlist"], ["POST", "/api/platform/login"], ["GET", "/api/platform/acquisition/analytics"], ["GET", "/api/marketplace/services"], ["POST", "/api/payments"], ["POST", "/api/consumer/requests"], ["GET", "/api/jobs"], ["GET", "/api/customers"], ["GET", "/api/health"], ["GET", "/api/ready"], ["GET", "/api/public/founding"], ["GET", "/api/public/providers"], ["POST", "/api/network/register"], ["POST", `/api/webhooks/${randomUUID()}`], ["GET", "/platform.html"], ["GET", "/index.html"], ["GET", "/app.js"], ["GET", "/.env"], ["GET", "/scripts/uat-seed.js"], ["GET", "/acceptance/accounts.json"], ["GET", "/s/demo"], ["PUT", "/api/public/waitlist"], ["DELETE", "/api/public/waitlist/manage"], ["GET", "/api/public/waitlist"], ["POST", "/api/public/waitlist/config"], ["OPTIONS", "/api/public/waitlist"]];
      for (const [m, p] of denied) { const r = await raw(pa, m, p, m === "POST" || m === "PUT" || m === "DELETE" ? {} : undefined, hdr(cfgA)); if (m === "OPTIONS") { assert.ok([403, 404].includes(r.status), `${m} ${p}`); continue; } assert.equal(r.status, 404, `${m} ${p}`); assert.equal(r.data.error, "NOT_FOUND"); }
      assert.equal((await raw(pa, "GET", "/healthz", undefined, {})).status, 200);
    });

    await t.test("request guards: host, origin, content type, size and JSON are enforced before any route logic; hardened headers", async () => {
      assert.equal((await raw(pa, "GET", "/api/public/waitlist/config", undefined, { Host: "evil.example" })).data.error, "HOST_REJECTED");
      assert.equal((await raw(pa, "POST", "/api/public/waitlist", {}, {})).data.error, "ORIGIN_OR_CONTENT_TYPE_REJECTED");
      assert.equal((await raw(pa, "POST", "/api/public/waitlist", {}, { Origin: "https://evil.example" })).status, 403);
      assert.equal((await raw(pa, "POST", "/api/public/waitlist", undefined, hdr(cfgA, { "Content-Type": "text/plain" }), "x=1")).status, 403);
      assert.equal((await raw(pa, "POST", "/api/public/waitlist", undefined, hdr(cfgA), "{bad")).data.error, "INVALID_JSON");
      assert.equal((await raw(pa, "POST", "/api/public/waitlist", { pad: "x".repeat(20000) }, hdr(cfgA))).status, 413);
      const r = await raw(pa, "GET", "/api/public/waitlist/config", undefined, {});
      assert.equal(r.headers["cache-control"], "no-store"); assert.match(r.headers["content-security-policy"], /frame-ancestors 'none'/); assert.ok(r.headers["x-request-id"]); assert.equal(r.headers["x-powered-by"], undefined);
    });

    await admin.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'"); // owner switch on the disposable database only
    useGateway();

    await t.test("config exposes applicant kinds and the contact kinds the OTP provider can verify (e-mail only here)", async () => {
      const c = (await raw(pa, "GET", "/api/public/waitlist/config", undefined, {})).data;
      assert.equal(c.open, true); assert.deepEqual(c.applicant_kinds, ["TECHNICIAN", "BUSINESS", "CORPORATE_CUSTOMER", "CONSUMER"]); assert.deepEqual(c.contact_kinds, ["EMAIL"]);
      assert.equal(JSON.stringify(c).includes(SECRET), false);
    });

    await t.test("OTP security: delivery through the adapter only, never in an API response; hashed storage; attempt limit, expiry, replay, wrong contact", async () => {
      sent.length = 0;
      const body = form({ kind: "BUSINESS", name: "ร้านสังเคราะห์" });
      const r1 = await post(cfgA, pa, "/api/public/waitlist", body, { "X-Forwarded-For": "203.0.113.1" });
      assert.equal(r1.status, 202); assert.deepEqual(Object.keys(r1.data), ["challenge_id"]);
      const code = codeOf();
      assert.equal(sent.length, 1); assert.equal(sent[0].headers.authorization, `Bearer ${SECRET}`); assert.equal(sent[0].headers["idempotency-key"], r1.data.challenge_id); assert.equal(sent[0].body.to, body.contact); assert.equal(sent[0].body.channel, "EMAIL");
      assert.equal(r1.text.includes(code), false, "the code is not in the response"); assert.equal(JSON.stringify(r1.headers).includes(code), false);
      const row = (await admin.query("SELECT code_hash,attempts FROM waitlist_challenges WHERE id=$1", [r1.data.challenge_id])).rows[0];
      assert.notEqual(row.code_hash, code); assert.match(row.code_hash, /^[a-f0-9]{64}$/);
      const proof = (c, over = {}) => post(cfgA, pa, "/api/public/waitlist", { ...body, challenge_id: r1.data.challenge_id, code: c, ...over }, { "X-Forwarded-For": "203.0.113.1" });
      const wrong = code === "000000" ? "111111" : "000000";
      assert.equal((await proof(wrong, { contact: form().contact })).data.error, "INVALID_CODE", "a challenge is bound to its own contact");
      for (let i = 0; i < 5; i++) assert.equal((await proof(wrong)).data.error, "INVALID_CODE");
      assert.equal((await proof(code)).data.error, "INVALID_CODE", "five failed attempts burn the challenge, even for the right code");
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [body.contact]), 0);
      // expiry
      const b2 = form(); const c2 = await post(cfgA, pa, "/api/public/waitlist", b2, { "X-Forwarded-For": "203.0.113.2" });
      await admin.query("UPDATE waitlist_challenges SET expires_at=now()-interval '1 second' WHERE id=$1", [c2.data.challenge_id]);
      assert.equal((await post(cfgA, pa, "/api/public/waitlist", { ...b2, challenge_id: c2.data.challenge_id, code: codeOf() }, { "X-Forwarded-For": "203.0.113.2" })).data.error, "INVALID_CODE", "expired");
      // success once, then replay
      const b3 = form(); const c3 = await post(cfgA, pa, "/api/public/waitlist", b3, { "X-Forwarded-For": "203.0.113.3" }); const k3 = codeOf();
      const ok = await post(cfgA, pa, "/api/public/waitlist", { ...b3, challenge_id: c3.data.challenge_id, code: k3 }, { "X-Forwarded-For": "203.0.113.3" });
      assert.equal(ok.status, 201); assert.ok(ok.data.manage_code && ok.data.ref_code);
      const replay = await post(cfgA, pa, "/api/public/waitlist", { ...b3, challenge_id: c3.data.challenge_id, code: k3 }, { "X-Forwarded-For": "203.0.113.3" });
      assert.equal(replay.data.error, "INVALID_CODE"); assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [b3.contact]), 1);
    });

    await t.test("OTP provider failure, unsupported contact kind and capacity cap: nothing stored, nothing leaked, honest errors", async () => {
      sent.length = 0; gatewayStatus = 500;
      const b = form(); const before = await count("SELECT count(*)::int n FROM waitlist_challenges");
      const r = await post(cfgA, pa, "/api/public/waitlist", b, { "X-Forwarded-For": "203.0.113.4" });
      assert.equal(r.status, 503); assert.equal(r.data.error, "OTP_DELIVERY_FAILED");
      for (const s of [SECRET, b.contact, sent[0] ? sent[0].body.body.match(/\d{6}/)[0] : "none-sent"]) assert.equal(r.text.includes(s), false);
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_challenges"), before, "the failed delivery left no challenge");
      gatewayStatus = 200; sent.length = 0;
      const phone = await post(cfgA, pa, "/api/public/waitlist", form({ contact: "0812345678" }), { "X-Forwarded-For": "203.0.113.4" });
      assert.equal(phone.data.error, "CONTACT_KIND_NOT_SUPPORTED"); assert.equal(sent.length, 0);
      await admin.query("DELETE FROM auth_limits"); process.env.N0_OTP_DAILY_CAP = "2";
      try {
        for (let i = 0; i < 2; i++) assert.equal((await post(cfgA, pa, "/api/public/waitlist", form(), { "X-Forwarded-For": "203.0.113.5" })).status, 202);
        const capped = await post(cfgA, pa, "/api/public/waitlist", form(), { "X-Forwarded-For": "203.0.113.5" });
        assert.equal(capped.status, 429); assert.equal(capped.data.error, "OTP_CAPACITY_REACHED"); assert.ok(Number(capped.headers["retry-after"]) >= 1, "Retry-After");
      } finally { delete process.env.N0_OTP_DAILY_CAP; await admin.query("DELETE FROM auth_limits"); }
      // per-contact daily limit (5)
      const same = form(); let last;
      for (let i = 0; i < 6; i++) last = await post(cfgA, pa, "/api/public/waitlist", same, { "X-Forwarded-For": `203.0.113.${20 + i}` });
      assert.equal(last.status, 429); assert.equal(last.data.error, "TOO_MANY_REQUESTS");
      await admin.query("DELETE FROM auth_limits");
    });

    await t.test("applicant types: all four persist; only the necessary fields are stored; duplicates are not created; unknown kinds and extra personal data are not accepted", async () => {
      sent.length = 0; const made = {};
      for (const kind of ["TECHNICIAN", "BUSINESS", "CORPORATE_CUSTOMER", "CONSUMER"]) {
        const b = form({ kind, name: `${kind} สังเคราะห์`, national_id: "1101700230731", address: "99 ถนนสมมติ", birth_date: "1990-01-01" });
        const r = await full(cfgA, pa, b, { "X-Forwarded-For": "203.0.113.30" }); assert.equal(r.status, 201, kind); made[kind] = { b, r };
        const row = (await admin.query("SELECT * FROM waitlist_entries WHERE contact_value=$1", [b.contact])).rows[0];
        assert.equal(row.kind, kind); assert.equal(row.display_name, b.name); assert.equal(row.province, "กรุงเทพมหานคร"); assert.equal(row.trade, "aircon");
        assert.equal(JSON.stringify(row).includes("1101700230731") || JSON.stringify(row).includes("99 ถนน"), false, "unrequested personal data is not stored");
      }
      const dup = await full(cfgA, pa, made.CONSUMER.b, { "X-Forwarded-For": "203.0.113.31" });
      assert.equal(dup.status, 201); assert.equal(dup.data.manage_code, undefined, "a repeat registration reveals nothing and creates nothing"); assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [made.CONSUMER.b.contact]), 1);
      assert.equal((await post(cfgA, pa, "/api/public/waitlist", form({ kind: "CUSTOMER" }), { "X-Forwarded-For": "203.0.113.32" })).status, 400);
      assert.equal((await post(cfgA, pa, "/api/public/waitlist", form({ kind: "ADMIN" }), { "X-Forwarded-For": "203.0.113.32" })).status, 400);
      t.made = made;
    });

    await t.test("consent: versioned records for every kind, marketing optional and separate, withdrawal, export and deletion with retained consent history", async () => {
      const m = t.made.CORPORATE_CUSTOMER;
      const cons = (await admin.query("SELECT k.purpose,k.status,k.via,k.notice_id FROM waitlist_consents k JOIN waitlist_entries e ON e.id=k.entry_id WHERE e.contact_value=$1 ORDER BY seq", [m.b.contact])).rows;
      assert.deepEqual(cons.map((c) => `${c.purpose}:${c.status}`), ["WAITLIST_PROCESSING:GRANTED"], "marketing is not implied");
      assert.ok(cons[0].notice_id);
      assert.equal((await post(cfgA, pa, "/api/public/waitlist", form({ consent_marketing: true, marketing_notice_version: 9 }), { "X-Forwarded-For": "203.0.113.40" })).data.error, "NOTICE_OUTDATED");
      const mk = await full(cfgA, pa, form({ kind: "CONSUMER", consent_marketing: true, marketing_notice_version: 1 }), { "X-Forwarded-For": "203.0.113.41" });
      assert.equal(mk.status, 201);
      const manage = (a, extra = {}) => post(cfgA, pa, "/api/public/waitlist/manage", { manage_code: mk.data.manage_code, action: a, ...extra }, { "X-Forwarded-For": "203.0.113.41" });
      const ex = (await manage("export")).data; assert.equal(ex.entry.kind, "CONSUMER"); assert.equal(ex.marketing_consent, true);
      assert.equal((await manage("withdraw_marketing")).data.marketing_consent, false);
      assert.equal((await manage("grant_marketing", { notice_version: 1 })).data.marketing_consent, true);
      assert.deepEqual((await manage("delete")).data, { deleted: true });
      const row = (await admin.query("SELECT display_name,contact_value,erased_at FROM waitlist_entries WHERE ref_code=$1", [mk.data.ref_code])).rows[0];
      assert.equal(row.display_name, null); assert.equal(row.contact_value, null); assert.ok(row.erased_at);
      const hist = (await admin.query("SELECT k.purpose,k.status FROM waitlist_consents k JOIN waitlist_entries e ON e.id=k.entry_id WHERE e.ref_code=$1 ORDER BY seq", [mk.data.ref_code])).rows.map((c) => `${c.purpose}:${c.status}`);
      assert.equal(hist.at(-1), "WAITLIST_PROCESSING:WITHDRAWN"); assert.ok(hist.length >= 5, "the consent history is kept");
      assert.equal((await manage("export")).status, 404, "an erased entry cannot be exported");
    });

    await t.test("rate limits distinguish real clients behind the trusted proxy and cannot be dodged with forged headers; direct requests ignore forwarding headers", async () => {
      await admin.query("DELETE FROM auth_limits");
      const probe = (cfg, port, xff) => post(cfg, port, "/api/public/waitlist", { kind: "X" }, xff ? { "X-Forwarded-For": xff } : {});
      for (let i = 0; i < 20; i++) assert.equal((await probe(cfgA, pa, "198.51.100.10")).status, 400);
      const limited = await probe(cfgA, pa, "198.51.100.10"); assert.equal(limited.status, 429); assert.ok(Number(limited.headers["retry-after"]) >= 1);
      assert.equal((await probe(cfgA, pa, "198.51.100.11")).status, 400, "another visitor behind the same proxy has its own bucket");
      assert.equal((await probe(cfgA, pa, "9.9.9.9, 198.51.100.10")).status, 429, "forged left-most entries do not change the visitor the proxy appended");
      assert.equal((await probe(cfgA, pa, "2001:db8:1:2::5")).status, 400); assert.equal((await probe(cfgA, pa, "2001:db8:1:2:ffff::9")).status, 400);
      await admin.query("DELETE FROM auth_limits");
      // direct (untrusted peer): X-Forwarded-For is ignored, so rotating it buys nothing
      for (let i = 0; i < 20; i++) assert.equal((await probe(cfgB, pb, `203.0.113.${i + 1}`)).status, 400);
      assert.equal((await probe(cfgB, pb, "203.0.113.200")).status, 429, "one real client = one bucket, whatever it claims");
      await admin.query("DELETE FROM auth_limits");
    });

    await t.test("kill switch: turning the owner switch off closes collection at once, drops open challenges and stores nothing", async () => {
      const b = form(); const c = await post(cfgA, pa, "/api/public/waitlist", b, { "X-Forwarded-For": "203.0.113.60" }); assert.equal(c.status, 202);
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='waitlist_collection_active'");
      assert.deepEqual((await raw(pa, "GET", "/api/public/waitlist/config", undefined, {})).data, { open: false, reason: "COLLECTION_NOT_ACTIVE" });
      const baseline = await count("SELECT count(*)::int n FROM waitlist_entries");
      assert.equal((await post(cfgA, pa, "/api/public/waitlist", { ...b, challenge_id: c.data.challenge_id, code: codeOf() }, { "X-Forwarded-For": "203.0.113.60" })).status, 403);
      assert.equal((await post(cfgA, pa, "/api/public/waitlist", form(), { "X-Forwarded-For": "203.0.113.61" })).data.error, "COLLECTION_NOT_ACTIVE");
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries"), baseline); assert.equal(await count("SELECT count(*)::int n FROM waitlist_challenges"), 0);
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
    });

    await t.test("administration (existing console API): counts by kind, service interest, province and source; scoped, audited export; nothing for tenants or support", async () => {
      await admin.query("DELETE FROM auth_limits");
      const mkSrc = (u) => form({ kind: "CONSUMER", trade: "plumbing", province: "เชียงใหม่", source: { utm_source: u, utm_campaign: "launch" } });
      assert.equal((await full(cfgA, pa, mkSrc("line"), { "X-Forwarded-For": "203.0.113.70" })).status, 201);
      const a = (await preq("GET", "/api/platform/acquisition/analytics")).data;
      for (const k of ["TECHNICIAN", "BUSINESS", "CORPORATE_CUSTOMER", "CONSUMER"]) assert.ok(a.by_kind.some((r) => r.kind === k && r.n >= 1), k);
      assert.ok(a.by_trade.some((r) => r.trade === "plumbing")); assert.ok(a.by_province.some((r) => r.province === "เชียงใหม่")); assert.ok(a.by_source.some((r) => r.utm_source === "line"));
      assert.ok((await preq("GET", "/api/platform/waitlist?kind=CORPORATE_CUSTOMER")).data.every((r) => r.kind === "CORPORATE_CUSTOMER"));
      assert.equal((await h.request("POST", "/api/platform/waitlist/export", {}, tenant, { "Idempotency-Key": randomUUID() })).status, 401);
      assert.equal((await preq("POST", "/api/platform/waitlist/export", {}, S)).status, 403, "support may read but not export personal data");
      assert.equal((await preq("POST", "/api/platform/waitlist/export", { kind: "NOPE" })).status, 400);
      const ex = (await preq("POST", "/api/platform/waitlist/export", { kind: "CONSUMER" })).data;
      assert.ok(ex.count >= 1 && ex.rows.every((r) => r.kind === "CONSUMER" && r.contact_value));
      const audit = (await admin.query("SELECT detail FROM platform_audit WHERE action='waitlist.export' ORDER BY seq DESC LIMIT 1")).rows[0];
      assert.equal(audit.detail.count, ex.count); assert.equal(JSON.stringify(audit.detail).includes("@example.test"), false, "the audit record holds no personal data");
      const bare = await h.register("n0d"); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [bare.user_id]);
      assert.equal((await preq("POST", "/api/platform/waitlist/export", {}, await login(bare))).data.error, "SCOPE_REQUIRED", "an admin without WAITLIST_ADMIN cannot export");
    });

    await t.test("backup and restore keep registrations, consent history and the append-only guarantees (verified restore into a disposable database)", async () => {
      const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
      const { backup } = require("../../scripts/backup");
      const out = fs.mkdtempSync(path.join(os.tmpdir(), "n0-backup-"));
      try {
        const { manifest } = await backup({ ownerUrl: process.env.MIGRATION_DATABASE_URL, appUrl: process.env.DATABASE_URL, outDir: out });
        for (const tb of ["waitlist_entries", "waitlist_consents", "waitlist_events", "privacy_notices"]) assert.ok(manifest.tables[tb].rows >= 1, tb);
        assert.equal(manifest.verification.ok, true); assert.deepEqual(manifest.verification.mismatched_tables, []);
        assert.equal(JSON.stringify(manifest).includes("@example.test"), false, "the manifest holds counts and hashes, no personal data");
      } finally { fs.rmSync(out, { recursive: true, force: true }); }
    });
  } finally {
    otp.clear(); await new Promise((r) => A.close(r)); await new Promise((r) => B.close(r)); await new Promise((r) => gateway.close(r));
    await admin.end(); await h.close();
  }
});
