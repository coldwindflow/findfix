// Campaign attribution: links the builder emits are accepted by the same rules the site script and the Core API apply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { campaignUrl, foundingLinks, SAFE, KIND_PARAM, PATHS } from '../scripts/campaign-links.mjs';
import { sourceFrom, refFrom, KINDS } from '../src/scripts/waitlist.mjs';
import { applicantKinds } from '../src/config/integration.mjs';

test('campaign links: every standard Founding link survives the site attribution logic unchanged', () => {
  for (const l of foundingLinks()) {
    const u = new URL(l.url);
    assert.equal(u.origin, 'https://findfix.net'); assert.equal(u.pathname, '/founding');
    assert.deepEqual(sourceFrom(u.searchParams), { utm_source: l.source, utm_medium: l.medium, utm_campaign: 'founding-tech', variant: 'founding-1000' });
  }
});

test('campaign links: values the Core would silently drop are refused here', () => {
  for (const bad of [{ source: 'face book' }, { source: 'a'.repeat(41) }, { source: 'x', medium: 'ä' }, { source: '' }]) assert.throws(() => campaignUrl({ medium: 'social', campaign: 'c', ...bad }), /must match/);
  assert.throws(() => campaignUrl({ path: '/admin', source: 's', medium: 'm', campaign: 'c' }), /path not allowed/);
  assert.throws(() => campaignUrl({ source: 's', medium: 'm', campaign: 'c', type: 'admin' }), /type must be/);
  assert.throws(() => campaignUrl({ source: 's', medium: 'm', campaign: 'c', ref: 'abc' }), /ref must be/);
  assert.equal(refFrom(new URL(campaignUrl({ source: 's', medium: 'm', campaign: 'c', ref: 'ABCD2345' })).searchParams), 'ABCD2345');
});

test('campaign links: type parameters match the applicant kinds the register page understands; pages exist', () => {
  assert.deepEqual([...KIND_PARAM].sort(), applicantKinds.map((k) => k.param).sort());
  assert.deepEqual(Object.keys(KINDS).sort(), KIND_PARAM.slice().sort());
  const url = new URL(campaignUrl({ path: '/register', source: 'line', medium: 'social', campaign: 'consumer-launch', type: 'customer' }));
  assert.equal(KINDS[url.searchParams.get('type')], 'CONSUMER');
  for (const p of PATHS) assert.ok(p === '/' || readFileSync(new URL(`../dist/${p.slice(1)}.html`, import.meta.url)), p);
  assert.ok(SAFE.test('founding-1000'));
});

test('campaign analytics: nothing third-party or cookie-based is present in any built page', () => {
  for (const f of ['index', 'founding', 'register', 'features']) {
    const h = readFileSync(new URL(`../dist/${f}.html`, import.meta.url), 'utf8');
    assert.ok(!/(googletagmanager|google-analytics|gtag\(|fbq\(|facebook\.net|hotjar|clarity\.ms|cloudflareinsights|plausible|matomo)/i.test(h), `${f}: tracker found`);
    assert.ok(!/document\.cookie/.test(h), `${f}: cookies`);
  }
});
