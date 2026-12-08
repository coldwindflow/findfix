"use strict";
// SYS-03: the pre-registration page served by the N0 edge itself, so one small process (behind the Cloudflare route) is the whole public surface.
// An exact allowlist, read once at start-up into memory: there is no directory serving, no path joining with request data and no way to reach any other file.
// GET/HEAD only. The page is the same public/join.* that the Core application serves; the API stays the three approved routes.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.join(__dirname, "..");
// [public path, file, long-lived?]  Assets carry no secrets and change only with a release.
const FILES = [
  // FF-V5-01: the pre-registration page lives in public/n0-register.* (the Core app's /join.html is now the shop and partner sign-up page).
  ["/join.html", "public/n0-register.html", false], ["/n0-register.js", "public/n0-register.js", false], ["/n0-register.css", "public/n0-register.css", false], ["/styles.css", "public/styles.css", false],
  ["/assets/findfix-logo.jpeg", "assets/findfix-logo.jpeg", true],
  ["/assets/visual-hero-customer-home-480.webp", "assets/visual-hero-customer-home-480.webp", true],
  ["/assets/visual-hero-customer-home-768.webp", "assets/visual-hero-customer-home-768.webp", true],
  ["/assets/visual-hero-customer-home-1200.webp", "assets/visual-hero-customer-home-1200.webp", true],
  ["/assets/visual-business-team-240.webp", "assets/visual-business-team-240.webp", true],
  ["/assets/visual-marketplace-discovery-480.webp", "assets/visual-marketplace-discovery-480.webp", true],
  ["/assets/visual-marketplace-discovery-768.webp", "assets/visual-marketplace-discovery-768.webp", true],
  ["/assets/visual-state-booking-success-240.webp", "assets/visual-state-booking-success-240.webp", true],
];
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".jpeg": "image/jpeg", ".webp": "image/webp" };
// The page loads the Turnstile widget from Cloudflare only (script + frame); everything else is same-origin. No inline script or style.
const PAGE_CSP = "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function loadSite() {
  const map = new Map();
  for (const [url, file, long] of FILES) {
    const body = fs.readFileSync(path.join(ROOT, file));
    map.set(url, { body, type: TYPES[path.extname(file)], etag: '"' + crypto.createHash("sha256").update(body).digest("hex").slice(0, 32) + '"', long, page: url === "/join.html" });
  }
  map.set("/", map.get("/join.html"));
  return map;
}
function siteHandler() {
  const site = loadSite();
  return function serve(req, res, next) {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const entry = site.get(req.path);
    if (!entry) return next();
    res.set({
      "Content-Type": entry.type, ETag: entry.etag, "Cache-Control": entry.long ? "public, max-age=3600" : "no-cache",
      "Content-Security-Policy": PAGE_CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    if (req.headers["if-none-match"] === entry.etag) return res.status(304).end();
    res.status(200).send(req.method === "HEAD" ? undefined : entry.body);
  };
}
module.exports = { siteHandler, SITE_PATHS: FILES.map(([url]) => url).concat("/") };
