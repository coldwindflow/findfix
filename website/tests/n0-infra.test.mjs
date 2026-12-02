// N0 infrastructure code (not deployed): the 3-route proxy in the site Worker and the e-mail OTP gateway. Stubs only: no network,
// no provider, no real message. Proves: proxy OFF = live behaviour unchanged; proxy ON forwards exactly three routes and nothing else;
// the gateway can send only the exact OTP template, refuses everything else, and never echoes the recipient or the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import site, { proxyN0, ROUTES, edgeSignature } from '../workers/site/index.js';
import { createHmac } from 'node:crypto';
import { handle, safeEqual, SUBJECT, PROVIDERS } from '../workers/otp-gateway/index.js';
import { publicApiAllowlist } from '../src/config/integration.mjs';

const ASSETS = { fetch: async (r) => new Response(`asset:${new URL(r.url).pathname}`, { status: new URL(r.url).pathname.startsWith('/api/') ? 404 : 200 }) };
const req = (path, init = {}) => new Request('https://findfix.net' + path, { headers: { 'CF-Connecting-IP': '203.0.113.9', ...(init.headers ?? {}) }, ...init, headers: { 'CF-Connecting-IP': '203.0.113.9', ...(init.headers ?? {}) } });
const EDGE_KEY = 'ab'.repeat(32);
const ON = { ASSETS, N0_UPSTREAM: 'https://n0-origin.findfix.net', N0_ENABLED: 'true', N0_EDGE_KEY: EDGE_KEY };
// Core c01defd server/edge-auth.js edgeSignature, re-stated with node:crypto (the integration run proves it against the real origin)
const coreSig = (key, ts, method, url, ip) => createHmac('sha256', Buffer.from(key, 'hex')).update(`${ts}|${method}|${url}|${ip}`).digest('hex');
const json = { 'Content-Type': 'application/json' };

test('site Worker: route list equals the website allowlist (one source of truth)', () => {
  assert.deepEqual([...ROUTES].map(([p, m]) => [m, p]).sort(), [...publicApiAllowlist].sort());
});

test('site Worker: with the proxy OFF every /api path falls through to the assets (live behaviour unchanged)', async () => {
  for (const env of [{ ASSETS }, { ASSETS, N0_UPSTREAM: 'https://n0-origin.findfix.net' }, { ASSETS, N0_ENABLED: 'true' }, { ASSETS, N0_UPSTREAM: 'https://n0-origin.findfix.net', N0_ENABLED: 'false' }]) {
    for (const [m, p] of publicApiAllowlist) { const r = await site.fetch(req(p, { method: m, headers: json, body: m === 'POST' ? '{}' : undefined }), env); assert.equal(r.status, 404); assert.match(await r.text(), /^asset:/); }
  }
  assert.equal((await site.fetch(req('/register'), { ASSETS })).status, 200);
});

test('site Worker: http → https keeps path and query', async () => {
  const r = await site.fetch(new Request('http://findfix.net/about?x=1', { redirect: 'manual' }), { ASSETS });
  assert.equal(r.status, 301); assert.equal(r.headers.get('location'), 'https://findfix.net/about?x=1');
});

test('site Worker: proxy ON forwards exactly the three routes with a controlled header set', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push({ url, init }); return new Response('{"challenge_id":"x"}', { status: 202, headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'evil=1', 'X-Request-Id': 'abc', Server: 'edge', 'Retry-After': '30' } }); };
  const r = await proxyN0(req('/api/public/waitlist', { method: 'POST', headers: { ...json, Cookie: 'a=b', Authorization: 'Bearer secret', 'X-Forwarded-For': '6.6.6.6', Host: 'evil.example', 'X-FindFix-Client-IP': '6.6.6.6', 'X-FindFix-Edge-Ts': '1', 'X-FindFix-Edge-Sig': 'f'.repeat(64) }, body: '{"kind":"TECHNICIAN"}' }), ON, f);
  assert.equal(r.status, 202);
  assert.equal(r.headers.get('set-cookie'), null); assert.equal(r.headers.get('server'), null);
  assert.equal(r.headers.get('x-request-id'), 'abc'); assert.equal(r.headers.get('retry-after'), '30'); assert.equal(r.headers.get('cache-control'), 'no-store');
  const { url, init } = seen[0];
  assert.equal(url, 'https://n0-origin.findfix.net/api/public/waitlist'); assert.equal(init.method, 'POST');
  assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Content-Type', 'Origin', 'X-FindFix-Client-IP', 'X-FindFix-Edge-Sig', 'X-FindFix-Edge-Ts']);
  assert.equal(init.headers.Origin, 'https://findfix.net');
  assert.equal(init.headers['X-FindFix-Client-IP'], '203.0.113.9', 'the signed address is CF-Connecting-IP, never a browser-supplied value');
  assert.ok(Math.abs(Number(init.headers['X-FindFix-Edge-Ts']) - Date.now() / 1000) < 5, 'fresh timestamp, not the forged one');
  assert.equal(init.headers['X-FindFix-Edge-Sig'], coreSig(EDGE_KEY, init.headers['X-FindFix-Edge-Ts'], 'POST', '/api/public/waitlist', '203.0.113.9'), 'signature equals the Core formula');
  const g = await proxyN0(req('/api/public/waitlist/config'), ON, f); assert.equal(g.status, 202); assert.equal(seen[1].init.method, 'GET');
  assert.equal(seen[1].init.body, undefined);
});

test('site Worker: proxy ON still refuses everything outside the allowlist', async () => {
  let calls = 0; const f = async () => { calls++; return new Response('x'); };
  for (const [m, p] of [['GET', '/api/health'], ['POST', '/api/platform/login'], ['GET', '/api/public/founding'], ['GET', '/api/public/waitlist'], ['POST', '/api/public/waitlist/config'], ['PUT', '/api/public/waitlist'], ['DELETE', '/api/public/waitlist/manage'], ['GET', '/api/public/waitlist/config?x=1'], ['GET', '/api/public/waitlist/config/'], ['GET', '/api/public/waitlist/../health'], ['GET', '/app.html'], ['GET', '/healthz']]) {
    const q = () => new Request('https://findfix.net' + p, { method: m, headers: { 'CF-Connecting-IP': '1.2.3.4', ...json }, body: ['POST', 'PUT'].includes(m) ? '{}' : undefined });
    assert.equal(await proxyN0(q(), ON, f), null, `${m} ${p} must not be proxied`);
    if (p.startsWith('/api/')) assert.equal((await site.fetch(q(), { ...ON })).status, 404, `${m} ${p}`); // answered by the assets (the real build has no such file)
  }
  assert.equal(await proxyN0(req('/api/health'), ON, f), null); assert.equal(calls, 0, 'no upstream call for non-allowlisted requests');
});

test('site Worker: edge signature matches the Core reference for every route; no key → nothing forwarded', async () => {
  for (const [m, p] of publicApiAllowlist) assert.equal(await edgeSignature(EDGE_KEY, '1767225600', m, p, '2001:db8::7'), coreSig(EDGE_KEY, '1767225600', m, p, '2001:db8::7'), `${m} ${p}`);
  let calls = 0; const f0 = async () => { calls++; return new Response('{}'); };
  for (const bad of [undefined, '', 'short', 'g'.repeat(64)]) assert.equal((await proxyN0(req('/api/public/waitlist/config'), { ...ON, N0_EDGE_KEY: bad }, f0)).status, 503, String(bad));
  assert.equal(calls, 0, 'an unsigned request is never sent');
});

test('site Worker: proxy ON fails closed (payload, type, client address, upstream)', async () => {
  const f = async () => new Response('{}');
  assert.equal((await proxyN0(req('/api/public/waitlist', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' }), ON, f)).status, 415);
  assert.equal((await proxyN0(req('/api/public/waitlist', { method: 'POST', headers: json, body: 'x'.repeat(16 * 1024 + 1) }), ON, f)).status, 413);
  const noIp = new Request('https://findfix.net/api/public/waitlist/config'); assert.equal((await proxyN0(noIp, ON, f)).status, 503);
  for (const bad of ['http://n0.example', 'https://u:p@n0.example', 'https://n0.example/path', 'not a url']) assert.equal((await proxyN0(req('/api/public/waitlist/config'), { ...ON, N0_UPSTREAM: bad }, f)).status, 503, bad);
  assert.equal((await proxyN0(req('/api/public/waitlist/config'), ON, async () => { throw new Error('boom'); })).status, 502);
  const r = await proxyN0(req('/api/public/waitlist/config'), { ...ON, ACCESS_CLIENT_ID: 'id', ACCESS_CLIENT_SECRET: 'sec' }, async (u, i) => { assert.equal(i.headers['CF-Access-Client-Id'], 'id'); return new Response('{}'); });
  assert.equal(r.status, 200);
});

// ---- OTP gateway -------------------------------------------------------------------------------------------------------------
const KEY = 'k'.repeat(32), REF = '123e4567-e89b-42d3-a456-426614174000';
const ENV = { GATEWAY_KEY: KEY, PROVIDER_KEY: 'p'.repeat(24), PROVIDER: 'brevo', FROM_EMAIL: 'no-reply@mail.findfix.net', FROM_NAME: 'FindFix' };
const BODY = 'รหัสยืนยันของคุณคือ 482913\nใช้ได้ภายใน 10 นาที และใช้ได้ครั้งเดียว\nกรุณาอย่าบอกรหัสนี้กับผู้อื่น หากคุณไม่ได้ขอรหัสนี้ ไม่ต้องดำเนินการใดๆ';
const msg = (o = {}) => ({ channel: 'EMAIL', to: 'somchai@example.test', subject: SUBJECT, body: BODY, reference: REF, ...o });
const call = (env, m, { key = KEY, idem = REF, method = 'POST', path = '/send' } = {}, f) => handle(new Request('https://otp.findfix.net' + path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': idem }, body: method === 'POST' ? JSON.stringify(m) : undefined }), env, f);

test('OTP gateway: sends exactly the Core template through the selected provider (brevo and resend request shapes)', async () => {
  const seen = []; const ok = async (u, i) => { seen.push({ u, i }); return new Response('{}', { status: u.includes('brevo') ? 201 : 200 }); };
  let r = await call(ENV, msg(), {}, ok); assert.equal(r.status, 202); assert.deepEqual(await r.json(), { accepted: true });
  assert.equal(seen[0].u, 'https://api.brevo.com/v3/smtp/email'); assert.equal(seen[0].i.headers['api-key'], ENV.PROVIDER_KEY);
  const b = JSON.parse(seen[0].i.body); assert.deepEqual(b.to, [{ email: 'somchai@example.test' }]); assert.equal(b.sender.email, ENV.FROM_EMAIL); assert.equal(b.textContent, BODY);
  r = await call({ ...ENV, PROVIDER: 'resend' }, msg(), {}, ok); assert.equal(r.status, 202);
  assert.equal(seen[1].u, 'https://api.resend.com/emails'); assert.equal(seen[1].i.headers['Idempotency-Key'], REF); assert.equal(JSON.parse(seen[1].i.body).from, 'FindFix <no-reply@mail.findfix.net>');
});

test('OTP gateway: authentication, template and routing are strict', async () => {
  let calls = 0; const f = async () => { calls++; return new Response('{}', { status: 201 }); };
  assert.equal((await call(ENV, msg(), { key: 'wrong' }, f)).status, 401);
  assert.equal((await call(ENV, msg(), { key: '' }, f)).status, 401);
  for (const bad of [msg({ subject: 'Win a prize' }), msg({ body: 'Click http://evil.example to verify' }), msg({ body: BODY + '\nhttp://evil.example' }), msg({ to: 'a@b.co, c@d.co' }), msg({ to: 'a@b' }), msg({ channel: 'SMS' }), msg({ reference: 'not-a-uuid' }), msg({ to: 'x'.repeat(250) + '@b.co' })]) assert.equal((await call(ENV, bad, {}, f)).status, 400, JSON.stringify(bad).slice(0, 80));
  assert.equal((await call(ENV, msg(), { idem: '123e4567-e89b-42d3-a456-426614174999' }, f)).status, 400, 'Idempotency-Key must equal reference');
  assert.equal((await call(ENV, null, { method: 'GET' }, f)).status, 404); assert.equal((await call(ENV, msg(), { path: '/other' }, f)).status, 404); assert.equal((await call(ENV, msg(), { path: '/send?x=1' }, f)).status, 404);
  for (const env of [{ ...ENV, GATEWAY_KEY: 'short' }, { ...ENV, PROVIDER: '' }, { ...ENV, FROM_EMAIL: '' }, { ...ENV, PROVIDER_KEY: '' }, {}]) assert.equal((await call(env, msg(), {}, f)).status, 503);
  assert.equal(calls, 0, 'no provider call for any refused request');
});

test('OTP gateway: provider failure/timeout → 502 (Core then answers OTP_DELIVERY_FAILED and saves nothing); no recipient or code in any response', async () => {
  const bodies = [];
  for (const f of [async () => new Response('{}', { status: 429 }), async () => new Response('{}', { status: 500 }), async () => { throw new Error('timeout'); }]) {
    const r = await call(ENV, msg(), {}, f); assert.equal(r.status, 502); bodies.push(await r.text());
  }
  bodies.push(await (await call(ENV, msg(), {}, async () => new Response('{}', { status: 201 }))).text(), await (await call(ENV, msg({ subject: 'x' }), {})).text());
  for (const b of bodies) { assert.ok(!b.includes('somchai') && !b.includes('482913') && !b.includes(KEY) && !b.includes(ENV.PROVIDER_KEY), b); }
  assert.ok(await safeEqual('abc', 'abc')); assert.ok(!(await safeEqual('abc', 'abd'))); assert.deepEqual(Object.keys(PROVIDERS).sort(), ['brevo', 'resend']);
});

// ---- performance evidence conversion (isolated-runner reports → gate evidence) ------------------------------------------------
import { evidenceFromReports } from '../scripts/perf-evidence-from-reports.mjs';
import { perfEvidenceProblem } from '../scripts/release.mjs';
const report = (perf, tbt) => ({ requestedUrl: 'https://findfix.net/', finalDisplayedUrl: 'https://findfix.net/', fetchTime: '2026-12-02T08:00:00Z', lighthouseVersion: '13.6.0',
  environment: { hostUserAgent: 'Mozilla/5.0 HeadlessChrome/150.0.0.0' }, configSettings: { formFactor: 'mobile', throttlingMethod: 'simulate', screenEmulation: { mobile: true } },
  categories: { performance: { score: perf / 100 } }, audits: { 'total-blocking-time': { numericValue: tbt }, 'largest-contentful-paint': { numericValue: 1800 }, 'cumulative-layout-shift': { numericValue: 0.0123 } } });
test('performance evidence: raw isolated reports convert faithfully; thresholds are not softened', () => {
  const good = evidenceFromReports([report(96, 120), report(95, 150), report(97, 90)], 'github-actions-hosted');
  assert.equal(good.runs[0].perf, 96); assert.equal(good.runs[0].lighthouseVersion, '13.6.0'); assert.match(good.runs[0].chromium, /HeadlessChrome/); assert.equal(good.runs[0].emulatedFormFactor, 'mobile');
  assert.equal(perfEvidenceProblem(good), null);
  const bad = evidenceFromReports([report(66, 6300), report(67, 5900), report(65, 7000)], 'github-actions-hosted');
  assert.match(perfEvidenceProblem(bad), /not met/, 'a failing measurement stays a failure');
  assert.match(perfEvidenceProblem(evidenceFromReports([report(96, 120), report(95, 150), report(97, 90)], 'dev-machine')), /isolated/, 'a development machine is never accepted');
});

// ---- guarded production deploy ------------------------------------------------------------------------------------------------
import { deployProblems } from '../scripts/deploy-site.mjs';
test('deploy guard: only a clean, current informational production build may go to findfix.net', () => {
  const ok = { profile: 'informational', candidate: false, site: 'https://findfix.net', commit: 'abc1234' };
  assert.deepEqual(deployProblems(ok, 'abc1234', false), []);
  assert.match(deployProblems(null, 'abc1234', false)[0], /missing/);
  assert.match(deployProblems({ ...ok, profile: 'n0' }, 'abc1234', false)[0], /only the informational profile/);
  assert.match(deployProblems({ ...ok, profile: 'full' }, 'abc1234', false)[0], /only the informational profile/);
  assert.ok(deployProblems({ ...ok, candidate: true }, 'abc1234', false).some((x) => /CANDIDATE/.test(x)));
  assert.ok(deployProblems({ ...ok, site: 'https://staging.example.net' }, 'abc1234', false).some((x) => /expected/.test(x)));
  assert.ok(deployProblems(ok, 'def5678', false).some((x) => /rebuild/.test(x)));
  assert.ok(deployProblems(ok, 'abc1234', true).some((x) => /uncommitted/.test(x)));
});

test('deploy guard (N0): only an n0 build, a production https upstream, and an installed edge key', () => {
  const n0b = { profile: 'n0', candidate: false, site: 'https://findfix.net', commit: 'abc1234' };
  const good = { upstream: 'https://n0-origin.findfix.net', secrets: ['N0_EDGE_KEY', 'ACCESS_CLIENT_ID'] };
  assert.deepEqual(deployProblems(n0b, 'abc1234', false, undefined, good), []);
  assert.match(deployProblems(n0b, 'abc1234', false)[0], /only the informational profile/, 'an n0 build never goes out without --n0');
  assert.ok(deployProblems({ ...n0b, profile: 'informational' }, 'abc1234', false, undefined, good).some((x) => /n0-profile build/.test(x)));
  for (const upstream of [undefined, 'http://n0-origin.findfix.net', 'https://n0-origin.findfix.net/api', 'https://findfix.net', 'https://n0-staging-origin.findfix.net', 'https://u:p@n0-origin.findfix.net'])
    assert.ok(deployProblems(n0b, 'abc1234', false, undefined, { ...good, upstream }).some((x) => /--upstream/.test(x)), String(upstream));
  assert.ok(deployProblems(n0b, 'abc1234', false, undefined, { ...good, secrets: [] }).some((x) => /N0_EDGE_KEY/.test(x)));
  assert.ok(deployProblems({ ...n0b, candidate: true }, 'abc1234', false, undefined, good).some((x) => /CANDIDATE/.test(x)));
});

// FINDFIX-WEB-INFRA-001: staging edge gate and secret helpers (no deployment, no network).
test('staging Worker: closed without the gate secret; Basic auth required; https first; noindex on every response; credentials never forwarded', async () => {
  const { default: staging, authorized } = await import('../workers/site/staging.js');
  const sreq = (path, h = {}, scheme = 'https') => new Request(`${scheme}://staging.findfix.net${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.9', ...h } });
  const PAIR = 'findfix-staging:' + 'x'.repeat(32);
  const basic = (s) => ({ Authorization: 'Basic ' + btoa(s) });
  for (const bad of [undefined, '', 'short:pw', 'no-colon-but-long-enough-value']) assert.equal((await staging.fetch(sreq('/'), { ASSETS, STAGING_BASIC_AUTH: bad })).status, 503, String(bad));
  const http = await staging.fetch(sreq('/', basic(PAIR), 'http'), { ASSETS, STAGING_BASIC_AUTH: PAIR });
  assert.equal(http.status, 301); assert.equal(http.headers.get('location'), 'https://staging.findfix.net/');
  for (const h of [{}, basic(PAIR + 'y'), basic('findfix-staging:wrong'), { Authorization: 'Basic %%%' }, { Authorization: 'Bearer ' + PAIR }]) {
    const r = await staging.fetch(sreq('/', h), { ASSETS, STAGING_BASIC_AUTH: PAIR });
    assert.equal(r.status, 401); assert.match(r.headers.get('www-authenticate'), /Basic/); assert.match(r.headers.get('x-robots-tag'), /noindex/);
  }
  const okr = await staging.fetch(sreq('/', basic(PAIR)), { ASSETS, STAGING_BASIC_AUTH: PAIR });
  assert.equal(okr.status, 200); assert.match(okr.headers.get('x-robots-tag'), /noindex/); assert.match(okr.headers.get('cache-control'), /no-store/);
  let init; const env = { ...ON, ASSETS, STAGING_BASIC_AUTH: PAIR, N0_UPSTREAM: 'https://n0-staging-origin.findfix.net' };
  const orig = globalThis.fetch; globalThis.fetch = async (u, i) => { init = i; return new Response('{}', { headers: json }); };
  try { await staging.fetch(sreq('/api/public/waitlist/config', basic(PAIR)), env); } finally { globalThis.fetch = orig; }
  assert.ok(init && !Object.keys(init.headers).some((k) => /authorization/i.test(k)), 'the staging Basic credentials are never sent to the origin');
  assert.equal(authorized(sreq('/', basic(PAIR)), PAIR), true);
});

test('secret helpers: edge key has the exact format the Worker and origin require; fingerprints never reveal the secret', async () => {
  const { newEdgeKey, newBasicAuth, fingerprint } = await import('../scripts/n0-secrets.mjs');
  const k = newEdgeKey(); assert.match(k, /^[0-9a-f]{64}$/); assert.notEqual(k, newEdgeKey());
  const b = newBasicAuth(); assert.ok(b.startsWith('findfix-staging:') && b.length >= 40);
  assert.equal(fingerprint(k).length, 12); assert.ok(!k.includes(fingerprint(k)));
});
