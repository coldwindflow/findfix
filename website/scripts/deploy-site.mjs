// Guarded production deploy to findfix.net (Cloudflare Worker static assets, workers/site).
//   SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production   then   npm run deploy:site
// N0 (only after every N0 gate passed — build:production refuses otherwise — and with Founder authorization):
//   SITE_URL=https://findfix.net FINDFIX_PROFILE=n0 PUBLIC_TURNSTILE_SITE_KEY=<site key> npm run build:production
//   npm run deploy:site -- --n0 --upstream https://n0-origin.findfix.net
// The N0 proxy variables are passed with --var on every N0 deploy (wrangler deploy would otherwise drop dashboard-set vars), and the
// deploy is refused unless the Worker already holds the N0_EDGE_KEY secret. An informational deploy carries no N0 vars → proxy OFF.
// Refuses unless dist is a clean informational production build of the current commit (not a candidate, right site), then deploys,
// runs the no-override public accessibility check, and prints the rollback command. Wrangler uses its own login (never printed).
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Pure guard (unit-tested): returns the reasons a build must NOT be deployed to production. Empty array = OK. */
export function deployProblems(meta, head, dirty, expectedSite = 'https://findfix.net', n0 = null) {
  const p = [];
  if (!meta) return ['dist/.release.json missing: run `npm run build:production` first'];
  if (!n0 && meta.profile !== 'informational') p.push(`profile is "${meta.profile}", only the informational profile may be deployed without --n0 (N0/full need their own authorization)`);
  if (n0) {
    if (meta.profile !== 'n0') p.push(`--n0 needs an n0-profile build (this one is "${meta.profile}")`);
    let u = null; try { u = new URL(n0.upstream); } catch { /* reported below */ }
    if (!u || u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.username || u.hostname === new URL(expectedSite).hostname || /staging/.test(u.hostname)) p.push('--upstream must be the https origin of the PRODUCTION N0 edge (no path, not the site itself, not staging)');
    if (!n0.secrets?.includes('N0_EDGE_KEY')) p.push('the Worker has no N0_EDGE_KEY secret: node scripts/n0-secrets.mjs put production --confirm');
  }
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
  const argv = process.argv.slice(2);
  let n0 = null;
  if (argv.includes('--n0')) {
    const ls = spawnSync('npx', ['--yes', 'wrangler@4', 'secret', 'list', '--format', 'json'], { cwd: `${root}workers/site`, encoding: 'utf8', shell: true });
    let secrets = []; try { secrets = JSON.parse(ls.stdout).map((s) => s.name); } catch { /* reported by the guard */ }
    n0 = { upstream: argv[argv.indexOf('--upstream') + 1], secrets };
  }
  const problems = deployProblems(meta, git('rev-parse', '--short', 'HEAD'), git('status', '--porcelain', '--', '.') !== '', 'https://findfix.net', n0);
  if (problems.length) { console.error('[deploy] REFUSED:\n  - ' + problems.join('\n  - ')); process.exit(1); }
  console.log(`[deploy] deploying ${meta.profile} build ${meta.commit} (${meta.performance}) to findfix.net`);
  const vars = n0 ? ['--var', 'N0_ENABLED:true', '--var', `N0_UPSTREAM:${n0.upstream}`, '--var', 'SITE_ORIGIN:https://findfix.net'] : [];
  const w = spawnSync('npx', ['--yes', 'wrangler@4', 'deploy', ...vars], { cwd: `${root}workers/site`, stdio: 'inherit', shell: true });
  if (w.status !== 0) { console.error('[deploy] wrangler deploy failed — production unchanged or partially updated: run `npx wrangler@4 deployments list` in workers/site'); process.exit(1); }
  const c = spawnSync(process.execPath, [`${root}tests/public-access.mjs`], { stdio: 'inherit' });
  console.log(c.status === 0 ? '[deploy] public accessibility check PASSED' : '[deploy] public accessibility check FAILED — roll back: cd workers/site && npx wrangler@4 deployments list && npx wrangler@4 rollback <previous-version-id>');
  process.exit(c.status ?? 1);
}
