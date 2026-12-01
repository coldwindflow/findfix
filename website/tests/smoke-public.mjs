// Public smoke test of a deployed (or locally served) informational build. Independent of the build: it only uses HTTP and a
// real browser. BASE=https://findfix.net [WWW=https://www.findfix.net] node tests/smoke-public.mjs
// Checks: HTTPS + redirects (when BASE is https), every public page 200 without console/CSP errors, security headers,
// robots/sitemap, registration closed, internal routes unreachable, no development/test data, no broken internal links.
import { chromium } from 'playwright';
import { Agent, setGlobalDispatcher, fetch } from 'undici';
import { Resolver } from 'node:dns/promises';

// RESOLVE_VIA=1.1.1.1 — resolve the site's hostnames through that PUBLIC resolver (fetch and Chromium), e.g. while the local
// network's resolver still holds a negative cache from before the records existed. The certificate and Host/SNI are unchanged.
const chromeArgs = [];
if (process.env.RESOLVE_VIA) {
  const r = new Resolver(); r.setServers([process.env.RESOLVE_VIA]);
  const hosts = [...new Set([process.env.BASE, process.env.WWW].filter(Boolean).map((u) => new URL(u).hostname))];
  const ip = Object.fromEntries(await Promise.all(hosts.map(async (h) => [h, (await r.resolve4(h))[0]])));
  console.log('  resolved via ' + process.env.RESOLVE_VIA + ': ' + JSON.stringify(ip));
  console.log('  NOTE: forced resolution proves the ORIGIN works, NOT that real devices can reach the domain — use `npm run check:public-access` (no overrides, external networks) as accessibility evidence.');
  setGlobalDispatcher(new Agent({ connect: { lookup: (h, o, cb) => (ip[h] ? (o?.all ? cb(null, [{ address: ip[h], family: 4 }]) : cb(null, ip[h], 4)) : import('node:dns').then((d) => d.lookup(h, o, cb))) } }));
  chromeArgs.push('--host-resolver-rules=' + Object.entries(ip).map(([h, a]) => `MAP ${h} ${a}`).join(', '));
}

const base = (process.env.BASE || 'https://findfix.net').replace(/\/$/, '');
const www = process.env.WWW;
const site = (process.env.SITE || base).replace(/\/$/, ''); // canonical origin written into robots/sitemap (differs from BASE only for local runs)
const PAGES = ['/', '/features', '/marketplace', '/partner', '/business', '/growth', '/pay', '/pro', '/founding', '/register', '/solutions', '/how-it-works', '/pricing', '/about', '/faq', '/contact'];
const INTERNAL = ['/api/public/waitlist/config', '/api/platform/login', '/api/health', '/app.html', '/platform.html', '/join.html', '/portal.html', '/acceptance/', '/healthz', '/register/manage.json', '/.env', '/.git/config'];
const failures = []; const ok = (c, m) => { if (!c) failures.push(m); else console.log('  ✓ ' + m); };
const get = (u, opt = {}) => fetch(u, { redirect: 'manual', ...opt });

if (base.startsWith('https://')) {
  const httpUrl = base.replace('https://', 'http://');
  const r = await get(httpUrl + '/');
  ok([301, 308].includes(r.status) && r.headers.get('location')?.startsWith(base), `http → https redirect (${r.status} ${r.headers.get('location')})`);
  if (www) { const w = await get(www + '/about'); ok([301, 308].includes(w.status) && w.headers.get('location') === base + '/about', `www → apex redirect keeps the path (${w.status} ${w.headers.get('location')})`); }
}
const home = await get(base + '/');
ok(home.status === 200, 'homepage 200');
const h = (k) => home.headers.get(k) || '';
ok(/script-src 'self'/.test(h('content-security-policy')) && !/script-src[^;]*unsafe-inline/.test(h('content-security-policy')), 'CSP present, no inline-script wildcard');
for (const [k, re] of [['x-content-type-options', /nosniff/], ['x-frame-options', /DENY/], ['referrer-policy', /strict-origin/], ['permissions-policy', /camera=\(\)/]]) ok(re.test(h(k)), `${k}: ${h(k)}`);
if (base.startsWith('https://')) ok(/max-age=\d+/.test(h('strict-transport-security')), 'HSTS ' + h('strict-transport-security'));
const robots = await (await get(base + '/robots.txt')).text();
ok(/Allow: \//.test(robots) && /Disallow: \/api\//.test(robots) && robots.includes(`Sitemap: ${site}/sitemap-index.xml`), 'robots.txt allows public pages, blocks /api, points at the sitemap');
const sm = await get(base + '/sitemap-0.xml'); const smText = sm.status === 200 ? await sm.text() : '';
ok(sm.status === 200 && smText.includes(`<loc>${site}/</loc>`) && !smText.includes('/register/manage'), 'sitemap lists public pages only');
for (const p of INTERNAL) { const r = await get(base + p); ok(r.status === 404, `internal/dev path ${p} → ${r.status}`); }

const browser = await chromium.launch({ args: chromeArgs });
const seen = new Set(); const links = new Set();
for (const vp of [{ width: 390, height: 844, isMobile: true, hasTouch: true }, { width: 1440, height: 900 }]) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.hasTouch, locale: 'th-TH' });
  for (const p of PAGES) {
    const page = await ctx.newPage(); const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    const r = await page.goto(base + p, { waitUntil: 'networkidle' });
    const text = await page.locator('body').innerText();
    const devLeak = /127\.0\.0\.1|localhost|Preview ·|uat-p1@|example\.test|Synthetic owner(?![\s\S]*ข้อมูลตัวอย่างสังเคราะห์)/.test(text);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(r.status() === 200 && errors.length === 0 && !devLeak && overflow <= 0, `${vp.width}px ${p}: 200, no console/CSP errors${errors.length ? ' ✗ ' + errors[0] : ''}, no dev data, no overflow`);
    if (p === '/register') ok(await page.locator('[data-panel="closed"]').isVisible() && await page.locator('#reg-form').isHidden(), `${vp.width}px registration is closed (no form)`);
    if (!seen.has(p)) { seen.add(p); for (const a of await page.locator('a[href^="/"]').evaluateAll((l) => l.map((x) => x.getAttribute('href')))) links.add(a.split('#')[0].split('?')[0] || '/'); }
    await page.close();
  }
  await ctx.close();
}
await browser.close();
for (const l of links) { const r = await get(base + l); ok(r.status === 200, `link ${l} → ${r.status}`); }
if (failures.length) { console.error('\nPUBLIC SMOKE FAILED:\n- ' + failures.join('\n- ')); process.exit(1); }
console.log(`\nPUBLIC SMOKE PASSED: ${base}`);
