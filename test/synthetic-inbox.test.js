"use strict";
// SYS-03: the synthetic OTP channel of a synthetic-only deployment sends nothing, accepts only @example.test and never lists or leaks.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSyntheticInbox } = require("../server/synthetic-inbox");

test("only @example.test addresses get a code, the code is per address, expires and cannot be listed", async () => {
  let t = 1_000_000; const inbox = createSyntheticInbox({ now: () => t });
  await inbox.adapter.send({ to: "Ann@Example.Test", kind: "EMAIL", code: "123456", challenge_id: "c1" });
  await inbox.adapter.send({ to: "bob@example.test", kind: "EMAIL", code: "654321", challenge_id: "c2" });
  assert.equal(inbox.latest("ann@example.test").code, "123456");
  assert.equal(inbox.latest("bob@example.test").code, "654321");
  assert.equal(inbox.latest("carol@example.test"), null);
  for (const bad of ["real@gmail.com", "x@example.test.evil.com", "x@evil.com", "", undefined]) {
    await assert.rejects(() => inbox.adapter.send({ to: bad, kind: "EMAIL", code: "111111", challenge_id: "c" }), { code: "OTP_DELIVERY_FAILED" });
    assert.equal(inbox.latest(bad), null);
  }
  await assert.rejects(() => inbox.adapter.send({ to: "a@example.test", kind: "PHONE", code: "1", challenge_id: "c" }), { code: "CONTACT_KIND_NOT_SUPPORTED" });
  await inbox.adapter.send({ to: "ann@example.test", kind: "EMAIL", code: "999999", challenge_id: "c3" });
  assert.equal(inbox.latest("ann@example.test").code, "999999", "the newest code wins");
  t += 11 * 60 * 1000;
  assert.equal(inbox.latest("ann@example.test"), null, "codes expire after ten minutes");
  assert.equal(typeof inbox.list, "undefined", "there is no listing");
});
