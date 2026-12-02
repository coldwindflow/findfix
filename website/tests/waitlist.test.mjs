// Unit tests for the pre-registration client logic (src/scripts/waitlist.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeContact, validate, sourceFrom, refFrom, buildPayload, interpret, maskContact, offer, contactCopy, waitText, manageErrorMessage } from '../src/scripts/waitlist.mjs';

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
  // N0 Core 9ab462f contract
  const n0 = { applicant_kinds: ['TECHNICIAN', 'BUSINESS', 'CORPORATE_CUSTOMER', 'CONSUMER'], contact_kinds: ['EMAIL'] };
  const o = offer(n0);
  assert.deepEqual(o.kinds, n0.applicant_kinds); assert.deepEqual(o.contactKinds, ['EMAIL']);
  for (const kind of n0.applicant_kinds) assert.deepEqual(validate({ kind, name: 'x', contact: 'a@b.co', consent: true }, o), {}, kind);
  assert.match(validate({ kind: 'CONSUMER', name: 'x', contact: '0812345678', consent: true }, o).contact, /อีเมลเท่านั้น/, 'phone refused when only e-mail OTP exists');
  assert.ok(validate({ kind: 'CONSUMER', name: 'x', contact: 'a@b.co', consent: true }, offer({ applicant_kinds: ['TECHNICIAN'], contact_kinds: ['EMAIL'] })).kind, 'backend list wins');
  assert.deepEqual(offer({ applicant_kinds: ['TECHNICIAN', 'ROBOT'] }).kinds, ['TECHNICIAN'], 'unknown codes ignored');
  assert.equal(contactCopy(['EMAIL']).type, 'email');
  const c = interpret(400, { error: 'CONTACT_KIND_NOT_SUPPORTED', request_id: '4f0441d5-8910-471c-84a4-17f5cb17cb1a' });
  assert.equal(c.action, 'fix'); assert.equal(c.field, 'contact'); assert.equal(c.requestId, '4f0441d5-8910-471c-84a4-17f5cb17cb1a');
  assert.equal(interpret(503, { error: 'OTP_DELIVERY_FAILED', request_id: 'abcd1234-0000' }).action, 'retry');
  assert.match(interpret(503, { error: 'OTP_DELIVERY_FAILED', request_id: 'abcd1234-0000' }).message, /abcd1234/, 'request id shown for support');
  assert.match(interpret(429, { error: 'TOO_MANY_REQUESTS' }, { retryAfter: '1800' }).message, /30 นาที/);
  assert.equal(interpret(429, { error: 'OTP_CAPACITY_REACHED' }, { retryAfter: '3600' }).action, 'wait');
  assert.equal(waitText(45), '45 วินาที'); assert.equal(waitText('x'), 'สักครู่');
  assert.match(manageErrorMessage(429, 'TOO_MANY_REQUESTS', '120'), /2 นาที/);
  // Core c01defd: human check before OTP
  for (const code of ['HUMAN_CHECK_REQUIRED', 'HUMAN_CHECK_FAILED', 'HUMAN_CHECK_EXPIRED', 'HUMAN_CHECK_REPLAYED']) { const r = interpret(403, { error: code }); assert.equal(r.action, 'human', code); assert.match(r.message, /ยังไม่ถูกบันทึก/); }
  assert.equal(interpret(503, { error: 'HUMAN_CHECK_UNAVAILABLE' }).action, 'retry');
  const withToken = buildPayload({ kind: 'TECHNICIAN', name: 'x', contact: 'a@b.co', consent: true }, { processing_notice: { version: 1 }, marketing_notice: null }, { turnstileToken: 'tok-1234567890' });
  assert.equal(withToken.turnstile_token, 'tok-1234567890');
  assert.equal(buildPayload({ kind: 'TECHNICIAN', name: 'x', contact: 'a@b.co', consent: true }, { processing_notice: { version: 1 }, marketing_notice: null }).turnstile_token, undefined, 'no token field without Turnstile');
});

test('contact is masked when echoed back', () => {
  assert.equal(maskContact('0812345678'), '081•••5678');
  assert.equal(maskContact('somchai@example.com'), 'so•••@example.com');
});
