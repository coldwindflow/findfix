"use strict";
// FINDFIX-UAT-001: development-only Founder Acceptance Center. A separate loopback listener that serves the static pages in acceptance/ and the stored screenshots
// (docs/evidence/ui-001). It is NOT part of the application, is not under public/, never signs anyone in and holds no secrets other than the documented synthetic demo password.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };
const CSP = "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function assertDevelopmentOnly(env = process.env) {
  if (!["development", "test"].includes(env.NODE_ENV || "development")) throw new Error("The acceptance center runs in local development/test only");
  if ((env.HOST || "127.0.0.1") !== "127.0.0.1") throw new Error("The acceptance center must bind to loopback");
}
// Maps a URL path to a file under one of two fixed roots; anything else is not served.
function resolve(urlPath, root = ROOT) {
  let p;
  try { p = decodeURIComponent(urlPath.split("?")[0]); } catch { return null; }
  if (p.includes("\0") || p.includes("\\") || p.split("/").some((s) => s === ".." || s.startsWith("."))) return null;
  const evidence = p.startsWith("/evidence/");
  const base = path.join(root, evidence ? "docs/evidence/ui-001" : "acceptance");
  const file = path.join(base, evidence ? p.slice("/evidence/".length) : p === "/" ? "index.html" : p.slice(1));
  if (!file.startsWith(base + path.sep)) return null;
  const type = TYPES[path.extname(file)];
  if (!type || (evidence && path.extname(file) !== ".png")) return null;
  return { file, type };
}
function createCenter({ root = ROOT } = {}) {
  return http.createServer((req, res) => {
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": CSP, "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
    if (!["GET", "HEAD"].includes(req.method)) { res.writeHead(405, { ...headers, Allow: "GET, HEAD" }); return res.end(); }
    const hit = resolve(req.url, root);
    if (!hit || !fs.existsSync(hit.file) || !fs.statSync(hit.file).isFile()) { res.writeHead(404, { ...headers, "Content-Type": "text/plain; charset=utf-8" }); return res.end("Not found"); }
    res.writeHead(200, { ...headers, "Content-Type": hit.type });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(hit.file).pipe(res);
  });
}
function start(port = Number(process.env.UAT_CENTER_PORT || 3290)) {
  assertDevelopmentOnly();
  const server = createCenter();
  return new Promise((ok, fail) => { server.once("error", fail); server.listen(port, "127.0.0.1", () => ok(server)); });
}
module.exports = { assertDevelopmentOnly, resolve, createCenter, start };
if (require.main === module) start().then(() => console.log(`Acceptance center: http://127.0.0.1:${process.env.UAT_CENTER_PORT || 3290}/`)).catch((e) => { console.error(e.message); process.exit(1); });
