"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validTaxId, vatOf } = require("../server/finance");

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
test("Thai taxpayer id check digit", () => {
  assert.equal(validTaxId("1101700230708"), true, "check digit worked by hand: 146 mod 11 = 3, 11-3 = 8");
  for (const bad of ["1101700230703", "1101700230709", "110170023070", "11017002307088", "abcdefghijklm", "", "0000000000000"]) assert.equal(validTaxId(bad), false, bad);
});
