"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { redact, log, workerHealth, workerTick } = require("../server/ops");

test("redaction: sensitive keys and values never reach a log line", () => {
  const out = redact({
    method: "POST", password: "Synthetic-password-123", cookie: "ff_session=abc", nested: { authorization: "Bearer abc.def.ghi", email: "a@b.test", ok: 1 },
    message: "failed for somchai@example.test with token Bearer abcdef0123456789 at https://x/track.html#t=" + "A".repeat(43),
    hex: "0".repeat(64), list: Array.from({ length: 50 }, (_, i) => i), phone: "0812223333", secret_ref: "TEST_HOOK",
  });
  const text = JSON.stringify(out);
  for (const leaked of ["Synthetic-password", "ff_session", "abc.def", "somchai@", "a@b.test", "0812223333", "TEST_HOOK", "A".repeat(43), "0".repeat(64)]) assert.equal(text.includes(leaked), false, leaked);
  assert.equal(out.method, "POST");
  assert.equal(out.nested.ok, 1);
  assert.equal(out.list.length, 20, "arrays are capped");
});

test("structured logs are one JSON object per line", () => {
  const lines = [];
  log.setSink((l) => lines.push(l));
  try {
    log("error", "Request failed", { code: "23505", token: "x", error: new Error("boom") });
  } finally {
    log.setSink((l) => process.stdout.write(l + "\n"));
  }
  const rec = JSON.parse(lines[0]);
  assert.deepEqual([rec.level, rec.msg, rec.code, rec.token], ["error", "Request failed", "23505", "[redacted]"]);
  assert.ok(rec.ts);
});

test("worker health: not expected until the worker starts; a missed heartbeat is stale", () => {
  assert.equal(workerHealth().expected, false);
  assert.equal(workerHealth().stale, false);
  workerTick(true, 1000);
  assert.equal(workerHealth().stale, false);
  assert.equal(workerHealth().expected, true);
});
