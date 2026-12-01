import { chromium } from 'playwright';
const base = process.env.BASE || 'http://127.0.0.1:3001';
const pages = ['/', '/features', '/solutions', '/how-it-works', '/pricing', '/about', '/faq', '/contact', '/marketplace', '/partner', '/business', '/growth', '/pay', '/pro', '/founding', '/register', '/register/manage', '/privacy', '/registration-terms'];
const sizes = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1100 }, mobile: { width: 390, height: 844 } };
const only = process.argv.slice(2);
const browser = await chromium.launch();
for (const [name, vp] of Object.entries(sizes)) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  for (const p of pages) {
    if (only.length && !only.includes(p)) continue;
    await page.goto(base + p, { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '*{content-visibility:visible !important}' });
    await page.evaluate(() => document.querySelectorAll('.reveal,[data-workflow],[data-scene]').forEach((e) => e.classList.add('in', 'is-active')));
    await page.waitForTimeout(300);
    await page.screenshot({ path: `screenshots/${name}-${p === '/' ? 'home' : p.slice(1).replaceAll('/', '-')}.png`, fullPage: true });
  }
  await ctx.close();
}
await browser.close();
