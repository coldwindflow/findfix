// Staging build for staging.findfix.net (FINDFIX-WEB-INFRA-001). A PREVIEW build — never a production build:
// noindex/Disallow from the preview mode, X-Robots-Tag on every response, registration page driven by the live staging config,
// Turnstile with Cloudflare's public TEST site key (always passes, no real challenge) unless STAGING_TURNSTILE_SITE_KEY is given.
// Output: dist-staging (served only by workers/site/wrangler.staging.toml behind Basic auth). Never deploy this folder to findfix.net.
//   node scripts/build-staging.mjs
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { headersFile } from './gen-headers.mjs';

export const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA'; // Cloudflare documented dummy key: always passes, works on any host
const out = 'dist-staging';
const siteKey = process.env.STAGING_TURNSTILE_SITE_KEY || TURNSTILE_TEST_SITE_KEY;
const env = { ...process.env, FINDFIX_OUT_DIR: out, SITE_URL: 'https://staging.findfix.net', PUBLIC_TURNSTILE_SITE_KEY: siteKey,
  FINDFIX_RELEASE: '', PUBLIC_FINDFIX_RELEASE: '', FINDFIX_PROFILE: '', PUBLIC_FINDFIX_PROFILE: '', FINDFIX_PERF_CANDIDATE: '' };
const r = spawnSync('npx', ['astro', 'build'], { stdio: 'inherit', shell: true, env });
if (r.status !== 0) process.exit(r.status ?? 1);
writeFileSync(join(out, '_headers'), headersFile(out, { turnstile: true }).replace('/*\n', '/*\n  X-Robots-Tag: noindex, nofollow\n'));
let commit = null; try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a git checkout */ }
writeFileSync(join(out, '.release.json'), JSON.stringify({ profile: 'staging-preview', candidate: true, turnstile: siteKey === TURNSTILE_TEST_SITE_KEY ? 'test-key' : 'real-key', site: 'https://staging.findfix.net', commit, builtAt: new Date().toISOString() }, null, 2));
console.log(`[staging] preview build ready in ${out} (Turnstile ${siteKey === TURNSTILE_TEST_SITE_KEY ? 'TEST key' : 'real key'}); deploy only with authorization: cd workers/site && npx wrangler@4 deploy -c wrangler.staging.toml`);
