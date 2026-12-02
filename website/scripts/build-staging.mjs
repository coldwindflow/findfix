// Staging build for staging.findfix.net (FINDFIX-WEB-INFRA-001). A PREVIEW build — never a production build:
// noindex/Disallow from the preview mode, X-Robots-Tag on every response, registration page driven by the live staging config,
// Turnstile with the REAL staging widget (STAGING_TURNSTILE_SITE_KEY, hostname staging.findfix.net). Cloudflare's test keys cannot be used:
// their siteverify answer carries hostname "example.com" and no action (checked 2026-12-02), and the origin (Core c01defd) requires an exact
// hostname + action match and allows each token once — so a test key would always fail there.
// Output: dist-staging (served only by workers/site/wrangler.staging.toml behind Basic auth). Never deploy this folder to findfix.net.
//   node scripts/build-staging.mjs
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { headersFile } from './gen-headers.mjs';

const out = 'dist-staging';
const siteKey = process.env.STAGING_TURNSTILE_SITE_KEY || '';
if (!/^0x[0-9A-Za-z_-]{10,}$/.test(siteKey)) { console.error('[staging] STAGING_TURNSTILE_SITE_KEY (site key of the "FindFix N0 staging" widget, starts with 0x) is required — test keys are rejected by the origin'); process.exit(2); }
const env = { ...process.env, FINDFIX_OUT_DIR: out, SITE_URL: 'https://staging.findfix.net', PUBLIC_TURNSTILE_SITE_KEY: siteKey,
  FINDFIX_RELEASE: '', PUBLIC_FINDFIX_RELEASE: '', FINDFIX_PROFILE: '', PUBLIC_FINDFIX_PROFILE: '', FINDFIX_PERF_CANDIDATE: '' };
const r = spawnSync('npx', ['astro', 'build'], { stdio: 'inherit', shell: true, env });
if (r.status !== 0) process.exit(r.status ?? 1);
writeFileSync(join(out, '_headers'), headersFile(out, { turnstile: true }).replace('/*\n', '/*\n  X-Robots-Tag: noindex, nofollow\n'));
let commit = null; try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a git checkout */ }
writeFileSync(join(out, '.release.json'), JSON.stringify({ profile: 'staging-preview', candidate: true, turnstile: 'staging-widget', site: 'https://staging.findfix.net', commit, builtAt: new Date().toISOString() }, null, 2));
console.log(`[staging] preview build ready in ${out} (Turnstile staging widget); deploy only with authorization: cd workers/site && npx wrangler@4 deploy -c wrangler.staging.toml`);
