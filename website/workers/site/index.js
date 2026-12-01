// findfix.net edge (Cloudflare Worker with static assets).
//  1. http → https (301), path and query kept.
//  2. N0 pre-registration proxy — OFF by default. Forwards EXACTLY three public routes to the N0 edge (Core server/n0.js) and
//     nothing else; every other /api/* path falls through to the static assets (404), exactly as on the live informational site.
//     Enabled only when BOTH N0_UPSTREAM (https origin of the N0 edge, e.g. a dedicated Cloudflare Tunnel hostname whose ingress
//     sets httpHostHeader to findfix.net) and N0_ENABLED="true" are configured — a deliberate, separate deployment step that
//     requires the N0 release profile and Founder authorization (docs/N0_RUNBOOK.md). Nothing here stores or logs request data.
//  3. Everything else: the production build in ../../dist.
export const ROUTES = new Map([['/api/public/waitlist/config', 'GET'], ['/api/public/waitlist', 'POST'], ['/api/public/waitlist/manage', 'POST']]);
const MAX_BODY = 16 * 1024; // same as the N0 edge
const UPSTREAM_TIMEOUT_MS = 15000;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/** Returns a Response for an allowlisted, enabled N0 route, or null to fall through to the static assets. */
export async function proxyN0(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  const method = ROUTES.get(url.pathname);
  if (!method || request.method !== method || url.search) return null;
  if (!env.N0_UPSTREAM || env.N0_ENABLED !== 'true') return null;
  let upstream;
  try { upstream = new URL(env.N0_UPSTREAM); } catch { return json(503, { error: 'UPSTREAM_NOT_CONFIGURED' }); }
  if (upstream.protocol !== 'https:' || upstream.pathname !== '/' || upstream.search || upstream.username) return json(503, { error: 'UPSTREAM_NOT_CONFIGURED' });
  const client = request.headers.get('CF-Connecting-IP');
  if (!client) return json(503, { error: 'CLIENT_ADDRESS_UNAVAILABLE' }); // fail closed: never let all visitors share one rate-limit bucket
  const headers = { Accept: 'application/json', Origin: env.SITE_ORIGIN || 'https://findfix.net', 'X-Forwarded-For': client, 'X-Forwarded-Proto': 'https' };
  let body;
  if (method === 'POST') {
    if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) return json(415, { error: 'UNSUPPORTED_MEDIA_TYPE' });
    if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY) return json(413, { error: 'PAYLOAD_TOO_LARGE' });
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY) return json(413, { error: 'PAYLOAD_TOO_LARGE' });
    headers['Content-Type'] = 'application/json';
  }
  if (env.ACCESS_CLIENT_ID && env.ACCESS_CLIENT_SECRET) { headers['CF-Access-Client-Id'] = env.ACCESS_CLIENT_ID; headers['CF-Access-Client-Secret'] = env.ACCESS_CLIENT_SECRET; }
  let r;
  try { r = await fetchImpl(`${upstream.origin}${url.pathname}`, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }); } catch { return json(502, { error: 'UPSTREAM_UNAVAILABLE' }); }
  const out = new Headers({ 'Cache-Control': 'no-store' });
  for (const h of ['content-type', 'retry-after', 'x-request-id']) if (r.headers.get(h)) out.set(h, r.headers.get(h)); // nothing else (no cookies, no server headers) is passed back
  return new Response(r.body, { status: r.status, headers: out });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:') { url.protocol = 'https:'; return Response.redirect(url.toString(), 301); }
    const proxied = await proxyN0(request, env);
    if (proxied) return proxied;
    return env.ASSETS.fetch(request);
  },
};
