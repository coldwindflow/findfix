// Product-showcase architecture contracts: content, availability, CTAs and media stay separate and honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { modules, byId } from '../src/data/modules.mjs';
import { availability, statusMeta, statusOf } from '../src/data/availability.mjs';
import { ctas, cta } from '../src/data/cta.mjs';
import { media, scenes } from '../src/data/product.mjs';
// registry.mjs imports .astro components (not loadable in plain Node); read its keys from source.
const conceptNames = [...readFileSync(new URL('../src/components/showcase/registry.mjs', import.meta.url), 'utf8').match(/concepts = \{([^}]*)\}/)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
const concepts = Object.fromEntries(conceptNames.map((n) => [n, true]));

const pub = (p) => new URL('../public' + p, import.meta.url);

test('every module has a declared, valid availability status (and nothing orphaned)', () => {
  for (const m of modules) assert.ok(statusMeta[availability[m.id]], `module ${m.id} lacks a valid status`);
  for (const id of Object.keys(availability)) assert.ok(byId[id], `availability for unknown module ${id}`);
});

test('no module is claimed live/beta until explicitly approved (founder gate)', () => {
  const claimed = modules.filter((m) => ['live', 'beta'].includes(statusOf(m.id)));
  assert.deepEqual(claimed.map((m) => m.id), [], 'live/beta requires Core Platform delivery + founder approval; update this gate deliberately');
});

test('scenes reference real modules and configured media', () => {
  for (const s of scenes) {
    assert.ok(byId[s.moduleId], `scene ${s.id}: unknown module ${s.moduleId}`);
    assert.ok(media[s.id], `scene ${s.id}: no media configured`);
  }
});

test('media: concepts resolve to a component; screenshots must exist on disk and never be faked', () => {
  for (const [id, m] of Object.entries(media)) {
    assert.ok(['desktop', 'phone'].includes(m.surface), id);
    assert.ok(m.alt && m.alt.length > 10, `${id} alt`);
    if (m.kind === 'concept') assert.ok(concepts[m.concept], `${id}: unknown concept ${m.concept}`);
    else if (m.kind === 'screenshot') { assert.ok(existsSync(pub(m.src)), `${id}: screenshot file missing ${m.src}`); assert.ok(m.width && m.height, `${id} dims`); }
    else assert.fail(`${id}: unknown kind ${m.kind}`);
  }
});

test('CTAs: disabled ones name their Core Platform requirement and are never rendered', () => {
  for (const [id, c] of Object.entries(ctas)) {
    if (!c.enabled) { assert.ok(c.requires, `${id} must document what it requires`); assert.equal(cta(id), null); }
    else assert.ok(c.href && c.href.startsWith('/'), `${id} must link to a real internal route`);
  }
  for (const f of ['index', 'features', 'contact', 'pricing', 'faq', 'about', 'solutions', 'how-it-works']) {
    const h = readFileSync(new URL(`../dist/${f}.html`, import.meta.url), 'utf8');
    for (const [id, c] of Object.entries(ctas)) if (!c.enabled) assert.ok(!h.includes(`>${c.label}<`), `${f}: disabled CTA "${id}" rendered`);
  }
});

test('homepage renders every in-development module and every showcase scene from config', () => {
  const h = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  for (const m of modules.filter((x) => ['building', 'beta', 'live'].includes(statusOf(x.id)))) assert.ok(h.includes(m.title), `home missing module ${m.title}`);
  for (const s of scenes) assert.ok(h.includes(`data-scene="${s.id}"`) && h.includes(s.title), `home missing scene ${s.id}`);
  assert.equal((h.match(/ภาพประกอบแนวคิด · ไม่ใช่หน้าจอผลิตภัณฑ์จริง/g) || []).length, scenes.filter((s) => media[s.id].kind === 'concept').length, 'every concept frame must be labelled');
});

test('legal drafts are marked unapproved and are not published on the site', () => {
  for (const f of ['PRIVACY_POLICY_DRAFT.md', 'TERMS_OF_SERVICE_DRAFT.md']) {
    const t = readFileSync(new URL(`../docs/legal/${f}`, import.meta.url), 'utf8');
    assert.match(t, /DRAFT/); assert.match(t, /ยังไม่ได้รับอนุมัติ/); assert.match(t, /\[ยังไม่ยืนยัน/);
  }
  for (const f of ['index', 'features', 'contact', 'about']) {
    const h = readFileSync(new URL(`../dist/${f}.html`, import.meta.url), 'utf8');
    assert.ok(!/href="\/(privacy|terms)"/.test(h), `${f} links an unapproved legal page`);
  }
});
