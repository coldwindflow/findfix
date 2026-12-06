"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { harness } = require("./helpers");
const { canonical } = require("../../server/lib");
const { validate } = require("../../server/scheduling/policy");

const root = "/api/scheduling-policy";
const beta = { mode: "staging", publicBeta: true, syntheticOnly: true, betaSignup: "synthetic", betaMaxDbMb: 2048 };
const numericRun = /\d{9,}/;
const digest = (policy, version) => createHash("sha256")
  .update(JSON.stringify(canonical({ policy: validate(policy), version: version + 1, conflicts: [] }))).digest("hex");

test("FF-02-01 synthetic Beta accepts genuine scheduling receipts without relaxing other checks", async () => {
  const h = await harness(beta);
  try {
    const owner = await h.register("final-hours"), other = await h.register("final-other");
    const dispatcher = await h.invite(owner, "dispatcher", "final-dispatcher");
    const req = (method, path, body, who = owner) => h.request(method, path, body, who);
    const release = await req("GET", "/api/public/release");
    assert.deepEqual([release.data.channel, release.data.signup_open, release.data.test_data_only],
      ["public-beta", true, true]);
    const read = async who => {
      const r = await req("GET", root, undefined, who);
      assert.equal(r.status, 200);
      return r.data;
    };
    const start = await read();
    const originalOther = await read(other);
    const make = (state, minute) => ({ ...state.policy,
      layers: { ...state.policy.layers, tenant: { w1: { regular: [[minute, minute + 480]], overtime: [] } } } });
    const wanted = [];
    for (let minute = 420; minute < 740; minute++) {
      const policy = make(start, minute);
      const run = digest(policy, start.version).match(numericRun)?.[0];
      if (run && !run.startsWith("00000")) wanted.push(policy);
    }
    assert.ok(wanted.length >= 2, "deterministic fixtures with long decimal runs");
    const preview = await req("POST", root + "/preview", { version: start.version, policy: wanted[0] });
    assert.equal(preview.status, 201);
    assert.equal(preview.data.receipt, digest(wanted[0], start.version));
    const command = { version: start.version, policy: wanted[0], receipt: preview.data.receipt };
    const first = await req("POST", root + "/save", command);
    console.log("FF-02-01 valid server receipt with decimal run:", first.status, first.data.error || "saved");
    assert.equal(first.status, 201, first.data.error);
    assert.deepEqual((await read()).policy, wanted[0]);

    const current = await read();
    const next = make(current, wanted[1].layers.tenant.w1.regular[0][0]);
    const p2 = await req("POST", root + "/preview", { version: current.version, policy: next });
    assert.equal(p2.status, 201);
    assert.notEqual(p2.data.receipt, command.receipt);
    const nextCommand = { version: current.version, policy: next, receipt: p2.data.receipt };
    const denied = async (body, status, error, path = root + "/save", who = owner) => {
      const r = await req("POST", path, body, who);
      assert.deepEqual([r.status, r.data.error], [status, error]);
      assert.deepEqual(await read(), current, "a refused save makes no partial change");
    };
    const changed = "a".repeat(64);
    assert.notEqual(changed, p2.data.receipt);
    await denied({ ...nextCommand, receipt: changed }, 409, "PREVIEW_CHANGED");
    await denied({ ...nextCommand, policy: make(current, 800) }, 409, "PREVIEW_CHANGED");
    await denied(command, 409, "VERSION_CONFLICT");
    await denied({ ...nextCommand, receipt: "fixture@example.invalid" }, 403, "REAL_DATA_NOT_APPROVED");
    await denied({ ...nextCommand, receipt: [preview.data.receipt] }, 403, "REAL_DATA_NOT_APPROVED");
    await denied({ ...nextCommand, extra: { receipt: preview.data.receipt } }, 403, "REAL_DATA_NOT_APPROVED");
    await denied({ ...nextCommand, extra: { note: "fixture@example.invalid" } }, 403, "REAL_DATA_NOT_APPROVED");
    await denied({ ...nextCommand, extra: { phone: "123456789" } }, 403, "REAL_DATA_NOT_APPROVED");
    await denied({ ...nextCommand, receipt: preview.data.receipt }, 403, "REAL_DATA_NOT_APPROVED", root + "/preview");
    await denied(nextCommand, 403, "ROLE_FORBIDDEN", root + "/save", dispatcher);
    await denied(nextCommand, 409, "VERSION_CONFLICT", root + "/save", other);
    assert.deepEqual(await read(other), originalOther);
    assert.equal((await req("POST", root + "/save", nextCommand)).status, 201);
    assert.deepEqual((await read()).policy, next);
  } finally { await h.close(); }
});
