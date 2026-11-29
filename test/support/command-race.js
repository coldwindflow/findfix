"use strict";
const fs = require("node:fs");
const { performance } = require("node:perf_hooks");
const { cpus, totalmem } = require("node:os");
const assert = require("node:assert/strict");

// Distinct ordinary commands contend on a single business decision. Persist only aggregate timings.
module.exports = async function commandRace(name, send) {
  const width = Number(process.env.FF_RACE_WIDTH || 2);
  assert.ok(Number.isInteger(width) && width >= 2 && width <= 32);
  const start = performance.now();
  const samples = await Promise.all(Array.from({ length: width }, async (_, i) => {
    const begin = performance.now(), response = await send(i);
    return { response, ms: performance.now() - begin };
  }));
  const elapsed = performance.now() - start;
  const times = samples.map(r => r.ms).sort((a, b) => a - b);
  const statuses = {};
  for (const { response } of samples) statuses[response.status] = (statuses[response.status] || 0) + 1;
  if (process.env.FF_RACE_EVIDENCE) {
    const hardware = { cpu: cpus()[0].model, logical: cpus().length, memory_bytes: totalmem() };
    fs.appendFileSync(process.env.FF_RACE_EVIDENCE, JSON.stringify({ name, width, elapsed_ms: elapsed, p50_ms: times[Math.ceil(width * 0.5) - 1], p95_ms: times[Math.ceil(width * 0.95) - 1], statuses, hardware }) + "\n");
  }
  assert.equal(statuses[201], 1, name + " commits once");
  assert.equal(statuses[409], width - 1, name + " rejects every competing command");
  return samples.map(row => row.response);
};
