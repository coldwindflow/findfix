"use strict";
// FF-PUBLIC-TRUST-001: the real-data activation gate fails closed. Unit-level (a fake query answers from a small in-memory state).
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkRealDataGate, markReal } = require("../server/real-data-gate");

function fake(state) {
  const writes = [];
  const query = async (sql) => {
    if (/INSERT INTO platform_settings/.test(sql)) { writes.push(sql); state.marker = "REAL"; return { rows: [] }; }
    if (/key='data_environment'/.test(sql)) return { rows: state.marker === undefined ? [] : [{ value: state.marker }] };
    if (/FROM users/.test(sql)) return { rows: [{ n: state.syntheticUsers }] };
    if (/SYNTHETIC_FIXTURE/.test(sql)) return { rows: [{ n: state.fixtureRows }] };
    if (/key='synthetic_verification_allowed'/.test(sql)) return { rows: state.allowed === undefined ? [] : [{ value: state.allowed }] };
    throw new Error("unexpected query " + sql);
  };
  return { query, writes, state };
}
const clean = () => ({ marker: "REAL", syntheticUsers: 0, fixtureRows: 0, allowed: false });
const ids = (r) => r.failures.map((f) => f.id);

test("a clean database with the REAL marker passes", async () => {
  const f = fake(clean());
  assert.deepEqual(await checkRealDataGate(f.query, {}), { ok: true, failures: [] });
});

test("every condition fails closed on its own, and a missing marker or setting counts as synthetic", async () => {
  for (const [name, change, id] of [
    ["marker missing", { marker: undefined }, "G1"], ["marker TEST_DATA", { marker: "TEST_DATA" }, "G1"],
    ["synthetic accounts", { syntheticUsers: 3 }, "G2"], ["synthetic verification rows", { fixtureRows: 1 }, "G3"],
    ["synthetic verification allowed", { allowed: true }, "G4"], ["setting missing", { allowed: undefined }, "G4"],
  ]) {
    const r = await checkRealDataGate(fake({ ...clean(), ...change }).query, {});
    assert.equal(r.ok, false, name); assert.deepEqual(ids(r), [id], name);
  }
  for (const env of [{ FINDFIX_PUBLIC_BETA: "true" }, { FINDFIX_STAGING_SYNTHETIC_ONLY: "true" }]) {
    const r = await checkRealDataGate(fake(clean()).query, env);
    assert.deepEqual([r.ok, ids(r)], [false, ["G5"]]);
  }
});

test("a Beta-like database (synthetic accounts, fixture providers, synthetic verification on, no marker) fails everything", async () => {
  const r = await checkRealDataGate(fake({ marker: undefined, syntheticUsers: 36, fixtureRows: 2, allowed: true }).query, { FINDFIX_PUBLIC_BETA: "true" });
  assert.deepEqual(ids(r), ["G1", "G2", "G3", "G4", "G5"]);
});

test("mark-real writes the marker only when every other condition holds", async () => {
  const dirty = fake({ ...clean(), marker: undefined, syntheticUsers: 1 });
  const refused = await markReal(dirty.query, {});
  assert.deepEqual([refused.ok, refused.written, ids(refused), dirty.writes.length], [false, false, ["G2"], 0]);
  const empty = fake({ ...clean(), marker: undefined });
  const done = await markReal(empty.query, {});
  assert.deepEqual([done.ok, done.written, empty.writes.length, empty.state.marker], [true, true, 1, "REAL"]);
  const beta = fake({ ...clean(), marker: undefined });
  assert.equal((await markReal(beta.query, { FINDFIX_PUBLIC_BETA: "true" })).written, false, "the process flags block it too");
});

test("config still refuses every mode except local development/test and synthetic staging", () => {
  const { config } = require("../server/config");
  assert.throws(() => config({ NODE_ENV: "production", CONTEXT_SIGNING_KEY: "a".repeat(64) }), /authorized/);
});
