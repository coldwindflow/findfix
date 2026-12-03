"use strict";
// RC-002 review F1: in restricted (staging) mode every request that did not come straight from this host must carry a valid Cloudflare Access token.
// Verification: RS256 signature against the team's published keys (<team>/cdn-cgi/access/certs), iss = team domain, aud contains the application AUD tag,
// exp/nbf valid (60 s clock skew). Keys are cached for 10 minutes and refetched (at most every 30 s) when a token names an unknown key id.
// Fail closed: no keys, unknown key, any parse or verification error = refused. Tests inject keys through `getKeys`.
const crypto = require("node:crypto");
const SKEW = 60;
const b64json = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
function keyStore(team, fetchImpl = fetch) {
  let keys = new Map(), loadedAt = 0, lastTry = 0;
  async function load() {
    lastTry = Date.now();
    const r = await fetchImpl(`${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error("ACCESS_KEYS_UNAVAILABLE");
    const body = await r.json();
    const next = new Map();
    for (const jwk of body.keys || []) if (jwk.kty === "RSA" && jwk.kid) next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: "jwk" }));
    if (!next.size) throw new Error("ACCESS_KEYS_UNAVAILABLE");
    keys = next; loadedAt = Date.now();
  }
  // Review N2: one shared in-flight load, and at most one fetch attempt every 5 s (first load, refresh and unknown key ids alike).
  let inflight = null;
  return async (kid) => {
    const due = !loadedAt || Date.now() - loadedAt > 600e3 || !keys.has(kid);
    if (due && (inflight || Date.now() - lastTry > 5e3)) {
      inflight ||= load().catch(() => {}).finally(() => { inflight = null; });
      await inflight;
    }
    return keys.get(kid) || null;
  };
}
function verifier({ team, aud, getKeys, now = () => Date.now() }) {
  const keyFor = getKeys || keyStore(team);
  return async function verify(token) {
    try {
      if (typeof token !== "string" || token.length > 8192) return false;
      const parts = token.split(".");
      if (parts.length !== 3) return false;
      const header = b64json(parts[0]), claims = b64json(parts[1]);
      if (header.alg !== "RS256" || typeof header.kid !== "string") return false;
      const key = await keyFor(header.kid);
      if (!key) return false;
      if (!crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"))) return false;
      const t = Math.floor(now() / 1000);
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (claims.iss !== team || !audiences.includes(aud)) return false;
      if (!Number.isFinite(claims.exp) || claims.exp + SKEW < t) return false;
      if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf - SKEW > t)) return false;
      return true;
    } catch {
      return false;
    }
  };
}
module.exports = { verifier, keyStore };
