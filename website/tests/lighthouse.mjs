// Lighthouse (default throttling, unmodified settings) against the production build served by `astro preview`.
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const base = process.env.BASE || 'http://127.0.0.1:3001';
const paths = (process.env.PATHS || '/,/features,/solutions,/how-it-works,/pricing,/about,/faq,/contact,/founding,/register,/business,/marketplace').split(',');
const chrome = await chromeLauncher.launch({ chromePath: chromium.executablePath(), chromeFlags: ['--headless=new', '--no-sandbox'] });
const out = [];
for (const form of (process.env.FORMS || 'mobile,desktop').split(',')) {
  for (const p of paths) {
    const config = form === 'desktop' ? (await import('lighthouse/core/config/desktop-config.js')).default : undefined;
    const r = await lighthouse(base + p, { port: chrome.port, output: 'json', logLevel: 'error', onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'] }, config);
    const c = r.lhr.categories, a = r.lhr.audits;
    const row = { form, path: p, perf: Math.round(c.performance.score * 100), a11y: Math.round(c.accessibility.score * 100), bp: Math.round(c['best-practices'].score * 100), seo: Math.round(c.seo.score * 100),
      fcp: Math.round(a['first-contentful-paint'].numericValue), lcp: Math.round(a['largest-contentful-paint'].numericValue), tbt: Math.round(a['total-blocking-time'].numericValue), si: Math.round(a['speed-index'].numericValue), cls: +(a['cumulative-layout-shift'].numericValue ?? 0).toFixed(3) };
    out.push(row);
    console.log(JSON.stringify(row));
  }
}
await chrome.kill();
writeFileSync(new URL('../docs/' + (process.env.OUT || 'lighthouse-results.json'), import.meta.url), JSON.stringify({ date: new Date().toISOString(), lighthouse: 'default settings, simulated throttling', results: out }, null, 2));
