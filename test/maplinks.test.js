"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseMapLink } = require("../server/maplinks");

const code = (input) => {
  try {
    parseMapLink(input);
  } catch (e) {
    return e.code;
  }
  return "OK";
};
test("coordinates are extracted from supported providers and formats", () => {
  const expected = { lat: 13.7563, lng: 100.5018 };
  assert.deepEqual(parseMapLink("13.7563, 100.5018"), { ...expected, provider: "manual" });
  assert.deepEqual(parseMapLink("https://www.google.com/maps/place/Bangkok/@13.7563,100.5018,15z"), { ...expected, provider: "google" });
  assert.deepEqual(parseMapLink("https://www.google.com/maps?q=13.7563,100.5018"), { ...expected, provider: "google" });
  assert.deepEqual(parseMapLink("https://maps.google.com/maps?ll=13.7563%2C100.5018&z=14"), { ...expected, provider: "google" });
  assert.deepEqual(parseMapLink("https://www.google.co.th/maps/place/X/@13.7,100.5,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d13.7563!4d100.5018"), { ...expected, provider: "google" }, "pinned place wins over viewport");
  assert.deepEqual(parseMapLink("https://maps.apple.com/?ll=13.7563,100.5018&q=Home"), { ...expected, provider: "apple" });
  assert.deepEqual(parseMapLink("https://www.openstreetmap.org/?mlat=13.7563&mlon=100.5018#map=16/13.0/100.0"), { ...expected, provider: "openstreetmap" });
  assert.deepEqual(parseMapLink("https://www.openstreetmap.org/#map=17/13.7563/100.5018"), { ...expected, provider: "openstreetmap" });
});
test("unsafe, unsupported and ambiguous input is refused without any network access", () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("network access attempted");
  };
  try {
    assert.equal(code("https://maps.app.goo.gl/AbCdEf123"), "SHORT_LINK_NOT_SUPPORTED");
    assert.equal(code("https://goo.gl/maps/xyz"), "SHORT_LINK_NOT_SUPPORTED");
    assert.equal(code("http://www.google.com/maps/@13.7,100.5,15z"), "INVALID_MAP_LINK", "https only");
    assert.equal(code("https://user:pw@www.google.com/maps/@13.7,100.5,15z"), "INVALID_MAP_LINK");
    assert.equal(code("https://www.google.com:8443/maps/@13.7,100.5,15z"), "INVALID_MAP_LINK");
    for (const host of ["169.254.169.254", "localhost", "127.0.0.1", "evil.example", "www.google.com.evil.example", "maps.google.com.evil.example", "xn--google-9ua.com"])
      assert.equal(code(`https://${host}/maps/@13.7,100.5,15z`), "UNSUPPORTED_MAP_PROVIDER", host);
    assert.equal(code("https://www.google.com/search?q=13.7,100.5"), "UNSUPPORTED_MAP_PROVIDER", "not a maps path");
    assert.equal(code("https://www.google.com/maps/dir/A/B"), "COORDINATES_NOT_FOUND");
    assert.equal(code("javascript:alert(1)"), "INVALID_MAP_LINK");
    assert.equal(code("file:///etc/passwd"), "INVALID_MAP_LINK");
    assert.equal(code("not a link"), "INVALID_MAP_LINK");
    assert.equal(code("91,100"), "COORDINATES_OUT_OF_RANGE");
    assert.equal(code("13.7,181"), "COORDINATES_OUT_OF_RANGE");
    assert.equal(code("0,0"), "COORDINATES_OUT_OF_RANGE");
    assert.equal(code(""), "INVALID_MAP_LINK");
    assert.equal(code(null), "INVALID_MAP_LINK");
    assert.equal(code("https://www.google.com/maps/@13.7,100.5,15z" + "a".repeat(2100)), "INVALID_MAP_LINK");
    assert.equal(code("https://www.google.com/maps/@13.7,100.5,15z\n"), "OK", "trailing whitespace is trimmed");
    assert.equal(code("https://www.google.com/maps/@13.7,100.5,15z\u0000x"), "INVALID_MAP_LINK");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
