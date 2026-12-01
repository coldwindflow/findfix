// Cloudflare Pages deployment of the INFORMATIONAL website (FINDFIX-PUBLIC-LAUNCH-001). Free Pages plan; nothing is purchased.
// Needs CLOUDFLARE_API_TOKEN (Account: Cloudflare Pages Edit · Zone findfix.net: Zone Read, DNS Edit, Single Redirect Edit) and
// CLOUDFLARE_ACCOUNT_ID. The token is read from the environment only and never printed or written.
//
//   node scripts/deploy-cloudflare.mjs check                      read-only: token, zone, existing apex/www DNS records, project
//   node scripts/deploy-cloudflare.mjs candidate --dir dist-candidate   preview branch (https://candidate.<project>.pages.dev, not indexed)
//   node scripts/deploy-cloudflare.mjs production --dir dist      main branch + findfix.net / www.findfix.net + www→apex redirect
//   node scripts/deploy-cloudflare.mjs list | rollback <deployment-id>
// Production refuses: a candidate build, a build of another profile/site, or missing/failed isolated performance evidence.
// DNS: creates the apex/www CNAME only when the name has NO record; any existing record is left untouched and the run stops.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { perfEvidenceProblem, performanceDeferred } from './release.mjs';

const PROJECT = process.env.CF_PAGES_PROJECT || 'findfix-web';
const ZONE = 'findfix.net', APEX = 'findfix.net', WWW = 'www.findfix.net';
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
const token = process.env.CLOUDFLARE_API_TOKEN, account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) { console.error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required (see header).'); process.exit(2); }

async function cf(method, path, body) {
  const r = await fetch('https://api.cloudflare.com/client/v4' + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok && j.success !== false, result: j.result, errors: (j.errors || []).map((e) => `${e.code} ${e.message}`) };
}
const die = (m) => { console.error('[deploy] STOP: ' + m); process.exit(1); };
const zoneId = async () => { const z = await cf('GET', `/zones?name=${ZONE}`); if (!z.ok || !z.result?.length) die(`zone ${ZONE} not visible to this token (${z.errors.join('; ')})`); return z.result[0].id; };
const records = async (zid, name) => (await cf('GET', `/zones/${zid}/dns_records?name=${name}`)).result || [];

async function check() {
  const v = await cf('GET', '/user/tokens/verify'); console.log('token:', v.ok ? v.result.status : 'INVALID ' + v.errors.join('; '));
  const zid = await zoneId(); console.log('zone:', ZONE, 'ok');
  for (const n of [APEX, WWW]) { const rs = await records(zid, n); console.log(`dns ${n}:`, rs.length ? rs.map((r) => `${r.type} → ${r.content}${r.proxied ? ' (proxied)' : ''}`).join(', ') : 'none'); }
  const p = await cf('GET', `/accounts/${account}/pages/projects/${PROJECT}`); console.log('pages project:', p.ok ? `${PROJECT} (${p.result.subdomain})` : 'not created yet');
  return zid;
}
function assertBuild(dir, wantCandidate) {
  const f = join(dir, '.release.json'); if (!existsSync(f)) die(`${dir} is not a production build (no .release.json)`);
  const m = JSON.parse(readFileSync(f, 'utf8'));
  if (m.profile !== 'informational' || m.site !== `https://${APEX}`) die(`build profile/site is ${m.profile} ${m.site}; expected informational https://${APEX}`);
  if (Boolean(m.candidate) !== wantCandidate) die(wantCandidate ? 'expected a performance candidate build' : 'a performance CANDIDATE build cannot go to production');
  if (!existsSync(join(dir, '_headers'))) die('security headers file missing');
  return m;
}
async function ensureProject() {
  const p = await cf('GET', `/accounts/${account}/pages/projects/${PROJECT}`);
  if (p.ok) return p.result;
  const c = await cf('POST', `/accounts/${account}/pages/projects`, { name: PROJECT, production_branch: 'main' });
  if (!c.ok) die('cannot create Pages project: ' + c.errors.join('; '));
  return c.result;
}
function upload(dir, branch) {
  const r = spawnSync('npx', ['--yes', 'wrangler@4', 'pages', 'deploy', dir, '--project-name', PROJECT, '--branch', branch, '--commit-dirty=true'], { stdio: 'inherit', shell: true, env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } });
  if (r.status !== 0) die('wrangler pages deploy failed');
}

if (cmd === 'check') await check();
else if (cmd === 'candidate') {
  const dir = opt('--dir', 'dist-candidate'); assertBuild(dir, true); const proj = await ensureProject(); upload(dir, 'candidate');
  console.log(`[deploy] candidate: https://candidate.${proj.subdomain} — next: npm run perf:isolated -- https://candidate.${proj.subdomain}`);
} else if (cmd === 'production') {
  const dir = opt('--dir', 'dist'); assertBuild(dir, false);
  const perfFile = new URL('../docs/perf-evidence.json', import.meta.url);
  const perf = perfEvidenceProblem(existsSync(perfFile) ? JSON.parse(readFileSync(perfFile, 'utf8')) : null);
  if (perf && !performanceDeferred(undefined, 'informational')) die(perf);
  if (perf) console.log('[deploy] performance: DEFERRED / UNVERIFIED (Founder decision, informational profile only) — ' + perf);
  const zid = await check(); const proj = await ensureProject();
  for (const n of [APEX, WWW]) { const rs = await records(zid, n); if (rs.length && !rs.every((r) => r.type === 'CNAME' && r.content === proj.subdomain)) die(`${n} already has DNS records (${rs.map((r) => r.type + ' ' + r.content).join(', ')}); not changing unrelated records — Founder decides`); }
  upload(dir, 'main');
  for (const n of [APEX, WWW]) {
    const d = await cf('POST', `/accounts/${account}/pages/projects/${PROJECT}/domains`, { name: n });
    if (!d.ok && !d.errors.join(' ').includes('already')) die(`attach ${n}: ${d.errors.join('; ')}`);
    // Pages creates the proxied CNAME itself for a zone in the same account; with a DNS-write token we create it if it is still absent.
    if (!(await records(zid, n)).length) { const c = await cf('POST', `/zones/${zid}/dns_records`, { type: 'CNAME', name: n, content: proj.subdomain, proxied: true, comment: 'FindFix website (Cloudflare Pages) — FINDFIX-PUBLIC-LAUNCH-001' }); console.log(c.ok ? `[deploy] DNS ${n} CNAME → ${proj.subdomain} (proxied)` : `[deploy] DNS ${n}: not created by this token (${c.errors.join('; ')}) — Pages domain status decides`); }
  }
  for (const n of [APEX, WWW]) { const d = await cf('GET', `/accounts/${account}/pages/projects/${PROJECT}/domains/${n}`); console.log(`[deploy] domain ${n}: ${d.result?.status ?? 'unknown'}${d.result?.verification_data?.error_message ? ' — ' + d.result.verification_data.error_message : ''}; dns: ${(await records(zid, n)).map((r) => r.type + ' → ' + r.content).join(', ') || 'none yet'}`); }
  // www → apex, path and query kept: a route-bound Worker (workers/www-redirect) — runs only for www.findfix.net/*.
  const w = spawnSync('npx', ['--yes', 'wrangler@4', 'deploy'], { cwd: fileURLToPath(new URL('../workers/www-redirect/', import.meta.url)), stdio: 'inherit', shell: true, env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } });
  console.log(w.status === 0 ? '[deploy] www → apex redirect Worker deployed on www.findfix.net/*' : '[deploy] WARNING redirect Worker not deployed');
  console.log('[deploy] production deployed. Verify: BASE=https://findfix.net WWW=https://www.findfix.net npm run smoke:public');
} else if (cmd === 'list') {
  const l = await cf('GET', `/accounts/${account}/pages/projects/${PROJECT}/deployments?env=production`);
  for (const d of l.result || []) console.log(d.id, d.created_on, d.deployment_trigger?.metadata?.commit_hash || '', d.latest_stage?.status, d.url);
} else if (cmd === 'rollback') {
  const id = rest[0]; if (!/^[0-9a-f-]{36}$/.test(id || '')) die('rollback needs a deployment id from `list`');
  const r = await cf('POST', `/accounts/${account}/pages/projects/${PROJECT}/deployments/${id}/rollback`);
  console.log(r.ok ? `[deploy] production rolled back to ${id}` : '[deploy] rollback failed: ' + r.errors.join('; '));
} else { console.error('usage: check | candidate [--dir d] | production [--dir d] | list | rollback <id>'); process.exit(2); }
