// Release gate shared by astro.config.mjs, build-production.mjs and tests.
//   FINDFIX_RELEASE unset             → preview build (noindex, robots Disallow, review slots visible)
//   FINDFIX_RELEASE=production        → URL gate + readiness gate for FINDFIX_PROFILE (default: full)
//   FINDFIX_RELEASE=production-dryrun → URL gate only; used by tests to inspect production output. Never deploy it.
//
// Release profiles (FINDFIX-PUBLIC-LAUNCH-001 §7). Each profile is a SUPERSET of the one before it:
//   informational  A — commercial website only: truthful pre-launch content, no personal-data collection, security headers,
//                      production URL, performance evidence from an isolated runner. Unfinished products may be shown only as
//                      disclosed pre-launch (every page states it; claims use their pre-launch wording).
//   n0             B — A + pre-registration: legal, registration terms, retention, privacy notice, campaign wording, contact,
//                      verified production OTP delivery, independent security review, secure infrastructure, Founder authorization.
//   full           C — B + every shown module/product and every claim LIVE, product screens accepted, pricing decided (unchanged rules).
import { existsSync, readFileSync } from 'node:fs';
import { features, products } from '../src/config/features.mjs';
import { company, legal, prelaunch, deferrals } from '../src/config/release.mjs';
import { pricing } from '../src/config/pricing.mjs';
import { modules } from '../src/content/modules.mjs';
import { products as productContent } from '../src/content/products.mjs';
import { home, faqs } from '../src/content/site.mjs';

const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.(local|localhost|internal|test|invalid|example)$)/i;
export const PROFILES = ['informational', 'n0', 'full'];
export const PERF_GATE = { runs: 3, perf: 90, tbt: 200, lcp: 2500, cls: 0.1 };
const PERF_FILE = new URL('../docs/perf-evidence.json', import.meta.url);
const HEADERS_SCRIPT = new URL('./gen-headers.mjs', import.meta.url);

export function validateSiteUrl(raw) {
  if (!raw) return 'SITE_URL is required for a production build (the founder-confirmed public https origin).';
  let u;
  try { u = new URL(raw); } catch { return `SITE_URL is not a valid URL: ${raw}`; }
  if (u.protocol !== 'https:') return `SITE_URL must use https: ${raw}`;
  if (LOCAL.test(u.hostname) || !u.hostname.includes('.')) return `SITE_URL must be a public domain, not a local/private/placeholder host: ${u.hostname}`;
  if (u.pathname !== '/' || u.search || u.hash) return `SITE_URL must be an origin only (no path, query or hash): ${raw}`;
  return null;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
/** Performance evidence must come from an isolated runner (never this dev machine) and meet the unchanged gate. */
export function perfEvidenceProblem(ev) {
  if (!ev) return 'performance evidence from an isolated runner is missing (docs/perf-evidence.json — npm run perf:isolated against a deployed candidate)';
  if (!ev.runner?.isolated || /dev|local/i.test(ev.runner?.kind ?? '')) return 'performance evidence is not from an isolated runner';
  const runs = (ev.runs ?? []).filter((r) => r.formFactor === 'mobile' && r.path === '/');
  if (runs.length < PERF_GATE.runs) return `performance evidence needs ≥${PERF_GATE.runs} mobile homepage runs (has ${runs.length})`;
  const m = { perf: median(runs.map((r) => r.perf)), tbt: median(runs.map((r) => r.tbt)), lcp: median(runs.map((r) => r.lcp)), cls: median(runs.map((r) => r.cls)) };
  if (m.perf < PERF_GATE.perf || m.tbt > PERF_GATE.tbt || m.lcp > PERF_GATE.lcp || m.cls > PERF_GATE.cls) return `performance gate not met on the isolated runner: median perf ${m.perf}, TBT ${m.tbt} ms, LCP ${m.lcp} ms, CLS ${m.cls}`;
  return null;
}
const readPerf = () => (existsSync(PERF_FILE) ? JSON.parse(readFileSync(PERF_FILE, 'utf8')) : null);

const DEFAULTS = () => ({ features, products, company, legal, prelaunch, deferrals, pricing, modules, productContent, home, faqs, perfEvidence: readPerf(), headers: existsSync(HEADERS_SCRIPT) });

/** Every reason the configuration is not ready for `profile`. Empty array = ready. Default profile: full (unchanged behaviour). */
export function readinessProblems(cfg = DEFAULTS(), profile = 'full') {
  if (!PROFILES.includes(profile)) throw new Error(`unknown release profile: ${profile}`);
  const atLeast = (p) => PROFILES.indexOf(profile) >= PROFILES.indexOf(p);
  const p = [];
  const statusOf = (id) => (cfg.features[id] ?? cfg.products[id])?.status;
  const visible = cfg.modules.filter((m) => cfg.features[m.id]?.visible);
  const shownProducts = cfg.productContent.filter((x) => cfg.products[x.id]?.visible);
  const claims = [...cfg.home.pillars, ...cfg.faqs].filter((c) => c.requires);

  // C — full product (unchanged rules)
  if (atLeast('full')) {
    for (const m of visible) if (cfg.features[m.id].status !== 'live') p.push(`feature "${m.id}" is shown on the site but its status is "${cfg.features[m.id].status}", not "live"`);
    for (const pr of shownProducts) if (cfg.products[pr.id].status !== 'live') p.push(`product "${pr.id}" is shown on the site but its status is "${cfg.products[pr.id].status}", not "live"`);
    for (const c of claims) for (const id of c.requires) if (statusOf(id) !== 'live') p.push(`claim "${c.liveTitle || c.title || c.q}" requires "${id}" to be live`);
    if (!cfg.prelaunch.productScreensApproved) p.push('product screenshots (FINDFIX-UAT-001) not accepted by the Founder (src/config/release.mjs → prelaunch.productScreensApproved)');
    if (!['plans', 'contact'].includes(cfg.pricing.mode)) p.push('pricing mode not decided (src/config/pricing.mjs → mode)');
    if (cfg.pricing.mode === 'plans' && cfg.pricing.plans.length === 0) p.push('pricing mode "plans" but no plans configured');
  }
  // B — N0 pre-registration
  if (atLeast('n0')) {
    if (!cfg.prelaunch.waitlistApproved) p.push('pre-registration not approved: privacy notice, legal basis, retention and marketing wording (src/config/release.mjs → prelaunch.waitlistApproved)');
    if (!cfg.legal.approved) p.push('legal documents not approved (src/config/release.mjs → legal.approved)');
    if (!cfg.prelaunch.registrationTermsApproved) p.push('registration terms not approved (prelaunch.registrationTermsApproved)');
    if (!cfg.prelaunch.retentionApproved) p.push('retention policy not approved (prelaunch.retentionApproved)');
    if (!cfg.prelaunch.foundingTermsApproved) p.push('Founding Technician 1000 terms not approved (src/config/release.mjs → prelaunch.foundingTermsApproved)');
    if (!cfg.prelaunch.campaignWordingApproved) p.push('campaign wording not approved (prelaunch.campaignWordingApproved)');
    if (!(cfg.company.email || cfg.company.phone || cfg.company.lineId)) p.push('no confirmed public contact channel (src/config/release.mjs → company)');
    if (!cfg.prelaunch.otpProductionVerified) p.push('production OTP delivery not verified (prelaunch.otpProductionVerified)');
    if (!cfg.prelaunch.securityReviewPassed) p.push('independent security review not passed (prelaunch.securityReviewPassed)');
    if (!cfg.prelaunch.infrastructureVerified) p.push('N0 infrastructure not verified: dedicated N0 database + own signing/hash keys (tests/integration/n0-isolation-check.cjs PASS), N0 edge, 3-route proxy, TLS, n0:readiness PASS on the release host (prelaunch.infrastructureVerified)');
    if (!cfg.prelaunch.registrationAuthorized) p.push('Founder has not authorized real personal-data collection (prelaunch.registrationAuthorized)');
  }
  // A — informational website (applies to every production profile)
  for (const c of claims) if (c.requires.some((id) => statusOf(id) !== 'live') && !c.pre) p.push(`claim "${c.title || c.q}" describes a module that is not live and has no truthful pre-launch wording`);
  if (!atLeast('n0') && cfg.prelaunch.registrationAuthorized) p.push('informational profile never collects registrations: use the n0 profile once its requirements pass');
  if (cfg.pricing.mode === 'plans' && !atLeast('full')) p.push('prices may only be published with the full product profile');
  if (!cfg.headers) p.push('security headers generator missing (scripts/gen-headers.mjs)');
  const perf = perfEvidenceProblem(cfg.perfEvidence);
  if (perf && !performanceDeferred(cfg, profile)) p.push(perf);
  return p;
}

/** A Founder deferral of the performance evidence applies to the informational profile ONLY and is reported, never passed. */
export function performanceDeferred(cfg = DEFAULTS(), profile) {
  const d = cfg.deferrals?.informationalPerformance;
  return profile === 'informational' && d?.decidedBy === 'Founder' && d?.profile === 'informational' && d?.status === 'DEFERRED_UNVERIFIED';
}
/** Performance status line for build output, .release.json and reports. */
export function performanceStatus(cfg = DEFAULTS(), profile) {
  if (!perfEvidenceProblem(cfg.perfEvidence)) return 'PASSED (isolated runner)';
  return performanceDeferred(cfg, profile) ? `DEFERRED / UNVERIFIED (Founder decision ${cfg.deferrals.informationalPerformance.date})` : 'NOT VERIFIED';
}

// Triage label for `npm run release:check` (classification only; it never removes an item).
export const TIERS = { n0: 'Mandatory N0 release blocker', founder: 'Founder approval required', launch: 'Full product launch requirement', optional: 'Optional improvement' };
export function classifyProblem(msg) {
  if (/^(feature|product) ".*" is shown|^claim ".*" requires|pricing mode|plans configured/.test(msg)) return 'launch';
  if (/product screenshots/.test(msg)) return 'founder';
  return 'n0';
}

export function resolveRelease(env) {
  const mode = env.FINDFIX_RELEASE;
  if (mode !== 'production' && mode !== 'production-dryrun') return { production: false, profile: null, site: 'http://127.0.0.1:3001' };
  const problem = validateSiteUrl(env.SITE_URL);
  if (problem) throw new Error(`[release] ${problem}`);
  const profile = env.FINDFIX_PROFILE || 'full';
  if (!PROFILES.includes(profile)) throw new Error(`[release] unknown FINDFIX_PROFILE ${profile}`);
  if (mode === 'production') {
    // A performance CANDIDATE build (for measuring on an isolated runner) skips only the evidence it is built to produce.
    const candidate = env.FINDFIX_PERF_CANDIDATE === '1';
    const r = readinessProblems(undefined, profile).filter((x) => !(candidate && /^performance /.test(x)));
    if (r.length) throw new Error(`[release] BLOCKED (${profile}) — not ready:\n  - ${r.join('\n  - ')}`);
  }
  return { production: true, profile, site: new URL(env.SITE_URL).origin };
}
