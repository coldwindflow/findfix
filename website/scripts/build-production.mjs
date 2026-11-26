// `npm run build:production` — fails fast unless SITE_URL is a valid public https origin.
import { spawnSync } from 'node:child_process';
import { validateSiteUrl } from './release.mjs';

const problem = validateSiteUrl(process.env.SITE_URL);
if (problem) { console.error(`[release] BLOCKED: ${problem}`); process.exit(1); }
const r = spawnSync('npx', ['astro', 'build'], { stdio: 'inherit', shell: true, env: { ...process.env, FINDFIX_RELEASE: 'production', PUBLIC_FINDFIX_RELEASE: 'production' } });
process.exit(r.status ?? 1);
