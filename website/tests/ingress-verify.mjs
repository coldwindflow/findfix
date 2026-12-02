// Real Cloudflare ingress verification (FINDFIX-WEB-INFRA-001) — runs against a DEPLOYED edge over the public Internet, synthetic only.
//   node tests/ingress-verify.mjs https://staging.findfix.net --expect open  [--origin https://<origin hostname>]
//   node tests/ingress-verify.mjs https://findfix.net --expect closed        (production today: the proxy must be OFF)
// For staging the Basic-auth pair is read from %USERPROFILE%/.findfix/staging-basic-auth (never printed).
// It sends no personal data: the only POSTs are rejected before storage (wrong content type; missing Turnstile token, RFC 2606 address).
import { existsSync, readFileSync } from 'node:fs';
import { files } from '../scripts/n0-secrets.mjs';

const args = process.argv.slice(2);
const site = (args[0] || '').replace(/\/$/, '');
const expect = args[args.indexOf('--expect') + 1];
const origin = args.includes('--origin') ? args[args.indexOf('--origin') + 1].replace(/\/$/, '') : null;
if (!/^https:\/\//.test(site) || !['open', 'closed'].includes(expect)) { console.error('usage: node tests/ingress-verify.mjs https://<edge> --expect open|closed [--origin https://<origin>]'); process.exit(2); }
const auth = {};
if (new URL(site).hostname.startsWith('staging.')) {
  const f = files('staging').basic;
  if (!existsSync(f)) { console.error('staging Basic-auth file missing (node scripts/n0-secrets.mjs generate staging)'); process.exit(2); }
  auth.Authorization = 'Basic ' + Buffer.from(readFileSync(f, 'utf8').trim()).toString('base64');
}
let failed = 0;
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); if (!cond) failed++; };
const get = (path, headers = {}, init = {}) => fetch(site + path, { redirect: 'manual', ...init, headers: { ...auth, Accept: 'application/json', ...headers } });
const body = async (r) => { try { return await r.json(); } catch { return {}; } };
const CONFIG = '/api/public/waitlist/config';

{ const r = await fetch(site.replace('https://', 'http://') + '/', { redirect: 'manual' }); ok(r.status === 301 && (r.headers.get('location') || '').startsWith('https://'), `http → https (${r.status})`); }
if (auth.Authorization) { const r = await fetch(site + '/', { redirect: 'manual' }); ok(r.status === 401 && /noindex/.test(r.headers.get('x-robots-tag') || ''), `staging without credentials → 401, noindex (${r.status})`); }

if (expect === 'closed') {
  const r = await get(CONFIG);
  ok(r.status === 404, `N0 proxy OFF: ${CONFIG} → 404 (${r.status})`);
  const p = await get('/api/public/waitlist', { 'Content-Type': 'application/json' }, { method: 'POST', body: '{}' });
  ok(p.status === 404 || p.status === 405, `N0 proxy OFF: POST /api/public/waitlist not forwarded (${p.status})`);
} else {
  const r = await get(CONFIG); const j = await body(r);
  ok(r.status === 200 && j.processing_notice && Array.isArray(j.applicant_kinds), `config through the signed edge → 200 with notice + applicant kinds (${r.status}${j.error ? ' ' + j.error : ''})`);
  ok(Boolean(r.headers.get('x-request-id')), 'x-request-id passed back');
  ok(/no-store/.test(r.headers.get('cache-control') || '') && !r.headers.get('set-cookie') && !r.headers.get('x-powered-by'), 'no-store; no cookies or server-identifying headers');
  const forged = await get(CONFIG, { 'X-FindFix-Client-IP': '198.51.100.1', 'X-FindFix-Edge-Ts': '1', 'X-FindFix-Edge-Sig': 'f'.repeat(64), 'X-Forwarded-For': '198.51.100.1' });
  ok(forged.status === 200, `browser-supplied X-FindFix-* / X-Forwarded-For replaced by the edge signature → 200 (${forged.status})`);
  for (const [m, p] of [['GET', CONFIG + '?x=1'], ['GET', '/api/internal/health'], ['GET', '/api/public/waitlist/export'], ['POST', CONFIG]]) {
    const x = await get(p, { 'Content-Type': 'application/json' }, { method: m, body: m === 'POST' ? '{}' : undefined });
    ok(x.status === 404 || x.status === 405, `not allowlisted: ${m} ${p} → ${x.status}`);
  }
  const t = await get('/api/public/waitlist', { 'Content-Type': 'text/plain' }, { method: 'POST', body: 'x' });
  ok(t.status === 415, `non-JSON POST refused at the edge → 415 (${t.status})`);
  const v = j.processing_notice?.version;
  const h = await get('/api/public/waitlist', { 'Content-Type': 'application/json' }, { method: 'POST', body: JSON.stringify({ kind: 'TECHNICIAN', name: 'Ingress Check', contact: 'ingress-check@example.com', consent_processing: true, notice_version: v, website: '' }) });
  const hj = await body(h);
  ok(h.status === 403 && hj.error === 'HUMAN_CHECK_REQUIRED', `origin reached and Turnstile enforced: no token → 403 HUMAN_CHECK_REQUIRED (${h.status} ${hj.error ?? ''})`);
}
if (origin) {
  let s = 0, e = '';
  try { const r = await fetch(origin + CONFIG, { redirect: 'manual', headers: { Accept: 'application/json' } }); s = r.status; e = (await body(r)).error ?? ''; } catch (err) { e = err.cause?.code || err.message; }
  ok(s !== 200 && (s === 0 || s === 401 || s === 403 || s >= 300), `origin direct, unsigned → not served (${s || 'no connection'} ${e})`);
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall ingress checks passed');
process.exit(failed ? 1 : 0);
