"use strict";
// Public Beta sandbox classifier (server/beta-guard.js): real contact data is refused anywhere in a write body; trial values and ordinary
// business values (dates, ids, prices, postcodes, model numbers) pass.
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspect, inspectBookingSeries } = require("../server/beta-guard");

test("real contact data is refused wherever it appears", () => {
  for (const body of [
    { email: "somchai@gmail.com" },
    { name: "x", contact: { email: "Real.Person@Company.co.th" } },
    { phone: "0812345678" }, { phone: "081-234-5678" }, { phone: "081 234 5678" }, { phone: "+66 81 234 5678" }, { phone: "(02) 123-4567" },
    { notes: "โทร 0812345678 ก่อนเข้าบ้าน" }, { notes: "ติดต่อ line: x หรืออีเมล a@b.com" },
    { tax_id: "0105556123456" }, { national_id: "1103700123456" }, { account_number: "1234567890" },
    { customers: [{ name: "a", phone: "0000012345" }, { name: "b", phone: "0899999999" }] },
    { attributes: { "0812345678": "key holds a number" } },
    { site: { address: "99/1 ถ.สุขุมวิท", contact_phone: "089-111-2222" } },
  ])
    assert.equal(inspect(body), "REAL_DATA_NOT_APPROVED", JSON.stringify(body));
});

test("trial values and ordinary business values pass", () => {
  for (const body of [
    { email: "owner@example.test", password: "0812345678-not-scanned" },
    { phone: "0000012345" }, { phone: "000-001-2345" }, { phone: "+00000 12 345" }, { tax_id: "0000012345678" },
    { scheduled_at: "2026-12-05T10:30:00+07:00", date: "2026-12-05", time: "08:00-17:00" },
    { customer_id: "b2846cb1-2381-4745-85b4-bf1f99712da1", ids: ["b2846cb1-2381-4745-85b4-bf1f99712da1"], id: "b2846cb1-2381-4745-85b4-bf1f99712da1" },
    { notes: "ติดตั้งแอร์ 18000 BTU 2 เครื่อง รหัสไปรษณีย์ 10110 รุ่น FTKC12TV2S", price_satang: 1500000, amount: 123456789012 },
    { address: "99/123 หมู่ 5 ต.บางพลี", lat: 13.7563309, lng: 100.5017651 },
    { photo_base64: "A".repeat(1000) + "0812345678" },
    { checklist: { safety: true, service: true, cleanup: true } },
  ])
    assert.equal(inspect(body), null, JSON.stringify(body));
});

test("oversized strings are refused (storage budget)", () => {
  assert.equal(inspect({ photo_base64: "A".repeat(300001) }), "PAYLOAD_TOO_LARGE");
  assert.equal(inspect({ notes: "x".repeat(300001) }), "PAYLOAD_TOO_LARGE");
  assert.equal(inspect({ photo_base64: "A".repeat(300000) }), null);
});

test("series only treats exact server fingerprint fields as hashes", () => {
  const quote_fingerprint = "abcdef0123456789abcdef0123456789".repeat(2);
  const config_hash = quote_fingerprint.slice(0, 32);
  const body = { visits: [{ quote_fingerprint }], recurrence: { quotes: [{ quote_fingerprint }] }, items: [{ config_hash }] };
  const overrides = { recurrence: { overrides: [{ quote_fingerprint, items: [{ config_hash }] }] } };
  const marketplace = { visits: [{ quote_fingerprint, config_hash, attributes: { condition: "Synthetic test" } }] };
  assert.equal(inspect(body), "REAL_DATA_NOT_APPROVED");
  assert.equal(inspectBookingSeries(body), null);
  assert.equal(inspectBookingSeries(overrides), null);
  assert.equal(inspectBookingSeries(marketplace), null);
  for (const input of [
    { ...body, intake_note: "Contact 0812345678" },
    { ...body, recurrence: { quotes: [{ quote_fingerprint, note: "Contact a@b.com" }] } },
    { ...body, visits: [{ quote_fingerprint: "0812345678" }] },
    { ...body, items: [{ config_hash, answers: { note: "Contact 0812345678" } }] },
    { recurrence: { overrides: [{ quote_fingerprint, items: [{ config_hash, answers: { note: "Contact a@b.com" } }] }] } },
    { visits: [{ quote_fingerprint, config_hash, attributes: { note: "Contact a@b.com" } }] },
  ]) assert.equal(inspectBookingSeries(input), "REAL_DATA_NOT_APPROVED");
});
