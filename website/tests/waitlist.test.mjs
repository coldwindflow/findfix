// Unit tests for the pre-registration client logic (src/scripts/waitlist.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeContact, validate, sourceFrom, refFrom, buildPayload, interpret, maskContact } from '../src/scripts/waitlist.mjs';

test('contact normalisation mirrors the API', () => {
  assert.deepEqual(normalizeContact('081-234-5678'), { kind: 'PHONE', value: '0812345678' });
  assert.deepEqual(normalizeContact('+66 81 234 5678'), { kind: 'PHONE', value: '0812345678' });
  assert.deepEqual(normalizeContact(' A@B.co '), { kind: 'EMAIL', value: 'a@b.co' });
  for (const bad of ['', '12345', 'abc', '0812x345678', 'a@b']) assert.equal(normalizeContact(bad), null, bad);
});

test('validation requires kind, name, contact and consent; optional fields bounded', () => {
  assert.deepEqual(Object.keys(validate({})).sort(), ['consent', 'contact', 'kind', 'name']);
  assert.deepEqual(validate({ kind: 'TECHNICIAN', name: 'ก', contact: '0812345678', consent: true }), {});
  assert.ok(validate({ kind: 'BUSINESS', name: 'x', contact: '0812345678', consent: true, province: 'ก' }).province);
  assert.ok(validate({ kind: 'CONSUMER', name: 'x', contact: '0812345678', consent: true }).kind, 'unsupported applicant type');
});

test('attribution keeps only API-accepted keys and characters', () => {
  const q = new URLSearchParams('utm_source=fb&utm_medium=<x>&variant=founding-1000&ref=ab12cd34&evil=1');
  assert.deepEqual(sourceFrom(q, { utm_campaign: 'c1' }), { utm_source: 'fb', utm_campaign: 'c1', variant: 'founding-1000' });
  assert.equal(refFrom(q), 'AB12CD34');
  assert.equal(refFrom(new URLSearchParams('ref=short')), undefined);
});

test('payload: notice versions, marketing only with a marketing notice, honeypot always sent', () => {
  const cfg = { processing_notice: { version: 3 }, marketing_notice: { version: 2 } };
  const b = buildPayload({ kind: 'TECHNICIAN', name: ' ก ', contact: '0812345678', consent: true, marketing: true }, cfg, { source: { utm_source: 'x' } });
  assert.equal(b.notice_version, 3); assert.equal(b.marketing_notice_version, 2); assert.equal(b.consent_marketing, true); assert.equal(b.website, ''); assert.equal(b.name, 'ก');
  assert.equal(buildPayload({ kind: 'TECHNICIAN', name: 'ก', contact: '0812345678', consent: true, marketing: true }, { processing_notice: { version: 1 }, marketing_notice: null }).consent_marketing, undefined);
});

test('success is only what the API confirmed', () => {
  assert.equal(interpret(202, { challenge_id: 'x' }).kind, 'challenge');
  assert.equal(interpret(201, { accepted: true, ref_code: 'ABCDEFGH', manage_code: 'm'.repeat(30) }).kind, 'registered');
  assert.equal(interpret(201, { accepted: true }).kind, 'existing');
  assert.equal(interpret(400, { error: 'INVALID_CODE' }).action, 'code');
  assert.equal(interpret(403, { error: 'COLLECTION_NOT_ACTIVE' }).action, 'closed');
  assert.equal(interpret(409, { error: 'OTP_PROVIDER_NOT_CONFIGURED' }).action, 'closed');
  assert.equal(interpret(409, { error: 'NOTICE_OUTDATED' }).action, 'notice');
  assert.equal(interpret(429, { error: 'TOO_MANY_REQUESTS' }).action, 'wait');
  for (const [s, d] of [[0, null], [500, { error: 'INTERNAL_ERROR' }], [200, {}], [201, {}], [502, null]]) assert.equal(interpret(s, d).kind, 'error', `${s}`);
});

test('contact is masked when echoed back', () => {
  assert.equal(maskContact('0812345678'), '081•••5678');
  assert.equal(maskContact('somchai@example.com'), 'so•••@example.com');
});
