// Staging wrapper for the findfix.net edge (wrangler.staging.toml → staging.findfix.net). Production never uses this file.
// The staging build is a preview build (draft legal pages visible, staging Turnstile widget, synthetic data only), so the whole host is
// closed behind HTTP Basic authentication (secret STAGING_BASIC_AUTH = "user:password"). No secret → nothing is served (fail closed).
// Every response is noindex and uncached. The Basic credentials are never forwarded to the N0 origin (index.js builds the upstream
// header set from scratch).
import site from './index.js';

const NOINDEX = { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' };
function equal(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
export function authorized(request, want) {
  const got = request.headers.get('Authorization') || '';
  if (!got.startsWith('Basic ')) return false;
  let decoded; try { decoded = atob(got.slice(6)); } catch { return false; }
  return equal(decoded, want);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === 'http:') { url.protocol = 'https:'; return Response.redirect(url.toString(), 301); } // before any credential is asked for
    const want = env.STAGING_BASIC_AUTH;
    if (!want || want.length < 20 || !want.includes(':')) return new Response('staging gate not configured', { status: 503, headers: NOINDEX });
    if (!authorized(request, want)) return new Response('authentication required', { status: 401, headers: { ...NOINDEX, 'WWW-Authenticate': 'Basic realm="FindFix staging", charset="UTF-8"' } });
    const res = await site.fetch(request, env, ctx);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(NOINDEX)) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};
