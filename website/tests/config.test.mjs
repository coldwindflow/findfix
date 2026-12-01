// Configuration contracts: content, media, features, pricing, CTA, integration and release stay separate and honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { modules, byId } from '../src/content/modules.mjs';
import { home, faqs } from '../src/content/site.mjs';
import { features, products as productStatus, STATUSES } from '../src/config/features.mjs';
import { products } from '../src/content/products.mjs';
import { prelaunch } from '../src/config/release.mjs';
import { media, moduleMedia, productScreens, screenNotes, screenSource } from '../src/config/media.mjs';
import { integration, applicantKinds, enabledKinds } from '../src/config/integration.mjs';
import { pricing } from '../src/config/pricing.mjs';
import { ctas } from '../src/config/cta.mjs';
import { company, legal } from '../src/config/release.mjs';
import { readinessProblems, classifyProblem, TIERS, resolveRelease } from '../scripts/release.mjs';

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
  const p = readinessProblems({ features: live, products: liveProducts, company: { ...company, email: 'x@y.z' }, legal: { ...legal, approved: true }, prelaunch: { waitlistApproved: true, foundingTermsApproved: true, productScreensApproved: true }, pricing: { ...pricing, mode: 'contact' }, modules, productContent: products, home, faqs });
  assert.deepEqual(p, []);
});

test('applicant types: only API-verified kinds are offered; the form renders exactly those', () => {
  const verified = integration.waitlist.verifiedKinds;
  for (const k of enabledKinds) assert.ok(verified.includes(k.code), `${k.code} enabled but not verified against the Core API`);
  assert.equal(new Set(applicantKinds.map((k) => k.param)).size, applicantKinds.length);
  const reg = dist('register');
  for (const k of applicantKinds) assert.equal(reg.includes(`value="${k.code}"`), k.enabled, k.code);
});

test('product screens: genuine imports with provenance, labelled synthetic, gated by Founder acceptance', () => {
  const man = JSON.parse(readFileSync(new URL('../docs/product-screens.json', import.meta.url), 'utf8'));
  assert.equal(man.commit, screenSource.commit);
  for (const [id, s] of Object.entries(productScreens)) {
    assert.ok(products.some((x) => x.id === id), id);
    assert.match(man.screens[id]?.sha256 ?? '', /^[0-9a-f]{64}$/, `${id} provenance`);
    for (const w of s.widths) assert.ok(existsSync(new URL(`../public/product/${s.file}-${w}.webp`, import.meta.url)), `${id} ${w}`);
    const html = dist(id);
    assert.ok(html.includes(`/product/${s.file}-`), `${id} screen not rendered`);
    assert.ok(html.includes('ข้อมูลตัวอย่างสังเคราะห์'), `${id} synthetic-data label`);
    if (man.screens[id].limitation) assert.ok(screenNotes[id], `${id}: gallery limitation "${man.screens[id].limitation}" not shown`);
  }
  assert.equal(prelaunch.productScreensApproved, false);
  assert.ok(readinessProblems().some((x) => x.includes('product screenshots')));
});

test('pre-launch status is stated on every page and on each product page while products are not live', () => {
  for (const f of ['index', 'features', 'pricing', 'about', 'faq', 'contact', 'founding', 'register', 'solutions', 'how-it-works']) assert.match(dist(f), /class="prelaunch-strip"[\s\S]*?กำลังเตรียมเปิดตัว/, f);
  for (const pr of products) if (productStatus[pr.id].status !== 'live') assert.match(dist(pr.id), /class="status-chip">สถานะ: /, pr.id);
});

test('release triage classifies every item without removing any', () => {
  const p = readinessProblems();
  const tiers = p.map(classifyProblem);
  assert.ok(tiers.every((t) => t in TIERS));
  assert.ok(p.filter((x) => /^claim /.test(x)).every((x) => classifyProblem(x) === 'n0'), 'unverified claims are N0 blockers');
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
