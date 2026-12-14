// `npm run build:production` — strict: valid public https SITE_URL AND the readiness gate of FINDFIX_PROFILE
// (informational | n0 | full; default full). FINDFIX_PERF_CANDIDATE=1 builds a candidate for the isolated performance
// run (only the performance evidence is skipped; the build is marked and scripts/deploy-cloudflare.mjs refuses to put it on
// the production branch). Writes <out>/_headers and <out>/.release.json.
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateSiteUrl, readinessProblems, PROFILES, performanceStatus } from './release.mjs';
import { headersFile } from './gen-headers.mjs';
import { pruneVisuals, pruneGatedScreens } from './prune-visuals.mjs';

const profile = process.env.FINDFIX_PROFILE || 'full';
if (!PROFILES.includes(profile)) { console.error(`[release] unknown FINDFIX_PROFILE ${profile}`); process.exit(1); }
const candidate = process.env.FINDFIX_PERF_CANDIDATE === '1' || process.argv.includes('--candidate');
const problems = [validateSiteUrl(process.env.SITE_URL), ...readinessProblems(undefined, profile).filter((x) => !(candidate && /^performance /.test(x)))].filter(Boolean);
if (problems.length) { console.error(`[release] BLOCKED (${profile}):\n  - ${problems.join('\n  - ')}`); process.exit(1); }
const out = process.env.FINDFIX_OUT_DIR || (candidate ? 'dist-candidate' : 'dist');
const env = { ...process.env, FINDFIX_OUT_DIR: out, FINDFIX_PERF_CANDIDATE: candidate ? '1' : '', FINDFIX_RELEASE: 'production', PUBLIC_FINDFIX_RELEASE: 'production', FINDFIX_PROFILE: profile, PUBLIC_FINDFIX_PROFILE: profile };
const r = spawnSync('npx', ['astro', 'build'], { stdio: 'inherit', shell: true, env });
if (r.status !== 0) process.exit(r.status ?? 1);
const pruned = pruneVisuals(out); // FF-WEB-VISUAL-002: unreleased visuals never ship
console.log(`[release] visuals: ${pruned.kept.length} released, ${pruned.removed.length} unreleased file(s) removed`);
const gatedScreens = await pruneGatedScreens(out);
console.log(`[release] application screens gated on pricing approval removed: ${gatedScreens.length}`);
// A performance candidate is served from a temporary URL: never indexable, whatever the host does.
writeFileSync(join(out, '_headers'), headersFile(out, { turnstile: Boolean(process.env.PUBLIC_TURNSTILE_SITE_KEY) }).replace('/*\n', candidate ? '/*\n  X-Robots-Tag: noindex, nofollow\n' : '/*\n'));
let commit = null; try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a git checkout */ }
const performance = performanceStatus(undefined, profile);
console.log(`[release] performance: ${performance}`);
writeFileSync(join(out, '.release.json'), JSON.stringify({ profile, candidate, performance, site: new URL(process.env.SITE_URL).origin, commit, builtAt: new Date().toISOString() }, null, 2));
console.log(`[release] ${profile}${candidate ? ' (performance candidate)' : ''} build ready in ${out}`);
