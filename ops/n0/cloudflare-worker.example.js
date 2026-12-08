// Proposal only. Worker "findfix-n0-edge", route register.findfix.net/*. Secrets: N0_EDGE_KEY (64 hex, same as the origin), ORIGIN (the tunnel hostname, e.g. https://n0-origin.findfix.net).
// It forwards ONLY the page allowlist and the three API routes, drops every client-supplied identity header and signs the visitor address (server/edge-auth.js contract).
const PAGE = new Set(["/", "/join.html", "/n0-register.js", "/n0-register.css", "/styles.css", "/assets/findfix-logo.jpeg", "/assets/visual-hero-customer-home-480.webp", "/assets/visual-hero-customer-home-768.webp",
  "/assets/visual-hero-customer-home-1200.webp", "/assets/visual-business-team-240.webp", "/assets/visual-marketplace-discovery-480.webp", "/assets/visual-marketplace-discovery-768.webp", "/assets/visual-state-booking-success-240.webp"]);
const API = new Set(["GET /api/public/waitlist/config", "POST /api/public/waitlist", "POST /api/public/waitlist/manage"]);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowed = ((request.method === "GET" || request.method === "HEAD") && PAGE.has(url.pathname)) || API.has(request.method + " " + url.pathname);
    if (!allowed) return new Response("Not found", { status: 404 });
    const ip = request.headers.get("CF-Connecting-IP") || "";
    const ts = String(Math.floor(Date.now() / 1000));
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(env.N0_EDGE_KEY.match(/../g).map((h) => parseInt(h, 16))), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}|${request.method}|${url.pathname}${url.search}|${ip}`)));
    const headers = new Headers();
    for (const h of ["content-type", "accept", "accept-language", "if-none-match"]) if (request.headers.has(h)) headers.set(h, request.headers.get(h));
    headers.set("Origin", url.origin); // Host is rewritten by the tunnel (httpHostHeader) so the origin sees the public host
    headers.set("X-FindFix-Client-IP", ip); headers.set("X-FindFix-Edge-Ts", ts); headers.set("X-FindFix-Edge-Sig", sig);
    return fetch(env.ORIGIN + url.pathname + url.search, { method: request.method, headers, body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body });
  },
};
