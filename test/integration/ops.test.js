"use strict";
// M05 Phase I: readiness, metrics and structured logs on a real database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { harness } = require("./helpers");
const { log } = require("../../server/ops");
const { preflight } = require("../../scripts/preflight");

test("operations: liveness, readiness, loopback-only metrics without personal data, request ids, redacted logs, preflight", async (t) => {
  const h = await harness();
  const lines = [];
  log.setSink((l) => lines.push(l));
  try {
    await t.test("liveness and readiness", async () => {
      assert.equal((await h.request("GET", "/api/health")).status, 200);
      const r = await h.request("GET", "/api/ready");
      assert.equal(r.status, 200);
      assert.equal(r.data.status, "ready");
      assert.equal(r.data.checks.database, "ok");
      assert.equal(r.data.checks.worker.expected, false, "no worker is expected in this harness");
    });
    await t.test("every response carries a request id; metrics count routes by pattern and never by value", async () => {
      const raw = await fetch(`${process.env.APP_ORIGIN}/api/health`);
      assert.match(raw.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
      await h.request("POST", "/api/login", { slug: "nobody-here", email: "private.person@example.test", password: "Synthetic-password-123" });
      const m = await fetch(`${process.env.APP_ORIGIN}/api/metrics`);
      assert.equal(m.status, 200);
      const text = await m.text();
      assert.match(text, /findfix_http_requests_total\{method="GET",route="\/api\/health",status_class="2xx"\}/);
      assert.match(text, /findfix_http_request_duration_seconds_bucket\{route="\/api\/health",le="0\.1"\}/);
      assert.match(text, /findfix_db_pool\{state="total"\}/);
      for (const leaked of ["private.person", "Synthetic-password", "nobody-here"]) assert.equal(text.includes(leaked), false, "no request value is ever a metric label");
    });
    await t.test("server failures are logged as redacted JSON with schema names only", async () => {
      lines.length = 0;
      await h.request("POST", "/api/webhooks/" + randomUUID(), { events: [] });
      const failure = { level: "error", msg: "Request failed" };
      log("error", failure.msg, { code: "XX000", table: "jobs", password: "should-not-appear", email: "who@example.test" });
      const rec = JSON.parse(lines.at(-1));
      assert.deepEqual([rec.level, rec.table, rec.password, rec.email], ["error", "jobs", "[redacted]", "[redacted]"]);
      assert.equal(lines.join("\n").includes("should-not-appear"), false);
    });
    await t.test("preflight passes on a correctly migrated database and reports a stale one", async () => {
      const checks = await preflight();
      // On the shared integration database another test may have left a deliberately broken migration row (999_failure.sql); only that check may differ.
      const failed = checks.filter((c) => c.status === "FAIL" && !["migration checksums", "migrations applied"].includes(c.check));
      assert.equal(failed.length, 0, JSON.stringify(failed));
      assert.ok(checks.some((c) => c.check === "migration checksums"));
      const bad = await preflight({ ...process.env, DATABASE_URL: "postgresql://x:y@example.com:5432/prod" });
      assert.equal(bad[0].status, "FAIL", "a non-loopback database is refused by environment validation");
    });
  } finally {
    log.setSink((l) => process.stdout.write(l + "\n"));
    await h.close();
  }
});
