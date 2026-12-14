// Configuration contracts: content, media, features, pricing, CTA, integration and release stay separate and honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { modules, byId } from '../src/content/modules.mjs';
import { home, faqs } from '../src/content/site.mjs';
import { features, products as productStatus, STATUSES } from '../src/config/features.mjs';
import { products } from '../src/content/products.mjs';
import { prelaunch, deferrals } from '../src/config/release.mjs';
import { media, moduleMedia, productScreens, screenNotes, screenSource } from '../src/config/media.mjs';
import { integration, applicantKinds, enabledKinds } from '../src/config/integration.mjs';
import { pricing } from '../src/config/pricing.mjs';
import { ctas } from '../src/config/cta.mjs';
import { company, legal } from '../src/config/release.mjs';
import { readinessProblems, classifyProblem, TIERS, resolveRelease, perfEvidenceProblem, PERF_GATE, performanceDeferred, performanceStatus } from '../scripts/release.mjs';

const vizNames = [...readFileSync(new URL('../src/components/viz/Viz.astro', import.meta.url), 'utf8').matchAll(/name === '(\w+)'/g)].map((m) => m[1]);
const dist = (f) => readFileSync(new URL(`../dist/${f}.html`, import.meta.url), 'utf8');

test('every module has a feature entry with a valid status, and vice versa', () => {
  for (const m of modules) assert.ok(STATUSES.includes(features[m.id]?.status), `module ${m.id}`);
  for (const id of Object.keys(features)) assert.ok(byId[id], `features.${id} has no content`);
});

test('media: abstract visuals resolve; screenshots must be real files', () => {
  for (const [id, m] of Object.entries(media)) {
    assert.ok(m.alt?.length > 8, `${id} alt`);
    if (m.kind === 'abstract') assert.ok(vizNames.includes(m.viz), `${id}: unknown viz ${m.viz}`);
    else if (m.kind === 'screenshot') { assert.ok(existsSync(new URL('../public' + m.src, import.meta.url)), `${id}: missing ${m.src}`); assert.ok(m.width && m.height); }
    else assert.fail(`${id}: kind ${m.kind}`);
  }
  for (const [mod, id] of Object.entries(moduleMedia)) { assert.ok(byId[mod], mod); assert.ok(media[id], id); }
});

test('CTAs that depend on Core Platform or unconfirmed facts are not rendered', () => {
  const html = ['index', 'features', 'pricing', 'contact', 'about', 'faq', 'solutions', 'how-it-works', 'founding', 'marketplace', 'business', 'register'].map(dist).join('\n');
  for (const [id, c] of Object.entries(ctas)) if (!c.ready()) assert.ok(!html.includes(`>${c.label}<`), `CTA "${id}" rendered while not ready`);
});

test('homepage is driven by content/config: visible chapter modules and pillars render', () => {
  const h = dist('index');
  for (const c of home.chapters) if (features[c.module].visible) assert.ok(h.includes(byId[c.module].title), c.module);
  for (const p of home.pillars) assert.ok(h.includes(p.title), p.title);
  for (const m of modules.filter((x) => !features[x.id].visible)) assert.ok(!h.includes(`>${m.title}<`), `hidden module ${m.id} rendered`);
});

test('pricing: no amounts invented; included modules are visible ones', () => {
  if (pricing.mode !== 'plans') assert.equal(pricing.plans.length, 0);
  for (const id of pricing.core) assert.ok(features[id]?.visible, id);
});

test('release gate reports every unverified claim and missing launch fact (current config is NOT launch-ready)', () => {
  const p = readinessProblems();
  assert.ok(p.some((x) => x.includes('not "live"')), 'feature claims');
  assert.ok(p.some((x) => x.includes('contact')), 'contact');
  assert.ok(p.some((x) => x.includes('legal')), 'legal');
  assert.ok(p.some((x) => x.includes('pricing')), 'pricing');
  assert.ok(p.some((x) => x.includes('product "marketplace"')), 'product claims');
  assert.ok(p.some((x) => x.includes('pre-registration not approved')), 'waitlist approval');
  assert.ok(p.some((x) => x.includes('Founding Technician 1000')), 'founding terms');
});

test('product family: content and status agree; media resolves; copy makes no forbidden claims', () => {
  for (const pr of products) { assert.ok(STATUSES.includes(productStatus[pr.id]?.status), pr.id); assert.ok(media[pr.media], pr.id + ' media'); }
  for (const id of Object.keys(productStatus)) assert.ok(products.some((x) => x.id === id), id + ' has no content');
  const text = JSON.stringify(products);
  assert.ok(!/(฿|\d\s*บาท|รีวิว|\d\s*ดาว|ยืนยันตัวตนแล้ว|รับชำระเงินออนไลน์|การันตี|ฟรีตลอด)/.test(text), 'forbidden claim in product copy');
  assert.equal(prelaunch.waitlistApproved, false); assert.equal(prelaunch.foundingTermsApproved, false);
});

test('release gate passes for a complete, verified configuration', () => {
  const live = Object.fromEntries(Object.entries(features).map(([k, v]) => [k, { ...v, status: v.visible ? 'live' : v.status }]));
  const liveProducts = Object.fromEntries(Object.entries(productStatus).map(([k, v]) => [k, { ...v, status: 'live' }]));
  const p = readinessProblems({ ...allGranted(), features: live, products: liveProducts }, 'full');
  assert.deepEqual(p, []);
});

// Fixtures for the release-profile tests (never the real config: nothing here is granted in src/config).
const GOOD_PERF = { runner: { kind: 'pagespeed-insights', isolated: true }, runs: [1, 2, 3].map(() => ({ formFactor: 'mobile', path: '/', perf: 95, tbt: 120, lcp: 1800, cls: 0.01 })) };
const allGranted = () => ({ features, products: productStatus, modules, productContent: products, home, faqs, headers: true, perfEvidence: GOOD_PERF,
  company: { ...company, email: 'x@y.z' }, legal: { ...legal, approved: true }, pricing: { ...pricing, mode: 'contact' },
  prelaunch: Object.fromEntries(Object.keys(prelaunch).map((k) => [k, true])) });

test('release profiles: informational passes; stale performance evidence is never reused; the Founder deferral never extends to N0/full', () => {
  assert.deepEqual(readinessProblems(undefined, 'informational'), []);
  // FF-WEB-V5-COMMERCIAL-001: the 2026-12-02 isolated evidence (b1a5bda) predates the redesign and is archived, never reused.
  // Until new isolated evidence exists the informational status is the Founder deferral, reported as unverified.
  if (!existsSync(new URL('../docs/perf-evidence.json', import.meta.url))) {
    assert.match(performanceStatus(undefined, 'informational'), /^DEFERRED \/ UNVERIFIED/);
    assert.ok(readinessProblems(undefined, 'n0').some((x) => /^performance/.test(x)), 'N0 needs new isolated evidence');
  } else assert.equal(performanceStatus(undefined, 'informational'), 'PASSED (isolated runner)');
  const base = { ...allGranted(), prelaunch, perfEvidence: null, company, legal, pricing };
  assert.ok(readinessProblems({ ...base, deferrals: {} }, 'informational').some((x) => /^performance evidence/.test(x)), 'without the deferral the informational gate blocks');
  assert.ok(readinessProblems({ ...base, deferrals }, 'n0').some((x) => /^performance evidence/.test(x)), 'the deferral never applies to N0');
  assert.ok(readinessProblems({ ...base, deferrals }, 'full').some((x) => /^performance evidence/.test(x)), 'the deferral never applies to full');
  assert.equal(performanceDeferred({ deferrals: { informationalPerformance: { ...deferrals.informationalPerformance, profile: 'n0' } } }, 'informational'), false);
  assert.equal(performanceStatus({ ...base, deferrals, perfEvidence: GOOD_PERF }, 'informational'), 'PASSED (isolated runner)');
});

test('release profiles: N0 adds every pre-registration requirement and grants none of them', () => {
  const n0 = readinessProblems(undefined, 'n0');
  for (const k of ['pre-registration not approved', 'legal documents', 'registration terms', 'retention policy', 'Founding Technician 1000', 'campaign wording', 'contact channel', 'production OTP delivery', 'independent security review', 'N0 infrastructure', 'Founder has not authorized']) assert.ok(n0.some((x) => x.includes(k)), k);
  assert.ok(!n0.some((x) => /^(feature|product) ".*" is shown/.test(x)), 'N0 does not require transactional products to be live');
  for (const [k, v] of Object.entries(prelaunch)) assert.equal(v, false, `prelaunch.${k} must not be granted in the repository`);
});

test('release profiles: N0 cannot bypass the full-product gate (superset rule)', () => {
  const cfg = { ...allGranted(), prelaunch: { ...allGranted().prelaunch, productScreensApproved: false } };
  assert.deepEqual(readinessProblems(cfg, 'n0'), [], 'every N0 item granted → N0 passes');
  const full = readinessProblems(cfg, 'full');
  assert.ok(full.some((x) => /^feature ".*" is shown/.test(x)) && full.some((x) => /^product ".*" is shown/.test(x)) && full.some((x) => /^claim ".*" requires/.test(x)) && full.some((x) => x.includes('product screenshots')), 'full still requires live modules, products, claims and accepted screens');
  for (const prof of ['informational', 'n0']) for (const x of readinessProblems(undefined, prof)) assert.ok(readinessProblems(undefined, 'full').includes(x), `${prof} item missing from full: ${x}`);
  assert.throws(() => resolveRelease({ FINDFIX_RELEASE: 'production', FINDFIX_PROFILE: 'n0', SITE_URL: 'https://findfix.net' }), /BLOCKED \(n0\)/);
  assert.deepEqual(resolveRelease({ FINDFIX_RELEASE: 'production', FINDFIX_PROFILE: 'informational', SITE_URL: 'https://findfix.net' }), { production: true, profile: 'informational', site: 'https://findfix.net' }, 'informational resolves only via the recorded deferral (tested above)');
  assert.throws(() => resolveRelease({ FINDFIX_RELEASE: 'production', FINDFIX_PROFILE: 'admin', SITE_URL: 'https://findfix.net' }), /unknown FINDFIX_PROFILE/);
});

test('release profiles: informational never collects data; claims need truthful pre-launch wording; prices need full', () => {
  const g = allGranted();
  assert.ok(readinessProblems({ ...g, prelaunch: { ...g.prelaunch, registrationAuthorized: true } }, 'informational').some((x) => x.includes('never collects')));
  assert.ok(readinessProblems({ ...g, faqs: [{ q: 'x', a: 'y', requires: ['booking'] }] }, 'informational').some((x) => x.includes('no truthful pre-launch wording')));
  assert.ok(readinessProblems({ ...g, pricing: { ...pricing, mode: 'plans', plans: [{}] } }, 'informational').some((x) => x.includes('prices may only')));
  for (const c of [...home.pillars, ...faqs].filter((x) => x.requires)) assert.ok(c.prelaunch && c.pre, `claim "${c.title || c.q}" renders its pre-launch wording`);
  const idx = dist('index');
  for (const pl of home.pillars) { assert.ok(idx.includes(pl.pre.title), pl.pre.title); if (pl.liveTitle !== pl.pre.title) assert.ok(!idx.includes(`>${pl.liveTitle}<`), 'live wording not rendered: ' + pl.liveTitle); }
});

test('performance evidence: isolated runner only, unchanged thresholds', () => {
  assert.equal(perfEvidenceProblem(GOOD_PERF), null);
  assert.match(perfEvidenceProblem({ ...GOOD_PERF, runner: { kind: 'dev-machine', isolated: true } }), /isolated/);
  assert.match(perfEvidenceProblem({ ...GOOD_PERF, runs: GOOD_PERF.runs.slice(0, 2) }), /≥3/);
  assert.match(perfEvidenceProblem({ ...GOOD_PERF, runs: GOOD_PERF.runs.map((r) => ({ ...r, perf: 66, tbt: 6300 })) }), /not met/);
  assert.deepEqual(PERF_GATE, { runs: 3, perf: 90, tbt: 200, lcp: 2500, cls: 0.1 });
});

test('applicant types: only API-verified kinds are offered; the form renders exactly those', () => {
  const verified = integration.waitlist.verifiedKinds;
  for (const k of enabledKinds) assert.ok(verified.includes(k.code), `${k.code} enabled but not verified against the Core API`);
  assert.equal(new Set(applicantKinds.map((k) => k.param)).size, applicantKinds.length);
  const reg = dist('register');
  for (const k of applicantKinds) assert.equal(reg.includes(`value="${k.code}"`), k.enabled, k.code);
});

test('product screens: genuine captures with provenance, labelled synthetic, pricing screen gated, Founder acceptance still required', async () => {
  const man = JSON.parse(readFileSync(new URL('../docs/product-screens.json', import.meta.url), 'utf8'));
  assert.equal(man.task, screenSource.task);
  const { launchModel } = await import('../src/config/pricing.mjs');
  const { screenShown } = await import('../src/lib/screens.mjs');
  const all = ['index', 'features', 'pricing', ...products.map((p) => p.id)].map(dist).join('\n');
  for (const [id, s] of Object.entries(productScreens)) {
    assert.ok(screenSource.origins[s.origin], `${id} origin`);
    assert.match(man.screens[id]?.sha256 ?? '', /^[0-9a-f]{64}$/, `${id} provenance`);
    const srcFile = new URL(`../${man.screens[id].from}`, import.meta.url);
    assert.equal(createHash('sha256').update(readFileSync(srcFile)).digest('hex'), man.screens[id].sha256, `${id}: source file changed after import`);
    for (const w of s.widths) assert.ok(existsSync(new URL(`../public/product/${s.file}-${w}.webp`, import.meta.url)), `${id} ${w}`);
    assert.ok(all.includes(`/product/${s.file}-`), `${id} screen not rendered in the preview`);
    if (s.gate === 'pricing') assert.equal(screenShown(id, true), launchModel.publicApproved === true, `${id}: pricing gate`);
  }
  for (const f of ['index', 'features', 'business']) assert.ok(dist(f).includes('ข้อมูลตัวอย่างสมมติ'), `${f} synthetic-data label`);
  assert.equal(prelaunch.productScreensApproved, false);
  assert.ok(readinessProblems().some((x) => x.includes('product screenshots')));
});

test('pre-launch status is stated on every page and on each product page while products are not live', () => {
  for (const f of ['index', 'features', 'pricing', 'about', 'faq', 'contact', 'founding', 'register', 'solutions', 'how-it-works']) assert.match(dist(f), /class="prelaunch-strip"[\s\S]*?FindFix Public Beta<\/b> ทดลองระบบด้วยข้อมูลตัวอย่าง ยังไม่เปิดรับสมัครร้านใหม่ ยังไม่เรียกเก็บค่าบริการ/, f);
  for (const pr of products) if (productStatus[pr.id].status !== 'live') assert.match(dist(pr.id), /class="status-chip">สถานะ: /, pr.id);
});

test('release triage classifies every item without removing any', () => {
  const p = readinessProblems();
  const tiers = p.map(classifyProblem);
  assert.ok(tiers.every((t) => t in TIERS));
  assert.ok(p.filter((x) => /^claim ".*" requires/.test(x)).every((x) => classifyProblem(x) === 'launch'), 'live-claim checks belong to the full launch (pre-launch wording is shown meanwhile)');
  assert.ok(['legal', 'contact', 'pre-registration'].every((k) => tiers[p.findIndex((x) => x.includes(k))] === 'n0'));
  assert.throws(() => resolveRelease({ FINDFIX_RELEASE: 'production', SITE_URL: 'https://findfix.example.com' }), /BLOCKED|public domain/);
});

test('legal drafts stay unapproved and unlinked until approved', () => {
  for (const f of ['PRIVACY_POLICY_DRAFT.md', 'TERMS_OF_SERVICE_DRAFT.md', 'REGISTRATION_TERMS_DRAFT.md']) {
    const t = readFileSync(new URL(`../docs/legal/${f}`, import.meta.url), 'utf8');
    assert.match(t, /DRAFT/); assert.match(t, /ยังไม่ได้รับอนุมัติ/);
  }
  assert.match(readFileSync(new URL('../docs/legal/REGISTRATION_TERMS_DRAFT.md', import.meta.url), 'utf8'), /ยังไม่ได้รับอนุมัติ/);
});
