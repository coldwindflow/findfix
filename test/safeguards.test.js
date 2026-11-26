"use strict";
// M01-R1: per-process concurrency gate for heavy scheduling routes (no database needed).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../server/app");

test("heavy scheduling routes are bounded per process and release their slot", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let calls = 0;
  const db = {
    pool: { query: async () => ({ rows: [{ attempts: 1 }] }) },
    // Holds the first request inside the transaction until released, then fails authentication.
    tx: async () => {
      calls++;
      if (calls === 1) await gate;
      throw Object.assign(new Error("AUTH_REQUIRED"), { status: 401, code: "AUTH_REQUIRED" });
    },
  };
  const server = await new Promise((resolve) => {
    const s = createApp(db, { origin: "http://127.0.0.1:0" }, { heavyConcurrency: 1 }).listen(0, "127.0.0.1", () => resolve(s));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Host/Origin checks compare against config.origin; rebuild with the bound port.
  server.close();
  const app = createApp(db, { origin }, { heavyConcurrency: 1 });
  const live = await new Promise((resolve) => {
    const s = app.listen(Number(new URL(origin).port), "127.0.0.1", () => resolve(s));
  });
  try {
    const post = () => fetch(origin + "/api/availability", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: "{}" });
    const first = post();
    await new Promise((r) => setTimeout(r, 50));
    const second = await post();
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("retry-after"), "1");
    assert.deepEqual(await second.json(), { error: "SCHEDULER_BUSY" });
    release();
    assert.equal((await first).status, 401);
    assert.equal((await post()).status, 401, "slot released after completion");
  } finally {
    await new Promise((r) => live.close(r));
  }
});
