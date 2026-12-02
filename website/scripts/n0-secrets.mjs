// Secret handling for N0 activation (FINDFIX-WEB-INFRA-001). Secrets live ONLY in %USERPROFILE%/.findfix/ (outside the repository)
// and in Cloudflare / the N0 origin. This script never prints a secret: only a short SHA-256 fingerprint, so both sides can be compared.
//   node scripts/n0-secrets.mjs generate <production|staging>      create the edge key (and the staging Basic-auth pair) if absent
//   node scripts/n0-secrets.mjs fingerprint <production|staging>   show fingerprints (compare with the origin operator's)
//   node scripts/n0-secrets.mjs put <production|staging> --confirm send to the Worker via stdin (`wrangler secret put`)
// NOTE `put` creates a new Worker version (Cloudflare applies secrets immediately) — it is an activation step, Founder-authorized only.
// The SAME edge key must be installed on the origin as N0_EDGE_KEY (Core); hand it over through a password manager, never by chat/e-mail.
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DIR = join(homedir(), '.findfix');
export const files = (env) => ({ edge: join(DIR, `n0-edge-key.${env}`), basic: join(DIR, 'staging-basic-auth') });
export const fingerprint = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
export const newEdgeKey = () => randomBytes(32).toString('hex'); // 64 hex = the format workers/site and the origin require
export const newBasicAuth = () => `findfix-staging:${randomBytes(24).toString('base64url')}`;
const read = (f) => readFileSync(f, 'utf8').trim();

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, env] = process.argv.slice(2);
  if (!['generate', 'fingerprint', 'put'].includes(cmd) || !['production', 'staging'].includes(env)) { console.error('usage: node scripts/n0-secrets.mjs <generate|fingerprint|put> <production|staging> [--confirm]'); process.exit(2); }
  const f = files(env);
  const wanted = [['N0_EDGE_KEY', f.edge, newEdgeKey], ...(env === 'staging' ? [['STAGING_BASIC_AUTH', f.basic, newBasicAuth]] : [])];
  if (cmd === 'generate') {
    mkdirSync(DIR, { recursive: true });
    for (const [name, file, make] of wanted) {
      if (existsSync(file)) { console.log(`${name}: exists (${fingerprint(read(file))}) — not replaced; delete the file to rotate`); continue; }
      writeFileSync(file, make() + '\n', { mode: 0o600 });
      console.log(`${name}: created ${file} (fingerprint ${fingerprint(read(file))})`);
    }
  } else if (cmd === 'fingerprint') {
    for (const [name, file] of wanted) console.log(`${name}: ${existsSync(file) ? fingerprint(read(file)) : 'missing'}`);
  } else {
    if (!process.argv.includes('--confirm')) { console.error('refused: `put` changes the live Worker configuration; add --confirm only with Founder authorization'); process.exit(1); }
    const cwd = join(dirname(fileURLToPath(import.meta.url)), '..', 'workers', 'site');
    for (const [name, file] of wanted) {
      if (!existsSync(file)) { console.error(`${name}: missing — run generate first`); process.exit(1); }
      const args = ['wrangler@4', 'secret', 'put', name, ...(env === 'staging' ? ['-c', 'wrangler.staging.toml'] : [])];
      const r = spawnSync('npx', args, { cwd, input: read(file), stdio: ['pipe', 'inherit', 'inherit'], shell: true });
      if (r.status !== 0) process.exit(r.status ?? 1);
      console.log(`${name}: installed on ${env} (fingerprint ${fingerprint(read(file))})`);
    }
  }
}
