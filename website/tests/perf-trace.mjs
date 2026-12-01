// Performance diagnosis (not acceptance evidence): default Lighthouse mobile runs + the trace facts that explain TBT.
// BASE=http://127.0.0.1:3001 PATHS=/,/pricing RUNS=3 node tests/perf-trace.mjs → docs/perf-trace.json
// Scoring settings are Lighthouse defaults; only extra trace categories are recorded (cc, gpu) so the long task is named.
// Reports per run: score, TBT, LCP, CLS, the longest main-thread task and the compositor teardown (ProxyMain::Stop)
// that blocks the main thread while GPU-process raster finishes, plus host CPU load at the time of the run.
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from 'playwright';

const base = process.env.BASE || 'http://127.0.0.1:3001';
const paths = (process.env.PATHS || '/').split(',');
const runs = Number(process.env.RUNS || 3);
const cpuLoad = () => { try { return Number(execFileSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor).LoadPercentage'], { encoding: 'utf8' }).trim()); } catch { return null; } };

const out = [];
for (const path of paths) for (let i = 1; i <= runs; i++) {
  const load = cpuLoad();
  const chrome = await chromeLauncher.launch({ chromePath: chromium.executablePath(), chromeFlags: ['--headless=new', '--no-sandbox'] });
  const r = await lighthouse(base + path, { port: chrome.port, output: 'json', logLevel: 'error', onlyCategories: ['performance'], additionalTraceCategories: 'cc,gpu' });
  await chrome.kill();
  const a = r.lhr.audits; const ev = r.artifacts.Trace.traceEvents;
  const nav = ev.find((e) => e.name === 'navigationStart' && e.args?.data?.documentLoaderURL?.startsWith('http'));
  const main = ev.find((e) => e.ph === 'M' && e.name === 'thread_name' && e.pid === nav.pid && e.args.name === 'CrRendererMain');
  const tasks = ev.filter((e) => e.pid === main.pid && e.tid === main.tid && e.ph === 'X' && e.name === 'RunTask').sort((x, y) => y.dur - x.dur);
  const stop = ev.filter((e) => e.name === 'ProxyMain::Stop' && e.pid === main.pid);
  const row = {
    path, run: i, hostCpuLoadPct: load, perf: Math.round(r.lhr.categories.performance.score * 100),
    tbt: Math.round(a['total-blocking-time'].numericValue), lcp: Math.round(a['largest-contentful-paint'].numericValue), cls: +a['cumulative-layout-shift'].numericValue.toFixed(3),
    longestTaskMs: tasks[0] ? Math.round(tasks[0].dur / 1000) : 0, longestTaskAtMs: tasks[0] ? Math.round((tasks[0].ts - nav.ts) / 1000) : null,
    compositorStop: stop.map((e) => ({ atMs: Math.round((e.ts - nav.ts) / 1000), ms: Math.round(e.dur / 1000) })),
    breakdown: a['mainthread-work-breakdown'].details.items.map((x) => `${x.group}:${Math.round(x.duration)}`).join(' '),
  };
  out.push(row); console.log(JSON.stringify(row));
}
writeFileSync(new URL('../docs/' + (process.env.OUT || 'perf-trace.json'), import.meta.url), JSON.stringify({ date: new Date().toISOString(), note: 'diagnosis only; acceptance requires an isolated runner (docs/PENDING_DECISIONS.md)', results: out }, null, 2));
