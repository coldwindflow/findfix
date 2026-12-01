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
    // scroll through the page like a visitor so scroll-triggered sections are revealed before the capture
    await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } window.scrollTo(0, 0); });
    await page.waitForTimeout(400);
    // viewport shots as a visitor sees them (a one-shot full-page grab leaves scroll-revealed sections blank — a capture artifact, verified: 23/23 revealed)
    const slug = p === '/' ? '-home' : p.replace('/', '-');
    await page.screenshot({ path: `${out}${name}${slug}.png` });
    if (p === '/') for (const [tag, frac] of [['mid', 0.4], ['bottom', 0.75]]) { await page.evaluate(async (f) => { const y = Math.floor(document.body.scrollHeight * f); for (let s = 0; s <= y; s += 400) { window.scrollTo(0, s); await new Promise((r) => setTimeout(r, 60)); } }, frac); await page.waitForTimeout(700); await page.screenshot({ path: `${out}${name}${slug}-${tag}.png` }); }
    await page.close();
  }
  await ctx.close();
}
await b.close();
console.log('public screenshots →', out);
