// Screenshots of the LIVE public site. BASE=https://findfix.net [RESOLVE_VIA=1.1.1.1] node tests/shots-public.mjs → screenshots/public/*.png
import { chromium } from 'playwright';
import { Resolver } from 'node:dns/promises';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const base = (process.env.BASE || 'https://findfix.net').replace(/\/$/, '');
const args = [];
if (process.env.RESOLVE_VIA) { const r = new Resolver(); r.setServers([process.env.RESOLVE_VIA]); const h = new URL(base).hostname; args.push(`--host-resolver-rules=MAP ${h} ${(await r.resolve4(h))[0]}`); }
const out = fileURLToPath(new URL('../screenshots/public/', import.meta.url)); mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args });
for (const [name, vp] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['mobile', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const ctx = await b.newContext({ ...vp, locale: 'th-TH', reducedMotion: 'reduce' });
  for (const p of ['/', '/register', '/pay']) {
    const page = await ctx.newPage();
    await page.goto(base + p, { waitUntil: 'networkidle' });
    await page.screenshot({ path: `${out}${name}${p === '/' ? '-home' : p.replace('/', '-')}.png`, fullPage: p !== '/' ? false : true });
    await page.close();
  }
  await ctx.close();
}
await b.close();
console.log('public screenshots →', out);
