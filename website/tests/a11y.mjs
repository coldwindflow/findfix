// axe-core across all pages, desktop + mobile, plus mobile menu open. Fails on any violation.
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
const base = process.env.BASE || 'http://127.0.0.1:3001';
const paths = ['/', '/features', '/solutions', '/how-it-works', '/pricing', '/about', '/faq', '/contact', '/marketplace', '/partner', '/business', '/growth', '/pay', '/pro', '/founding', '/register', '/register/manage', '/privacy', '/registration-terms', '/does-not-exist'];
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const browser = await chromium.launch();
let total = 0;
for (const [name, vp] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const scan = async (label) => {
    const r = await new AxeBuilder({ page }).withTags(tags).analyze();
    for (const v of r.violations) {
      total++;
      console.log(`[${name}] ${label} ${v.impact} ${v.id}: ${v.help}`);
      for (const n of v.nodes.slice(0, 3)) console.log('   ', n.target.join(' '), '|', (n.failureSummary || '').split('\n').slice(1, 3).join(' ').slice(0, 220));
    }
  };
  for (const p of paths) {
    await page.goto(base + p, { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '*{content-visibility:visible !important}' });
    await page.evaluate(() => { document.querySelectorAll('.reveal').forEach((e) => e.classList.add('in')); document.querySelectorAll('.faq details').forEach((d) => (d.open = true)); });
    await scan(p);
  }
  if (name === 'mobile') {
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '*{content-visibility:visible !important}' });
    await page.click('#menu-btn');
    await page.waitForTimeout(500);
    await scan('/ (menu open)');
  }
  await ctx.close();
}
await browser.close();
console.log(total ? `AXE: ${total} violation(s)` : 'AXE: 0 violations (wcag2a/aa, 2.1, 2.2 AA, best-practice)');
process.exit(total ? 1 : 0);
