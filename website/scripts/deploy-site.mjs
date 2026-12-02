// Guarded production deploy of the INFORMATIONAL site to findfix.net (Cloudflare Worker static assets, workers/site).
//   SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production   then   npm run deploy:site
// Refuses unless dist is a clean informational production build of the current commit (not a candidate, right site), then deploys,
// runs the no-override public accessibility check, and prints the rollback command. Wrangler uses its own login (never printed).
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Pure guard (unit-tested): returns the reasons a build must NOT be deployed to production. Empty array = OK. */
export function deployProblems(meta, head, dirty, expectedSite = 'https://findfix.net') {
  const p = [];
  if (!meta) return ['dist/.release.json missing: run `npm run build:production` first'];
  if (meta.profile !== 'informational') p.push(`profile is "${meta.profile}", only the informational profile may be deployed by this script (N0/full need their own authorization)`);
  if (meta.candidate) p.push('this is a performance CANDIDATE build');
  if (meta.site !== expectedSite) p.push(`built for ${meta.site}, expected ${expectedSite}`);
  if (meta.commit !== head) p.push(`dist was built from ${meta.commit}, HEAD is ${head}: rebuild`);
  if (dirty) p.push('working tree has uncommitted changes under website/: commit first so the deployed build is reproducible');
  return p;
}

if (process.argv[1]?.endsWith('deploy-site.mjs')) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const metaFile = `${root}dist/.release.json`;
  const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : null;
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  const problems = deployProblems(meta, git('rev-parse', '--short', 'HEAD'), git('status', '--porcelain', '--', '.') !== '');
  if (problems.length) { console.error('[deploy] REFUSED:\n  - ' + problems.join('\n  - ')); process.exit(1); }
  console.log(`[deploy] deploying ${meta.profile} build ${meta.commit} (${meta.performance}) to findfix.net`);
  const w = spawnSync('npx', ['--yes', 'wrangler@4', 'deploy'], { cwd: `${root}workers/site`, stdio: 'inherit', shell: true });
  if (w.status !== 0) { console.error('[deploy] wrangler deploy failed — production unchanged or partially updated: run `npx wrangler@4 deployments list` in workers/site'); process.exit(1); }
  const c = spawnSync(process.execPath, [`${root}tests/public-access.mjs`], { stdio: 'inherit' });
  console.log(c.status === 0 ? '[deploy] public accessibility check PASSED' : '[deploy] public accessibility check FAILED — roll back: cd workers/site && npx wrangler@4 deployments list && npx wrangler@4 rollback <previous-version-id>');
  process.exit(c.status ?? 1);
}
