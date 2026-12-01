// Release gate shared by astro.config.mjs, build-production.mjs and tests.
//   FINDFIX_RELEASE unset             → preview build (noindex, robots Disallow, review slots visible)
//   FINDFIX_RELEASE=production        → URL gate + product-claim/readiness gate (strict)
//   FINDFIX_RELEASE=production-dryrun → URL gate only; used by tests to inspect production output. Never deploy it.
import { features, products } from '../src/config/features.mjs';
import { company, legal, prelaunch } from '../src/config/release.mjs';
import { pricing } from '../src/config/pricing.mjs';
import { modules } from '../src/content/modules.mjs';
import { products as productContent } from '../src/content/products.mjs';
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
export function readinessProblems(cfg = { features, products, company, legal, prelaunch, pricing, modules, productContent, home, faqs }) {
  const p = [];
  const visible = cfg.modules.filter((m) => cfg.features[m.id]?.visible);
  for (const m of visible) if (cfg.features[m.id].status !== 'live') p.push(`feature "${m.id}" is shown on the site but its status is "${cfg.features[m.id].status}", not "live"`);
  for (const pr of cfg.productContent.filter((x) => cfg.products[x.id]?.visible)) if (cfg.products[pr.id].status !== 'live') p.push(`product "${pr.id}" is shown on the site but its status is "${cfg.products[pr.id].status}", not "live"`);
  const statusOf = (id) => (cfg.features[id] ?? cfg.products[id])?.status;
  const claims = [...cfg.home.pillars, ...cfg.faqs].filter((c) => c.requires);
  for (const c of claims) for (const id of c.requires) if (statusOf(id) !== 'live') p.push(`claim "${c.title || c.q}" requires "${id}" to be live`);
  if (!cfg.prelaunch.waitlistApproved) p.push('pre-registration not approved: privacy notice, legal basis, retention and marketing wording (src/config/release.mjs → prelaunch.waitlistApproved)');
  if (!cfg.prelaunch.productScreensApproved) p.push('product screenshots (FINDFIX-UAT-001) not accepted by the Founder (src/config/release.mjs → prelaunch.productScreensApproved)');
  if (!cfg.prelaunch.foundingTermsApproved) p.push('Founding Technician 1000 terms not approved (src/config/release.mjs → prelaunch.foundingTermsApproved)');
  if (!(cfg.company.email || cfg.company.phone || cfg.company.lineId)) p.push('no confirmed public contact channel (src/config/release.mjs → company)');
  if (!cfg.legal.approved) p.push('legal documents not approved (src/config/release.mjs → legal.approved)');
  if (!['plans', 'contact'].includes(cfg.pricing.mode)) p.push('pricing mode not decided (src/config/pricing.mjs → mode)');
  if (cfg.pricing.mode === 'plans' && cfg.pricing.plans.length === 0) p.push('pricing mode "plans" but no plans configured');
  for (const id of cfg.pricing.core) if (!cfg.features[id]?.visible) p.push(`pricing includes hidden module "${id}"`);
  return p;
}

// Triage of readiness problems (N0-WEB-FINAL). Classification only: EVERY problem still blocks a production build.
//   n0       mandatory before the N0 pre-registration site goes public
//   founder  a Founder decision that does not by itself block N0 (the site can ship without the item)
//   launch   full product launch: shown products/modules are disclosed as not yet open on every page
export const TIERS = { n0: 'Mandatory N0 release blocker', founder: 'Founder approval required', launch: 'Full product launch requirement', optional: 'Optional improvement' };
export function classifyProblem(msg) {
  if (/^claim /.test(msg)) return 'n0'; // present-tense claims must be verified, qualified or hidden before N0
  if (/^(feature|product) ".*" is shown/.test(msg)) return 'launch';
  if (/product screenshots/.test(msg)) return 'founder'; // N0 can ship with the abstract visuals instead
  return 'n0'; // pre-registration approval, Founding terms, contact channel, legal, pricing mode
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
