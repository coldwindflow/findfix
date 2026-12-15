// Responsive browser check (FF-WEB-V5-COMMERCIAL-001): every page × 360/390/768/1024/1440/1920 px against a static server of dist/
// with the production CSP. Fails on HTTP errors, horizontal overflow, broken images, content left hidden, console/CSP errors, dead
// internal links. Optional screenshots: node tests/responsive.mjs <dir> (full page; content-visibility forced visible for the capture).
//   SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production && npm run test:responsive
// Live site with its real headers (dead-link check still against dist/ of the deployed commit): BASE=https://findfix.net npm run test:responsive
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
const root = 'dist', out = process.argv[2] || null; if (out) mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain' };
const csp = readFileSync(join(root, '_headers'), 'utf8').match(/Content-Security-Policy: (.*)/)[1];
const base = process.env.BASE || 'http://127.0.0.1:4391';
const srv = process.env.BASE ? null : createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); let f = join(root, p); if (p !== '/' && existsSync(f + '.html')) f += '.html'; else if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html'); if (!existsSync(f)) { r.writeHead(404); return r.end('nf'); } r.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'content-security-policy': csp.replace('upgrade-insecure-requests', '') }); r.end(readFileSync(f)); }).listen(4391);
const pages = process.env.PAGES ? process.env.PAGES.split(',') : ['/', '/features', '/solutions', '/how-it-works', '/pricing', '/about', '/faq', '/contact', '/founding', '/register', '/business', '/marketplace', '/partner', '/growth', '/pay', '/pro', '/404'];
const widths = process.env.WIDTHS ? process.env.WIDTHS.split(',').map(Number) : [360, 390, 768, 1024, 1440, 1920];
const b = await chromium.launch(); const problems = []; let checks = 0;
for (const w of widths) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, locale: 'th-TH' }); const p = await ctx.newPage();
  const errs = []; p.on('console', (m) => m.type() === 'error' && errs.push(m.text())); p.on('pageerror', (e) => errs.push(e.message));
  for (const path of pages) {
    errs.length = 0; const res = await p.goto(base + path, { waitUntil: 'load' }).catch(async () => { await new Promise((r) => setTimeout(r, 2000)); return p.goto(base + path, { waitUntil: 'load' }); });
    for (let i = 0; i < 400; i++) { await p.mouse.wheel(0, 400); await p.waitForTimeout(90); if (await p.evaluate(() => scrollY + innerHeight >= document.documentElement.scrollHeight - 2)) break; }
    await p.waitForTimeout(400);
    await p.waitForTimeout(600);
    const r = await p.evaluate(() => ({ over: document.documentElement.scrollWidth - window.innerWidth, broken: [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src), hidden: [...document.querySelectorAll('.reveal:not(.in),[data-reveal]:not(.in)')].length, links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')) }));
    checks++;
    if (path !== '/404' && res.status() !== 200) problems.push(`${w} ${path} HTTP ${res.status()}`);
    if (r.over > 0) problems.push(`${w} ${path} overflow ${r.over}px`);
    if (r.broken.length) problems.push(`${w} ${path} broken ${r.broken.join(',')}`);
    if (r.hidden) problems.push(`${w} ${path} hidden reveal ${r.hidden}`);
    if (errs.length) problems.push(`${w} ${path} console ${errs.join(' | ').slice(0, 200)}`);
    for (const l of r.links) if (l.startsWith('/') && !l.startsWith('//')) { const c = l.split('#')[0].split('?')[0] || '/'; const f = join(root, c === '/' ? 'index.html' : c); if (!existsSync(f) && !existsSync(f + '.html') && !existsSync(join(f, 'index.html'))) problems.push(`${w} ${path} dead link ${l}`); }
    if (out) { await p.evaluate(() => { document.querySelectorAll('.reveal,[data-reveal],[data-stagger]').forEach((e) => e.classList.add('in')); document.querySelectorAll('main > .sec, .site-footer').forEach((e) => { e.style.contentVisibility = 'visible'; }); }); await p.waitForTimeout(900); await p.screenshot({ path: `${out}/${path === '/' ? 'home' : path.slice(1)}-${w}.png`, fullPage: true }); }
  }
  await ctx.close();
}
console.log(`responsive: ${checks} page-width checks, ${problems.length} problem(s)`); for (const x of [...new Set(problems)].slice(0, 80)) console.log(' -', x);
await b.close(); srv?.close();
if (problems.length) process.exitCode = 1;
