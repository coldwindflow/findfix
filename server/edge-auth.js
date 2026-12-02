"use strict";
// Authenticated trusted-ingress contract between the website edge (Cloudflare Worker / Pages function) and the N0 origin.
// The edge forwards the visitor address it observed (CF-Connecting-IP at the edge) in X-FindFix-Client-IP and signs it:
//   X-FindFix-Edge-Ts:  unix seconds          X-FindFix-Edge-Sig: hex HMAC-SHA256(N0_EDGE_KEY, `${ts}|${METHOD}|${path+query}|${clientIp}`)
// The origin accepts the address only with a valid signature no older than 60 s; otherwise the request is refused (401 EDGE_AUTH_REQUIRED) BEFORE any route runs.
// So a direct request to the origin, or a request with forged X-Forwarded-For / CF-Connecting-IP / X-FindFix-Client-IP headers, can neither reach the API nor choose its rate-limit
// bucket. No address range is trusted: knowledge of the key is the only trust. The key is shared only with the edge (secret store), never with the browser.
const crypto = require("node:crypto");
const net = require("node:net");
const WINDOW = 60;
function edgeSignature(key, ts, method, url, ip) { return crypto.createHmac("sha256", Buffer.from(key, "hex")).update(`${ts}|${method}|${url}|${ip}`).digest("hex"); }
function edgeAuth(key, now = () => Date.now()) {
  return (req, res, next) => {
    const ip = req.get("x-findfix-client-ip") || "", ts = req.get("x-findfix-edge-ts") || "", sig = req.get("x-findfix-edge-sig") || "";
    const t = /^\d{10}$/.test(ts) ? Number(ts) : NaN;
    const ok = net.isIP(ip) && Math.abs(now() / 1000 - t) <= WINDOW && /^[a-f0-9]{64}$/.test(sig)
      && crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(edgeSignature(key, ts, req.method, req.originalUrl, ip), "hex"));
    if (!ok) return res.status(401).json({ error: "EDGE_AUTH_REQUIRED", request_id: res.locals.requestId });
    req.n0ClientIp = ip;
    next();
  };
}
module.exports = { edgeAuth, edgeSignature, WINDOW };
