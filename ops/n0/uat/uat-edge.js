"use strict";
// UAT-ONLY helper for the synthetic N0 UAT host (never part of the application release, never used for real data).
//  1. Signing proxy on 127.0.0.1:3399 (the Cloudflare Tunnel target): adds the trusted-ingress signature (server/edge-auth.js contract) that the Cloudflare Worker adds in production,
//     using CF-Connecting-IP as the visitor address, and strips every client-supplied X-FindFix-* / X-Forwarded-* header. Same N0_EDGE_KEY as the N0 process.
//  2. Synthetic mailbox (HTTPS on 127.0.0.1:3398, private certificate): the "e-mail gateway" of the N0 OTP adapter. It sends NOTHING anywhere; it only keeps the message for the
//     UAT inbox, and it refuses every recipient that is not @example.test (no OTP can ever address a real person).
//  3. UAT inbox  GET /__uat/inbox?k=<inbox key>  (also behind Cloudflare Access): the synthetic codes the testers need to complete e-mail verification.
// Node core only. Environment: EDGE_KEY (64 hex), MAILBOX_API_KEY, INBOX_KEY, MAILBOX_CERT, MAILBOX_KEY_FILE, MAILBOX_STORE, PUBLIC_HOST, UPSTREAM_PORT (default 3300).
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const net = require("node:net");
const crypto = require("node:crypto");
const env = process.env;
for (const k of ["EDGE_KEY", "MAILBOX_API_KEY", "INBOX_KEY", "MAILBOX_CERT", "MAILBOX_KEY_FILE", "MAILBOX_STORE", "PUBLIC_HOST"]) if (!env[k]) { console.error("uat-edge: missing " + k); process.exit(1); }
if (!/^[0-9a-f]{64}$/.test(env.EDGE_KEY)) { console.error("uat-edge: EDGE_KEY must be 64 hex"); process.exit(1); }
const UP = Number(env.UPSTREAM_PORT || 3300);
const messages = [];
try { for (const l of fs.readFileSync(env.MAILBOX_STORE, "utf8").split("\n").filter(Boolean).slice(-200)) messages.push(JSON.parse(l)); } catch { /* first start */ }
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const sign = (ts, method, url, ip) => crypto.createHmac("sha256", Buffer.from(env.EDGE_KEY, "hex")).update(`${ts}|${method}|${url}|${ip}`).digest("hex");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---- synthetic mailbox
const mailbox = https.createServer({ cert: fs.readFileSync(env.MAILBOX_CERT), key: fs.readFileSync(env.MAILBOX_KEY_FILE) }, (req, res) => {
  const done = (status, body = {}) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
  if (req.method !== "POST" || req.url !== "/send") return done(404);
  if (!same(req.headers.authorization || "", "Bearer " + env.MAILBOX_API_KEY)) return done(401);
  let raw = ""; req.on("data", (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
  req.on("end", () => {
    let m; try { m = JSON.parse(raw); } catch { return done(400); }
    if (m.channel !== "EMAIL" || typeof m.to !== "string" || !/^[^\s@]+@example\.test$/i.test(m.to)) return done(422, { error: "UAT_RECIPIENT_NOT_ALLOWED" });
    const code = String(m.body || "").match(/[0-9]{6}/)?.[0] || "";
    const row = { at: new Date().toISOString(), to: m.to.toLowerCase(), code, reference: String(m.reference || "").slice(0, 40) };
    messages.push(row); if (messages.length > 200) messages.shift();
    fs.appendFileSync(env.MAILBOX_STORE, JSON.stringify(row) + "\n", { mode: 0o600 });
    done(202, { accepted: true });
  });
});
mailbox.listen(3398, "127.0.0.1");

// ---- signing proxy + inbox
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authenticate", "proxy-authorization", "te", "trailer"]);
http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__uat/inbox") {
    if (req.method !== "GET" || !same(url.searchParams.get("k") || "", env.INBOX_KEY)) { res.writeHead(404); return res.end(); }
    const rows = [...messages].reverse().slice(0, 50).map((m) => `<tr><td>${esc(m.at)}</td><td>${esc(m.to)}</td><td><strong>${esc(m.code)}</strong></td></tr>`).join("");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" });
    return res.end(`<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>FindFix N0 UAT inbox</title>
<style>body{font:16px system-ui,sans-serif;margin:24px;color:#14243b}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d9e1eb;padding:8px;text-align:left}th{background:#eaf2ff}strong{font-size:20px;letter-spacing:2px}</style>
<h1>กล่องจดหมายทดสอบ (UAT)</h1><p>รหัสยืนยันที่ระบบสังเคราะห์ส่งให้อีเมล @example.test เท่านั้น ไม่มีการส่งอีเมลจริง รีเฟรชทุก 5 วินาที</p>
<table><tr><th>เวลา (UTC)</th><th>ถึง</th><th>รหัส</th></tr>${rows || "<tr><td colspan=3>ยังไม่มีข้อความ</td></tr>"}</table></html>`);
  }
  const ip = String(req.headers["cf-connecting-ip"] || "");
  if (!net.isIP(ip)) { res.writeHead(400, { "Content-Type": "application/json" }); return res.end('{"error":"CLIENT_ADDRESS_REQUIRED"}'); }
  const headers = {};
  for (const h of ["host", "origin", "content-type", "content-length", "accept", "accept-language", "if-none-match", "user-agent"]) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
  const ts = String(Math.floor(Date.now() / 1000));
  Object.assign(headers, { "x-findfix-client-ip": ip, "x-findfix-edge-ts": ts, "x-findfix-edge-sig": sign(ts, req.method, req.url, ip) });
  const up = http.request({ host: "127.0.0.1", port: UP, method: req.method, path: req.url, headers }, (r) => {
    const out = {}; for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) out[k] = v;
    res.writeHead(r.statusCode, out); r.pipe(res);
  });
  up.on("error", () => { if (!res.headersSent) res.writeHead(502, { "Content-Type": "application/json" }); res.end('{"error":"UPSTREAM_UNAVAILABLE"}'); });
  req.pipe(up);
}).listen(3399, "127.0.0.1", () => console.log(JSON.stringify({ level: "info", msg: "uat-edge listening", proxy: 3399, mailbox: 3398, host: env.PUBLIC_HOST })));
