// Isolated performance runner on Cloudflare Browser Run (remote headless Chromium in Cloudflare's network — not this machine).
// Lighthouse (default config: mobile emulation, simulated throttling — unchanged) drives a FRESH remote browser per run over CDP.
// The page loads and the trace happen in the remote browser; this machine only orchestrates. Free plan: 10 browser-minutes/day,
// hard-capped (no charge); three runs use ~2 minutes.
//   node tests/perf-browser-run.mjs https://findfix.net [runs=3]
// Credentials: CF_ACCOUNT_ID + CF_API_TOKEN (token with "Browser Rendering - Edit"), or the local wrangler login (scope browser:write).
// The token is read from the environment or wrangler's own config file and is never printed or written anywhere.
// Writes raw reports to docs/perf-isolated-run{n}.json and docs/perf-evidence.json (validated by scripts/release.mjs → perfEvidenceProblem).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import lighthouse from 'lighthouse';
import { evidenceFromReports } from '../scripts/perf-evidence-from-reports.mjs';
import { perfEvidenceProblem } from '../scripts/release.mjs';

const url = (process.argv[2] || '').replace(/\/$/, '') + '/';
const n = Number(process.argv[3] || 3);
if (!/^https:\/\//.test(url)) { console.error('usage: node tests/perf-browser-run.mjs https://<deployed site> [runs]'); process.exit(2); }

function wranglerToken() {
  const cands = [join(process.env.APPDATA || '', 'xdg.config', '.wrangler', 'config', 'default.toml'), join(homedir(), '.wrangler', 'config', 'default.toml'), join(homedir(), '.config', '.wrangler', 'config', 'default.toml')];
  for (const f of cands) if (existsSync(f)) { const m = readFileSync(f, 'utf8').match(/^oauth_token\s*=\s*"([^"]+)"/m); if (m) return m[1]; }
  return '';
}
const TOKEN = process.env.CF_API_TOKEN || wranglerToken();
let ACCOUNT = process.env.CF_ACCOUNT_ID;
if (!ACCOUNT && TOKEN) { // the login's only account (not stored in the repository)
  const j = await (await fetch('https://api.cloudflare.com/client/v4/accounts', { headers: { Authorization: `Bearer ${TOKEN}` } })).json().catch(() => ({}));
  if (j.result?.length === 1) ACCOUNT = j.result[0].id;
}
if (!TOKEN || !/^[0-9a-f]{32}$/.test(ACCOUNT || '')) { console.error('CF_ACCOUNT_ID (32 hex) and a token (CF_API_TOKEN or `npx wrangler login`) are required'); process.exit(2); }
const endpoint = `wss://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/browser-run/devtools/browser?keep_alive=180000`;

const reports = [];
for (let i = 1; i <= n; i++) {
  // Browser Run rate-limits new browser sessions (HTTP 429): wait and retry; any other error still fails the run.
  let browser;
  for (let a = 1; ; a++) {
    try { browser = await puppeteer.connect({ browserWSEndpoint: endpoint, headers: { Authorization: `Bearer ${TOKEN}` }, defaultViewport: null }); break; }
    catch (e) { if (a >= 4 || !/429/.test(String(e?.message ?? e?.error?.message ?? e))) throw e; console.log(`  browser session rate-limited (429), retry ${a}/3 in 30 s`); await new Promise((r) => setTimeout(r, 30000)); }
  }
  try {
    const page = await browser.newPage();
    const result = await lighthouse(url, { output: 'json', onlyCategories: ['performance'], logLevel: 'error' }, undefined, page);
    const lh = result.lhr;
    if (lh.runtimeError) throw new Error(`Lighthouse runtime error: ${lh.runtimeError.code} ${lh.runtimeError.message}`);
    reports.push(lh);
    const a = lh.audits;
    console.log(JSON.stringify({ run: i, perf: Math.round(lh.categories.performance.score * 100), tbt: Math.round(a['total-blocking-time'].numericValue), lcp: Math.round(a['largest-contentful-paint'].numericValue), cls: +a['cumulative-layout-shift'].numericValue.toFixed(3), benchmarkIndex: lh.environment?.benchmarkIndex, ua: lh.environment?.hostUserAgent }));
  } finally { await browser.close().catch(() => {}); }
}
reports.forEach((lh, i) => writeFileSync(new URL(`../docs/perf-isolated-run${i + 1}.json`, import.meta.url), JSON.stringify(lh)));
const evidence = evidenceFromReports(reports, 'cloudflare-browser-run', 'Lighthouse default mobile config; a fresh remote Chromium per run on Cloudflare Browser Run (not the development machine); orchestrated over CDP');
let build = null; try { build = await (await fetch(url + '.release.json')).json(); } catch { /* optional */ }
evidence.build = build;
writeFileSync(new URL('../docs/perf-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
const problem = perfEvidenceProblem(evidence);
console.log(problem ? `[perf] NOT PASSED: ${problem}` : '[perf] PASSED on the isolated runner');
process.exit(problem ? 1 : 0);
