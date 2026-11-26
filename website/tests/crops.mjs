import { chromium } from 'playwright';
const [,, name, w, h, ...ys] = process.argv;
const url = process.env.BASE || 'http://127.0.0.1:3001';
const b = await chromium.launch();
const c = await b.newContext({ viewport: { width: +w, height: +h }, reducedMotion: 'reduce' });
const p = await c.newPage();
await p.goto(url + '/' + (name === 'home' ? '' : name), { waitUntil: 'networkidle' });
await p.evaluate(() => document.querySelectorAll('.reveal').forEach((e) => e.classList.add('in')));
for (const y of ys) { await p.evaluate((yy) => window.scrollTo(0, +yy), y); await p.waitForTimeout(150); await p.screenshot({ path: `screenshots/tmp-${name}-${w}-${y}.png` }); }
await b.close();
