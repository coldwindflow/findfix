import { chromium } from 'playwright';
const [,, route, w, h, n, start = '0', out = '_m'] = process.argv;
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: +w, height: +h }, reducedMotion: process.env.RM === '0' ? 'no-preference' : 'reduce' });
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:3001' + route, { waitUntil: 'networkidle' });
if (process.env.RM === '0') await p.waitForTimeout(3500);
await p.addStyleTag({ content: '*{content-visibility:visible !important}' });
await p.evaluate(() => document.querySelectorAll('.reveal,[data-workflow]').forEach((e) => e.classList.add('in')));
const imgs = [];
for (let i = +start; i < +start + +n; i++) { await p.evaluate((y) => window.scrollTo(0, y), i * +h); await p.waitForTimeout(250); imgs.push('data:image/png;base64,' + (await p.screenshot()).toString('base64')); }
const m = await ctx.newPage();
await m.setViewportSize({ width: (+w + 8) * imgs.length, height: +h });
await m.setContent('<body style="margin:0;background:#888;display:flex;gap:8px">' + imgs.map((s) => `<img src="${s}" style="width:${w}px;height:${h}px">`).join('') + '</body>');
await m.screenshot({ path: `screenshots/${out}.png` });
await b.close();
