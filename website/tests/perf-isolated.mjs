// Isolated performance benchmark: Lighthouse (default mobile settings) run by Google PageSpeed Insights on Google's own
// infrastructure — not this development machine — against a DEPLOYED candidate of the production build.
//   node tests/perf-isolated.mjs https://candidate.findfix-web.pages.dev [runs=3]   (optional PSI_API_KEY)
// Writes docs/perf-evidence.json in the format scripts/release.mjs → perfEvidenceProblem validates. It records failures as
// failures: the gate thresholds are unchanged and the file is evidence, not a waiver.
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { perfEvidenceProblem } from '../scripts/release.mjs';

const url = (process.argv[2] || '').replace(/\/$/, '');
const n = Number(process.argv[3] || 3);
if (!/^https:\/\//.test(url)) { console.error('usage: node tests/perf-isolated.mjs https://<deployed candidate> [runs]'); process.exit(2); }
// API key: PSI_API_KEY, or the first line of %USERPROFILE%/.findfix/psi-api-key (outside the repository; never printed or written).
const keyFile = join(homedir(), '.findfix', 'psi-api-key');
const KEY = process.env.PSI_API_KEY || (existsSync(keyFile) ? readFileSync(keyFile, 'utf8').split(/\r?\n/)[0].trim() : '');
console.log(`[perf] PageSpeed Insights ${KEY ? 'with API key' : 'without key (shared quota)'}`);
let build = null; try { build = await (await fetch(url + '/.release.json')).json(); } catch { /* optional */ }
const runs = [];
for (let i = 1; i <= n; i++) {
  const q = new URLSearchParams({ url: url + '/', strategy: 'mobile', category: 'performance' });
  if (KEY) q.set('key', KEY);
  const r = await fetch('https://www.googleapis.com/pagespeedonline/v5/runPagespeed?' + q);
  const j = await r.json();
  if (!r.ok) { console.error('PSI error', r.status, j.error?.message); process.exit(1); }
  const lh = j.lighthouseResult, a = lh.audits;
  const run = { formFactor: 'mobile', path: '/', perf: Math.round(lh.categories.performance.score * 100), tbt: Math.round(a['total-blocking-time'].numericValue), lcp: Math.round(a['largest-contentful-paint'].numericValue), cls: +a['cumulative-layout-shift'].numericValue.toFixed(3), fetchTime: lh.fetchTime, lighthouseVersion: lh.lighthouseVersion, chromium: lh.environment?.hostUserAgent ?? null, formFactorSetting: lh.configSettings?.formFactor, throttlingMethod: lh.configSettings?.throttlingMethod, report: `docs/perf-isolated-run${i}.json` };
  writeFileSync(new URL(`../docs/perf-isolated-run${i}.json`, import.meta.url), JSON.stringify(lh)); // raw Lighthouse report
  runs.push(run); console.log(JSON.stringify(run));
}
const evidence = { date: new Date().toISOString(), url, build, runner: { kind: 'pagespeed-insights', isolated: true, note: 'Google-hosted Lighthouse, default mobile settings; not the development machine' }, runs };
writeFileSync(new URL('../docs/perf-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
const problem = perfEvidenceProblem(evidence);
console.log(problem ? `[perf] NOT PASSED: ${problem}` : '[perf] PASSED on the isolated runner');
process.exit(problem ? 1 : 0);
