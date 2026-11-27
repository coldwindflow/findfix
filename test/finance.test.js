"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validTaxId, vatOf, vatAddedOn } = require("../server/finance");

// Independent expected results (worked by hand: vat = round_half_up(total * rate / (100 + rate))).
test("VAT extracted from a VAT-inclusive total matches hand-computed fixtures", () => {
  const cases = [
    [107, 700, 7], [100000, 700, 6542], [535, 700, 35], [123400, 700, 8073], [1, 700, 0], [8, 700, 1], [15, 700, 1],
    [118, 1800, 18], [0, 700, 0], [100000, 0, 0], [2147483647, 700, 140489584],
  ];
  for (const [total, rate, expected] of cases) assert.equal(vatOf(total, rate), expected, `${total} @ ${rate}bp`);
  for (let total = 0; total <= 5000; total++) {
    const exact = (total * 7) / 107;
    assert.ok(Math.abs(vatOf(total, 700) - exact) <= 0.5 + 1e-9, `rounding error at ${total}`);
    assert.ok(vatOf(total, 700) <= total);
  }
});
// Independent expected results for VAT added on an ex-VAT base: round_half_up(base * rate / 10000).
test("VAT-exclusive calculation matches hand-computed fixtures and stays consistent with extraction", () => {
  const cases = [[100000, 700, 7000], [1, 700, 0], [64, 700, 4], [65, 700, 5], [71, 700, 5], [72, 700, 5], [1234500, 700, 86415], [0, 700, 0], [100000, 0, 0], [1000, 1800, 180]];
  for (const [base, rate, expected] of cases) assert.equal(vatAddedOn(base, rate), expected, `${base} @ ${rate}bp`);
  for (let base = 0; base <= 3000; base++) assert.ok(Math.abs(vatAddedOn(base, 700) - base * 0.07) <= 0.5 + 1e-9, `rounding at ${base}`);
  // Adding VAT then extracting it from the total gives the same VAT for the common amounts (no drift in the round trip).
  for (const base of [100000, 123400, 5000, 99900]) assert.equal(vatOf(base + vatAddedOn(base, 700), 700), vatAddedOn(base, 700));
});
test("Thai taxpayer id check digit", () => {
  assert.equal(validTaxId("1101700230708"), true, "check digit worked by hand: 146 mod 11 = 3, 11-3 = 8");
  for (const bad of ["1101700230703", "1101700230709", "110170023070", "11017002307088", "abcdefghijklm", "", "0000000000000"]) assert.equal(validTaxId(bad), false, bad);
});
