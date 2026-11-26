// `npm run build:production` — strict: valid public https SITE_URL AND every product claim/launch item ready.
import { spawnSync } from 'node:child_process';
import { validateSiteUrl, readinessProblems } from './release.mjs';

const problems = [validateSiteUrl(process.env.SITE_URL), ...readinessProblems()].filter(Boolean);
if (problems.length) { console.error(`[release] BLOCKED:\n  - ${problems.join('\n  - ')}`); process.exit(1); }
const r = spawnSync('npx', ['astro', 'build'], { stdio: 'inherit', shell: true, env: { ...process.env, FINDFIX_RELEASE: 'production', PUBLIC_FINDFIX_RELEASE: 'production' } });
process.exit(r.status ?? 1);
