// Real-browser checks against the running preview (default http://127.0.0.1:3001).
import { chromium } from 'playwright';
import { nav } from '../src/content/site.mjs';
const base = process.env.BASE || 'http://127.0.0.1:3001';
const paths = ['/', '/features', '/solutions', '/how-it-works', '/pricing', '/about', '/faq', '/contact', '/marketplace', '/partner', '/business', '/growth', '/pay', '/pro', '/founding', '/register', '/register/manage', '/privacy', '/registration-terms'];
const sizes = { desktop: [1440, 900], laptop: [1024, 768], tablet: [820, 1100], mobile: [390, 844], small: [320, 640] };
const failures = [];
const ok = (cond, msg) => { if (!cond) failures.push(msg); };
const browser = await chromium.launch();

for (const [name, [width, height]] of Object.entries(sizes)) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => errors.push('requestfailed ' + r.url()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  for (const p of paths) {
    await page.goto(base + p, { waitUntil: 'networkidle' });
    // Render every section so the layout checks below see real boxes (off-screen sections use content-visibility).
    await page.addStyleTag({ content: '*{content-visibility:visible !important}' });
    const m = await page.evaluate(() => ({
      // Text squeezed into a sliver (e.g. a grid item auto-placed into an icon column) — one word per line.
      squeezed: [...document.querySelectorAll('main h1, main h2, main h3, main p, main li')].filter((e) => {
        const r = e.getBoundingClientRect();
        return e.offsetParent && !e.closest('.sr-only') && e.textContent.trim().length >= 6 && r.width > 0 && r.width < 60;
      }).map((e) => `${e.tagName}:"${e.textContent.trim().slice(0, 16)}" ${Math.round(e.getBoundingClientRect().width)}px`),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      h1: document.querySelectorAll('h1').length,
      fonts: [...document.fonts].filter((f) => f.status === 'loaded').length,
      smallTargets: [...document.querySelectorAll('a.btn, button, .nav-link, .m-link, summary')].filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 40)).map((e) => e.textContent.trim().slice(0, 20)),
    }));
    ok(m.overflow <= 0, `${name} ${p}: horizontal overflow ${m.overflow}px`);
    ok(m.h1 === 1, `${name} ${p}: h1 count ${m.h1}`);
    ok(m.fonts > 0, `${name} ${p}: webfonts not loaded`);
    ok(m.smallTargets.length === 0, `${name} ${p}: small touch targets ${m.smallTargets}`);
    ok(m.squeezed.length === 0, `${name} ${p}: squeezed text ${m.squeezed.slice(0, 4).join(' | ')}`);
  }
  ok(errors.length === 0, `${name}: console/network errors: ${errors.join(' | ')}`);

  // Navigation actually works
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const desktopNav = width >= 1000;
  const labels = nav.map((n) => n.label);
  const urls = nav.map((n) => n.href);
  for (let i = 0; i < labels.length; i++) {
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    if (!desktopNav) {
      await page.click('#menu-btn');
      ok((await page.getAttribute('#menu-btn', 'aria-expanded')) === 'true', `${name}: menu did not open`);
      await page.locator('#mobile-nav').getByRole('link', { name: labels[i], exact: true }).click();
    } else {
      await page.locator('.nav-desktop').getByRole('link', { name: labels[i], exact: true }).click();
    }
    await page.waitForLoadState('networkidle');
    ok(new URL(page.url()).pathname.replace(/\.html$/, '') === urls[i], `${name}: nav ${labels[i]} -> ${page.url()}`);
    ok((await page.locator('[aria-current="page"]').count()) >= 1, `${name}: no aria-current on ${urls[i]}`);
  }
  if (!desktopNav) {
    // The open panel must actually be visible: fill the screen below the header and show every link
    // (a backdrop-filter on the header once clipped it to 64px while aria-expanded was still "true").
    for (const ctxOpts of [{ viewport: { width, height } }, { viewport: { width, height }, isMobile: true, hasTouch: true }]) {
      const c2 = await browser.newContext(ctxOpts);
      const p2 = await c2.newPage();
      await p2.goto(base + '/', { waitUntil: 'networkidle' });
      await p2.click('#menu-btn');
      await p2.waitForTimeout(400);
      const m = await p2.evaluate(() => {
        const n = document.getElementById('mobile-nav').getBoundingClientRect();
        const links = [...document.querySelectorAll('#mobile-nav a')].map((a) => a.getBoundingClientRect());
        return { h: n.height, vh: innerHeight, linksInside: links.every((r) => r.height > 0 && r.bottom <= n.bottom + 1 && r.top >= n.top - 1) };
      });
      const kind = ctxOpts.hasTouch ? 'touch' : 'mouse';
      ok(m.h >= m.vh - 80, `${name}/${kind}: open menu panel is ${Math.round(m.h)}px tall (viewport ${m.vh})`);
      ok(m.linksInside, `${name}/${kind}: menu links are clipped`);
      await c2.close();
    }
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.click('#menu-btn');
    await page.keyboard.press('Escape');
    ok((await page.getAttribute('#menu-btn', 'aria-expanded')) === 'false', `${name}: Escape did not close menu`);
    ok((await page.evaluate(() => document.body.classList.contains('nav-open'))) === false, `${name}: scroll lock stuck`);
  }
  // FAQ toggles
  await page.goto(base + '/faq', { waitUntil: 'networkidle' });
  const first = page.locator('.faq details').first();
  await first.locator('summary').click();
  ok(await first.evaluate((d) => d.open), `${name}: FAQ did not open`);
  // Logo served unmodified and visible
  const logo = await page.goto(base + '/findfix-logo.jpeg');
  ok(logo.status() === 200, `${name}: logo 404`);
  await ctx.close();
}

// Keyboard: skip link is first focusable and works
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.keyboard.press('Tab');
  ok((await page.evaluate(() => document.activeElement.className)) === 'skip-link', 'skip link not first tab stop');
  await page.keyboard.press('Enter');
  ok((await page.evaluate(() => location.hash)) === '#main', 'skip link did not jump to main');
  // Unknown route
  const r = await page.goto(base + '/does-not-exist');
  ok(r.status() === 404, `unknown route status ${r.status()}`);
  // robots + sitemap reachable
  ok((await page.goto(base + '/robots.txt')).status() === 200, 'robots.txt not served');
  ok((await page.goto(base + '/sitemap-index.xml')).status() === 404, 'preview build must not serve a sitemap');
  await ctx.close();
}
// Keyboard: every focus stop has a visible indicator (>=2px outline), on every page
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  for (const p of paths) {
    await page.goto(base + p, { waitUntil: 'networkidle' });
    let stops = 0;
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const s = getComputedStyle(e); return { tag: e.tagName, label: (e.textContent || e.className).trim().slice(0, 24), w: parseFloat(s.outlineWidth), st: s.outlineStyle }; });
      if (!r) break;
      stops++;
      ok(r.st !== 'none' && r.w >= 2, `focus indicator missing on ${p}: ${r.tag} ${r.label}`);
    }
    ok(stops >= 8, `${p}: only ${stops} keyboard stops`);
  }
  await ctx.close();
}
// Reduced motion respected
{
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const hidden = await page.evaluate(() => [...document.querySelectorAll('.reveal')].filter((e) => getComputedStyle(e).opacity === '0').length);
  ok(hidden === 0, `reduced motion: ${hidden} reveal elements still hidden`);
  await ctx.close();
}
await browser.close();
if (failures.length) { console.error('BROWSER TESTS FAILED:\n- ' + failures.join('\n- ')); process.exit(1); }
console.log('BROWSER TESTS PASSED:', Object.keys(sizes).join(', '), '×', paths.length, 'pages');
