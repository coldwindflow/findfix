// Configuration contracts: content, media, features, pricing, CTA, integration and release stay separate and honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { modules, byId } from '../src/content/modules.mjs';
import { home, faqs } from '../src/content/site.mjs';
import { features, STATUSES } from '../src/config/features.mjs';
import { media, moduleMedia } from '../src/config/media.mjs';
import { pricing } from '../src/config/pricing.mjs';
import { ctas } from '../src/config/cta.mjs';
import { company, legal } from '../src/config/release.mjs';
import { readinessProblems } from '../scripts/release.mjs';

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
  const html = ['index', 'features', 'pricing', 'contact', 'about', 'faq', 'solutions', 'how-it-works'].map(dist).join('\n');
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
});

test('release gate passes for a complete, verified configuration', () => {
  const live = Object.fromEntries(Object.entries(features).map(([k, v]) => [k, { ...v, status: v.visible ? 'live' : v.status }]));
  const p = readinessProblems({ features: live, company: { ...company, email: 'x@y.z' }, legal: { ...legal, approved: true }, pricing: { ...pricing, mode: 'contact' }, modules, home, faqs });
  assert.deepEqual(p, []);
});

test('legal drafts stay unapproved and unlinked until approved', () => {
  for (const f of ['PRIVACY_POLICY_DRAFT.md', 'TERMS_OF_SERVICE_DRAFT.md']) {
    const t = readFileSync(new URL(`../docs/legal/${f}`, import.meta.url), 'utf8');
    assert.match(t, /DRAFT/); assert.match(t, /ยังไม่ได้รับอนุมัติ/);
  }
  if (!legal.approved) for (const f of ['index', 'about', 'contact']) assert.ok(!/href="\/(privacy|terms)"/.test(dist(f)), f);
});
