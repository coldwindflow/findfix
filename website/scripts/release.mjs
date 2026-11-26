// Release gate shared by astro.config.mjs, build-production.mjs and tests.
//   FINDFIX_RELEASE unset             → preview build (noindex, robots Disallow, review slots visible)
//   FINDFIX_RELEASE=production        → URL gate + product-claim/readiness gate (strict)
//   FINDFIX_RELEASE=production-dryrun → URL gate only; used by tests to inspect production output. Never deploy it.
import { features } from '../src/config/features.mjs';
import { company, legal } from '../src/config/release.mjs';
import { pricing } from '../src/config/pricing.mjs';
import { modules } from '../src/content/modules.mjs';
import { home, faqs } from '../src/content/site.mjs';

const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.(local|localhost|internal|test|invalid|example)$)/i;

export function validateSiteUrl(raw) {
  if (!raw) return 'SITE_URL is required for a production build (the founder-confirmed public https origin).';
  let u;
  try { u = new URL(raw); } catch { return `SITE_URL is not a valid URL: ${raw}`; }
  if (u.protocol !== 'https:') return `SITE_URL must use https: ${raw}`;
  if (LOCAL.test(u.hostname) || !u.hostname.includes('.')) return `SITE_URL must be a public domain, not a local/private/placeholder host: ${u.hostname}`;
  if (u.pathname !== '/' || u.search || u.hash) return `SITE_URL must be an origin only (no path, query or hash): ${raw}`;
  return null;
}

/** Every reason the current configuration is not ready for a public launch. Empty array = ready. */
export function readinessProblems(cfg = { features, company, legal, pricing, modules, home, faqs }) {
  const p = [];
  const visible = cfg.modules.filter((m) => cfg.features[m.id]?.visible);
  for (const m of visible) if (cfg.features[m.id].status !== 'live') p.push(`feature "${m.id}" is shown on the site but its status is "${cfg.features[m.id].status}", not "live"`);
  const claims = [...cfg.home.pillars, ...cfg.faqs].filter((c) => c.requires);
  for (const c of claims) for (const id of c.requires) if (cfg.features[id]?.status !== 'live') p.push(`claim "${c.title || c.q}" requires "${id}" to be live`);
  if (!(cfg.company.email || cfg.company.phone || cfg.company.lineId)) p.push('no confirmed public contact channel (src/config/release.mjs → company)');
  if (!cfg.legal.approved) p.push('legal documents not approved (src/config/release.mjs → legal.approved)');
  if (!['plans', 'contact'].includes(cfg.pricing.mode)) p.push('pricing mode not decided (src/config/pricing.mjs → mode)');
  if (cfg.pricing.mode === 'plans' && cfg.pricing.plans.length === 0) p.push('pricing mode "plans" but no plans configured');
  for (const id of cfg.pricing.core) if (!cfg.features[id]?.visible) p.push(`pricing includes hidden module "${id}"`);
  return p;
}

export function resolveRelease(env) {
  const mode = env.FINDFIX_RELEASE;
  if (mode !== 'production' && mode !== 'production-dryrun') return { production: false, site: 'http://127.0.0.1:3001' };
  const problem = validateSiteUrl(env.SITE_URL);
  if (problem) throw new Error(`[release] ${problem}`);
  if (mode === 'production') {
    const r = readinessProblems();
    if (r.length) throw new Error(`[release] BLOCKED — not ready for launch:\n  - ${r.join('\n  - ')}`);
  }
  return { production: true, site: new URL(env.SITE_URL).origin };
}
