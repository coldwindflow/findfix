// Builds docs/perf-evidence.json from RAW Lighthouse JSON reports produced on an isolated runner (e.g. the GitHub-hosted job in
// ci/lighthouse-isolated.yml, or `lighthouse` on any dedicated machine). Nothing is adjusted: scores come straight from the reports,
// the gate's thresholds are unchanged (scripts/release.mjs → perfEvidenceProblem) and failures are recorded as failures.
//   node scripts/perf-evidence-from-reports.mjs <runner-kind> <report1.json> <report2.json> <report3.json> [...]
//   runner-kind: github-actions-hosted | dedicated-runner | pagespeed-insights   (anything matching /dev|local/ is rejected by the gate)
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { perfEvidenceProblem } from './release.mjs';

export function evidenceFromReports(reports, kind, note = '') {
  const runs = reports.map((lh, i) => {
    const a = lh.audits;
    return { formFactor: lh.configSettings?.formFactor, path: new URL(lh.finalDisplayedUrl || lh.requestedUrl).pathname, perf: Math.round(lh.categories.performance.score * 100), tbt: Math.round(a['total-blocking-time'].numericValue), lcp: Math.round(a['largest-contentful-paint'].numericValue), cls: +a['cumulative-layout-shift'].numericValue.toFixed(3),
      fetchTime: lh.fetchTime, lighthouseVersion: lh.lighthouseVersion, chromium: lh.environment?.hostUserAgent ?? null, throttlingMethod: lh.configSettings?.throttlingMethod, emulatedFormFactor: lh.configSettings?.screenEmulation?.mobile ? 'mobile' : 'desktop', report: `docs/perf-isolated-run${i + 1}.json` };
  });
  return { date: new Date().toISOString(), url: reports[0]?.requestedUrl, runner: { kind, isolated: true, note }, runs };
}

if (process.argv[1]?.endsWith('perf-evidence-from-reports.mjs')) { // run as a command (importing it for tests does nothing)
  const [kind, ...files] = process.argv.slice(2);
  if (!kind || files.length < 3) { console.error('usage: node scripts/perf-evidence-from-reports.mjs <runner-kind> <report>×3+'); process.exit(2); }
  const reports = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
  files.forEach((f, i) => copyFileSync(f, new URL(`../docs/perf-isolated-run${i + 1}.json`, import.meta.url)));
  const evidence = evidenceFromReports(reports, kind, process.env.RUNNER_NOTE || '');
  writeFileSync(new URL('../docs/perf-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
  for (const r of evidence.runs) console.log(JSON.stringify({ path: r.path, formFactor: r.formFactor, perf: r.perf, tbt: r.tbt, lcp: r.lcp, cls: r.cls, lighthouse: r.lighthouseVersion }));
  const problem = perfEvidenceProblem(evidence);
  console.log(problem ? `[perf] NOT PASSED: ${problem}` : '[perf] PASSED on the isolated runner');
  process.exit(problem ? 1 : 0);
}
