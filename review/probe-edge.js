"use strict";
// Independent review probe: trusted ingress (edge signature), Turnstile before OTP, production configuration. Disposable N0 database, synthetic keys,
// LOCAL synthetic siteverify only (no Cloudflare call). Usage (worktree root): node --env-file=.env review/probe-edge.js
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { makeN0Db, dropDb, hex } = require("../test/isolated/n0-support");
const { createN0App } = require("../server/n0");
const { edgeSignature } = require("../server/edge-auth");
const { n0Config } = require("../server/n0-config");
const { database } = require("../server/db");
const { otp } = require("../server/integrations");

const results = [];
const R = (id, name, expected, got, pass, note) => { const verdict = pass === null ? "OBSERVED" : pass ? "PASS" : "FAIL"; results.push({ id, name, expected, got, verdict, note }); console.log(`${verdict.padEnd(8)} ${id} ${name} | expected=${expected} | got=${got}${note ? " | " + note : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function raw(port, method, p, body, headers = {}) {
  return new Promise((resolve) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers } }, (res) => {
      let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch { /* */ } resolve({ status: res.statusCode, data: j }); });
    });
    r.on("error", (e) => resolve({ status: "ERR " + e.code })); if (payload) r.write(payload); r.end();
  });
}
function rawSocket(port, text) { return new Promise((resolve) => { const s = net.connect(port, "127.0.0.1", () => s.end(text)); let d = ""; s.on("data", (x) => (d += x)); s.on("close", () => resolve(d.split("\r\n")[0])); s.on("error", (e) => resolve("ERR " + e.code)); }); }

async function main() {
  // ---------- 1. configuration ----------
  const base = { NODE_ENV: "production", N0_PUBLIC_ORIGIN: "https://n0.example.test", N0_LISTEN_PORT: "3900", N0_TRUSTED_PROXIES: "127.0.0.1",
    DATABASE_URL: "postgres://findfix_app:x@127.0.0.1:55433/findfix_n0_x", N0_DATABASE_NAME: "findfix_n0_x", N0_IDENTITY_ID: crypto.randomUUID(), CONTEXT_SIGNING_KEY: hex(), TRACKING_LINK_KEY: hex(),
    N0_LEDGER_KEYS: `LEDGER01=${hex()}`, N0_LEDGER_DIR: "C:\\n0r\\l", N0_CHECKPOINT_DIR: "D:\\n0r\\c", N0_LEDGER_MIRROR_DIR: "E:\\n0r\\m", N0_EDGE_KEY: hex(), N0_TURNSTILE_SECRET: "0x4AAAAAAA-synthetic-review-secret" };
  const cfgTry = (over) => { const env = { ...base, ...over }; for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k]; try { const c = n0Config(env); return { ok: true, c }; } catch (e) { return { ok: false, msg: e.message.slice(0, 110) }; } };
  const show = (x) => (x.ok ? "ACCEPTED" : "refused: " + x.msg);
  R("CFG0", "complete production configuration", "accepted", show(cfgTry({})), cfgTry({}).ok);
  for (const [id, name, over] of [
    ["CFG1", "production without N0_TURNSTILE_SECRET", { N0_TURNSTILE_SECRET: undefined }],
    ["CFG2", "production with N0_TURNSTILE_VERIFY_URL (synthetic endpoint)", { N0_TURNSTILE_VERIFY_URL: "http://127.0.0.1:9/siteverify" }],
    ["CFG3", "production with N0_TURNSTILE_HOSTNAME != origin host", { N0_TURNSTILE_HOSTNAME: "evil.example" }],
    ["CFG4", "production without N0_EDGE_KEY", { N0_EDGE_KEY: undefined }],
    ["CFG5", "production without N0_LEDGER_MIRROR_DIR", { N0_LEDGER_MIRROR_DIR: undefined }],
    ["CFG6", "production with OTP sandbox file", { FINDFIX_OTP_SANDBOX_FILE: "C:\\n0r\\otp.jsonl" }],
    ["CFG7", "production with http origin", { N0_PUBLIC_ORIGIN: "http://n0.example.test" }],
    ["CFG8", "edge key equal to a ledger key", { N0_EDGE_KEY: base.N0_LEDGER_KEYS.split("=")[1] }],
    ["CFG9", "NODE_ENV unset", { NODE_ENV: undefined }],
    ["CFG10", "trusted proxy 0.0.0.0/0", { N0_TRUSTED_PROXIES: "0.0.0.0/0" }],
    ["CFG11", "malformed Turnstile secret", { N0_TURNSTILE_SECRET: "short" }],
    ["CFG12", "development: VERIFY_URL pointing outside loopback", { NODE_ENV: "development", N0_PUBLIC_ORIGIN: "http://127.0.0.1:3900", N0_TURNSTILE_VERIFY_URL: "http://127.0.0.1:80@evil.example/x" }],
  ]) { const x = cfgTry(over); R(id, name, "refused", show(x), !x.ok); }
  const wide = cfgTry({ N0_TRUSTED_PROXIES: "10.0.0.0/8" });
  R("CFG13", "trusted proxy range /8 (16.7M addresses)", "refused ('very wide ranges' per comment)", show(wide), null, "accepted; trust proxy is still mandatory in production although the signed edge address replaces req.ip");
  const mislabeled = cfgTry({ NODE_ENV: "development", N0_TURNSTILE_SECRET: undefined, N0_EDGE_KEY: undefined, N0_LEDGER_MIRROR_DIR: undefined, N0_TRUSTED_PROXIES: undefined, FINDFIX_OTP_SANDBOX_FILE: "C:\\n0r\\otp.jsonl" });
  R("CFG14", "public https domain origin with NODE_ENV=development, no Turnstile, no edge key, no mirror, no proxy list, OTP sandbox file", "refused (public origin implies production controls)", show(mislabeled),
    !mislabeled.ok, mislabeled.ok ? `edgeKey=${mislabeled.c.edgeKey}, turnstile=${mislabeled.c.turnstile}, mirror=${mislabeled.c.ledger.mirrorDir}` : "");

  // ---------- 2. live edge on a disposable database ----------
  const n0 = await makeN0Db();
  const o = new Client({ connectionString: n0.ownerUrl }); await o.connect();
  const db = database(n0.appUrl);
  const sends = []; otp.clear(); otp.register({ name: "review-probe", contact_kinds: ["EMAIL"], async send(m) { sends.push({ to: m.to }); } }); // code never stored or printed
  const challenges = async () => (await o.query("SELECT count(*)::int n FROM waitlist_challenges")).rows[0].n;
  let fakeServer;
  try {
    await o.query("INSERT INTO privacy_notices(purpose,version,body,created_by,status,activated_at) VALUES('WAITLIST_PROCESSING',1,'synthetic notice v1',gen_random_uuid(),'ACTIVE',now())");
    await o.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
    const seen = []; let mode = "up";
    fakeServer = await new Promise((r) => { const s = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => {
      const f = Object.fromEntries(new URLSearchParams(b)); seen.push({ remoteip: f.remoteip, response: f.response });
      if (mode === "down") { res.writeHead(500); return res.end(); }
      if (mode === "html") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<html>maintenance</html>"); }
      if (mode === "slow") { await sleep(6500); }
      const now = new Date().toISOString(), ok = { success: true, challenge_ts: now, hostname: "127.0.0.1", action: "waitlist_otp" };
      const by = { "tok-valid": ok, "tok-badhost": { ...ok, hostname: "evil.example" }, "tok-badaction": { ...ok, action: "login" }, "tok-old": { ...ok, challenge_ts: new Date(Date.now() - 600000).toISOString() },
        "tok-future": { ...ok, challenge_ts: new Date(Date.now() + 600000).toISOString() }, "tok-dupl": { success: false, "error-codes": ["timeout-or-duplicate"] }, "tok-strtrue": { ...ok, success: "true" },
        "tok-nohost": { success: true, challenge_ts: now, action: "waitlist_otp" }, "tok-nots": { success: true, hostname: "127.0.0.1", action: "waitlist_otp" } };
      const key = Object.keys(by).find((k) => f.response.startsWith(k)); res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(key ? by[key] : { success: false, "error-codes": ["invalid-input-response"] }));
    }); }).listen(0, "127.0.0.1", () => r(s)); });
    const edgeKey = hex();
    const cfg = { origin: "http://127.0.0.1:0", trustProxy: ["loopback"], edgeKey, turnstile: { secret: "0x4AAAAAAA-synthetic-review-secret", hostname: "127.0.0.1", action: "waitlist_otp", maxAgeSeconds: 300, verifyUrl: `http://127.0.0.1:${fakeServer.address().port}/siteverify` } };
    const server = await new Promise((r) => { const s = createN0App(db, cfg).listen(0, "127.0.0.1", () => r(s)); }); const port = server.address().port; cfg.origin = `http://127.0.0.1:${port}`;
    const sig = (method, p, ip, ts = Math.floor(Date.now() / 1000), key = edgeKey) => ({ "X-FindFix-Client-IP": ip, "X-FindFix-Edge-Ts": String(ts), "X-FindFix-Edge-Sig": edgeSignature(key, String(ts), method, p, ip) });
    const post = (b, headers) => raw(port, "POST", "/api/public/waitlist", b, { Origin: cfg.origin, ...headers });
    const form = (over = {}) => ({ kind: "CONSUMER", name: "synthetic", contact: `p-${hex().slice(0, 10)}@example.test`, consent_processing: true, notice_version: 1, ...over });
    try {
      // --- ingress ---
      const G = (h) => raw(port, "GET", "/api/public/waitlist/config", undefined, h);
      const now = Math.floor(Date.now() / 1000);
      const cases = [
        ["E1", "direct request, no edge headers", {}, 401],
        ["E2", "spoofed X-Forwarded-For + CF-Connecting-IP + X-Real-IP only", { "X-Forwarded-For": "203.0.113.9", "CF-Connecting-IP": "203.0.113.9", "X-Real-IP": "203.0.113.9" }, 401],
        ["E3", "X-FindFix-Client-IP without signature", { "X-FindFix-Client-IP": "203.0.113.9" }, 401],
        ["E4", "signature with wrong key", sig("GET", "/api/public/waitlist/config", "203.0.113.9", now, hex()), 401],
        ["E5", "expired (ts-61)", sig("GET", "/api/public/waitlist/config", "203.0.113.9", now - 61), 401],
        ["E6", "future (ts+61)", sig("GET", "/api/public/waitlist/config", "203.0.113.9", now + 61), 401],
        ["E7", "signed for another path", sig("GET", "/api/public/waitlist/manage", "203.0.113.9"), 401],
        ["E8", "signed path without the query actually sent (?x=1)", null, 401],
        ["E9", "address swapped after signing", { ...sig("GET", "/api/public/waitlist/config", "203.0.113.9"), "X-FindFix-Client-IP": "203.0.113.10" }, 401],
        ["E10", "uppercase hex signature", (() => { const h = sig("GET", "/api/public/waitlist/config", "203.0.113.9"); h["X-FindFix-Edge-Sig"] = h["X-FindFix-Edge-Sig"].toUpperCase(); return h; })(), 401],
        ["E11", "ts with 11 digits / non-numeric", { ...sig("GET", "/api/public/waitlist/config", "203.0.113.9"), "X-FindFix-Edge-Ts": "0" + now }, 401],
        ["E12", "valid signature", sig("GET", "/api/public/waitlist/config", "203.0.113.9"), 200],
        ["E13", "valid signature, ts+59 (future skew accepted)", sig("GET", "/api/public/waitlist/config", "203.0.113.9", now + 59), 200],
        ["E14", "valid signature but Host header of another site", { ...sig("GET", "/api/public/waitlist/config", "203.0.113.9"), Host: "evil.example" }, 403],
      ];
      for (const [id, name, h, want] of cases) {
        const r = id === "E8" ? await raw(port, "GET", "/api/public/waitlist/config?x=1", undefined, sig("GET", "/api/public/waitlist/config", "203.0.113.9")) : await G(h);
        R(id, "ingress: " + name, String(want), `${r.status} ${r.data?.error || ""}`.trim(), r.status === want);
      }
      // duplicated client-address header (an edge that APPENDS instead of overwriting)
      const ts = String(Math.floor(Date.now() / 1000)), s1 = edgeSignature(edgeKey, ts, "GET", "/api/public/waitlist/config", "203.0.113.9");
      const dup = await rawSocket(port, `GET /api/public/waitlist/config HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-FindFix-Client-IP: 198.51.100.1\r\nX-FindFix-Client-IP: 203.0.113.9\r\nX-FindFix-Edge-Ts: ${ts}\r\nX-FindFix-Edge-Sig: ${s1}\r\nConnection: close\r\n\r\n`);
      R("E15", "ingress: browser-supplied + edge-appended duplicate X-FindFix-Client-IP", "401", dup, /401/.test(dup));
      R("E16", "/healthz without signature", "200 status only", String((await raw(port, "GET", "/healthz")).status), (await raw(port, "GET", "/healthz")).status === 200);
      // replay inside the window with a DIFFERENT body (body not bound by the signature)
      const capIp = "192.0.2.77", capHeaders = sig("POST", "/api/public/waitlist", capIp);
      const rp = [];
      for (let i = 0; i < 3; i++) rp.push((await post({ ...form({ consent_processing: false }) }, capHeaders)).status);
      R("E17", "replay of ONE captured signed header set with 3 different bodies within 60 s", "(observation) accepted: no nonce, body unbound", rp.join(","), null, "risk limited to parties that can see edge->origin headers (edge, local proxy, logs); replay charges the victim address's bucket");
      // per-address buckets
      const ipA = "203.0.113.50", ipB = "203.0.113.51";
      const statusA = [];
      for (let i = 0; i < 21; i++) statusA.push((await post({}, sig("POST", "/api/public/waitlist", ipA))).status);
      const aSpoof = (await post({}, { ...sig("POST", "/api/public/waitlist", ipA), "X-Forwarded-For": ipB, "CF-Connecting-IP": ipB })).status;
      const bFirst = (await post({}, sig("POST", "/api/public/waitlist", ipB))).status;
      R("E18", "per-address bucket: 20 allowed then 429; spoofed XFF/CF-IP does not move A's requests to B; B independent", "20x400,429 | 429 | 400", `${statusA.slice(0, 20).every((x) => x === 400) ? "20x400" : statusA.join(",")},${statusA[20]} | ${aSpoof} | ${bFirst}`,
        statusA.slice(0, 20).every((x) => x === 400) && statusA[20] === 429 && aSpoof === 429 && bFirst === 400);
      const v6 = []; for (const a of ["2001:db8:1:2::1", "2001:DB8:1:2:ffff::9", "2001:0db8:0001:0002:0:0:0:3"]) v6.push(a);
      for (let i = 0; i < 20; i++) await post({}, sig("POST", "/api/public/waitlist", v6[i % 3]));
      const v6next = (await post({}, sig("POST", "/api/public/waitlist", "2001:db8:1:2::abcd"))).status, v6other = (await post({}, sig("POST", "/api/public/waitlist", "2001:db8:1:3::1"))).status;
      R("E19", "IPv6: textual variants of one /64 share a bucket; next /64 independent", "429 | 400", `${v6next} | ${v6other}`, v6next === 429 && v6other === 400);
      // --- Turnstile ---
      const T = async (id, name, token, wantStatus, wantErr, ip) => {
        const before = { s: sends.length, c: await challenges() };
        const r = await post(form(token === undefined ? {} : { turnstile_token: token }), sig("POST", "/api/public/waitlist", ip || `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`));
        const after = { s: sends.length, c: await challenges() };
        const noOtp = after.s === before.s && after.c === before.c;
        R(id, "turnstile: " + name, `${wantStatus} ${wantErr}${wantStatus < 300 ? "" : ", no OTP, no challenge"}`, `${r.status} ${r.data?.error || (r.data?.challenge_id ? "challenge issued" : "")}; OTP sent=${after.s - before.s}, challenges+${after.c - before.c}`,
          r.status === wantStatus && (wantErr === "" || r.data?.error === wantErr) && (wantStatus < 300 ? after.s === before.s + 1 : noOtp));
        return r;
      };
      await T("T1", "missing token", undefined, 403, "HUMAN_CHECK_REQUIRED");
      await T("T2", "malformed token", "short", 403, "HUMAN_CHECK_REQUIRED");
      await T("T3", "invalid token", "tok-garbage-" + hex().slice(0, 12), 403, "HUMAN_CHECK_FAILED");
      await T("T4", "wrong hostname", "tok-badhost-" + hex().slice(0, 12), 403, "HUMAN_CHECK_FAILED");
      await T("T5", "wrong action", "tok-badaction-" + hex().slice(0, 12), 403, "HUMAN_CHECK_FAILED");
      await T("T6", "expired (challenge_ts 10 min old)", "tok-old-" + hex().slice(0, 12), 403, "HUMAN_CHECK_EXPIRED");
      await T("T7", "challenge_ts 10 min in the future", "tok-future-" + hex().slice(0, 12), 403, "HUMAN_CHECK_EXPIRED");
      await T("T8", "already used at Cloudflare (timeout-or-duplicate)", "tok-dupl-" + hex().slice(0, 12), 403, "HUMAN_CHECK_EXPIRED");
      await T("T9", "success as string 'true'", "tok-strtrue-" + hex().slice(0, 12), 403, "HUMAN_CHECK_FAILED");
      await T("T10", "success without hostname", "tok-nohost-" + hex().slice(0, 12), 403, "HUMAN_CHECK_FAILED");
      await T("T11", "success without challenge_ts", "tok-nots-" + hex().slice(0, 12), 403, "HUMAN_CHECK_EXPIRED");
      const good = "tok-valid-" + hex().slice(0, 16);
      await T("T12", "valid token", good, 202, "");
      await T("T13", "the same valid token replayed", good, 403, "HUMAN_CHECK_REPLAYED");
      mode = "down"; await T("T14", "siteverify HTTP 500 (outage)", "tok-valid-" + hex().slice(0, 16), 503, "HUMAN_CHECK_UNAVAILABLE");
      mode = "html"; await T("T15", "siteverify returns HTML (captive/maintenance page)", "tok-valid-" + hex().slice(0, 16), 503, "HUMAN_CHECK_UNAVAILABLE");
      mode = "slow"; await T("T16", "siteverify slower than 5 s", "tok-valid-" + hex().slice(0, 16), 503, "HUMAN_CHECK_UNAVAILABLE");
      mode = "up";
      const port0 = fakeServer.address().port; await new Promise((r) => fakeServer.close(r)); fakeServer = null;
      await T("T17", "siteverify unreachable (connection refused)", "tok-valid-" + hex().slice(0, 16), 503, "HUMAN_CHECK_UNAVAILABLE");
      // the token goes to siteverify with the SIGNED address as remoteip, never a spoofed header
      const spoofIp = "198.51.100.200";
      fakeServer = await new Promise((r) => { const s = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { const f = Object.fromEntries(new URLSearchParams(b)); seen.push({ remoteip: f.remoteip }); res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ success: true, challenge_ts: new Date().toISOString(), hostname: "127.0.0.1", action: "waitlist_otp" })); }); }).listen(port0, "127.0.0.1", () => r(s)); });
      await post(form({ turnstile_token: "tok-valid-" + hex().slice(0, 16) }), { ...sig("POST", "/api/public/waitlist", "192.0.2.10"), "X-Forwarded-For": spoofIp, "CF-Connecting-IP": spoofIp });
      R("T18", "remoteip sent to siteverify is the signed edge address", "192.0.2.10", String(seen.at(-1)?.remoteip), seen.at(-1)?.remoteip === "192.0.2.10");
      // confirmation path (challenge_id present) never sends an OTP and needs no token
      const b0 = sends.length;
      const c1 = await post(form({ challenge_id: crypto.randomUUID(), code: "123456" }), sig("POST", "/api/public/waitlist", "192.0.2.11"));
      const c2 = await post(form({ challenge_id: "x" }), sig("POST", "/api/public/waitlist", "192.0.2.11"));
      const c3 = await post(form({ challenge_id: true, code: "123456" }), sig("POST", "/api/public/waitlist", "192.0.2.11"));
      R("T19", "bypass attempts via challenge_id (random uuid / 'x' / true) without a token", "4xx, no OTP", `${c1.status} ${c1.data?.error}, ${c2.status} ${c2.data?.error}, ${c3.status} ${c3.data?.error}; OTP sent=${sends.length - b0}`, [c1, c2, c3].every((x) => x.status >= 400 && x.status < 500) && sends.length === b0);
      R("T20", "replay guard key is hashed (auth_limits.key_hash = sha256('waitlist:turnstile:'+sha256(token)))", "(observation)", "by code inspection: server/auth.js:68, server/turnstile.js:15", null);
    } finally { await new Promise((r) => server.close(r)); }
  } finally {
    if (fakeServer) await new Promise((r) => fakeServer.close(r));
    otp.clear(); await db.pool.end(); await o.end(); await dropDb(n0);
    fs.writeFileSync(path.join(__dirname, "probe-edge.result.json"), JSON.stringify(results, null, 1));
    console.log(`\nPASS ${results.filter((r) => r.verdict === "PASS").length}  FAIL ${results.filter((r) => r.verdict === "FAIL").length}  OBSERVED ${results.filter((r) => r.verdict === "OBSERVED").length}; database dropped`);
  }
}
main().catch((e) => { console.error("PROBE ERROR", e.code || "", e.message); process.exitCode = 1; });
