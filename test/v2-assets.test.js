"use strict";
// FF-V2-B12: the runtime subset of the approved visual library is complete, contains no master/source/preview/review file, stays within its budget,
// and every registry reference resolves to a file that is actually served (assets/v2).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
const ASSETS = path.join(ROOT, "assets", "v2");

test("every registry path exists under assets/v2 and nothing outside the runtime subset is shipped", async () => {
  const { V2 } = await import("../public/ff-v2-registry.js");
  const refs = [];
  const walk = (o) => { if (typeof o === "string" && /\.(svg|webp|png|jpe?g)$/.test(o)) refs.push(o); else if (o && typeof o === "object") for (const v of Object.values(o)) walk(v); };
  walk(V2);
  assert.ok(refs.length > 380, `references: ${refs.length}`);
  for (const r of new Set(refs)) assert.ok(fs.existsSync(path.join(ASSETS, r)), r);
  const files = [];
  const list = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) list(p); else files.push(path.relative(ASSETS, p).split(path.sep).join("/")); } };
  list(ASSETS);
  assert.deepEqual(files.filter((f) => !refs.includes(f)), [], "no unreferenced file is shipped");
  assert.equal(files.filter((f) => /source|preview|master|review|assembled|\.html$|\.md$|\.json$/i.test(f)).length, 0, "no source, preview, master or review file");
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(ASSETS, f)).size, 0);
  assert.ok(bytes < 8 * 1024 * 1024, `runtime subset ${bytes} bytes`);
});

test("approved inventories, campaign motion mapping and photo fallbacks are complete and consistent", async () => {
  const { V2 } = await import("../public/ff-v2-registry.js");
  assert.equal(Object.keys(V2.categoryIcons).length, 46);
  assert.equal(Object.keys(V2.uiIcons).length, 132);
  assert.equal(Object.keys(V2.primary).length, 12);
  assert.equal(Object.keys(V2.secondary).length, 6);
  assert.equal(Object.keys(V2.supporting).length, 26);
  for (const [id, c] of [...Object.entries(V2.primary), ...Object.entries(V2.secondary), ["B03", V2.hero]]) {
    assert.ok(c.motion, `${id} has a B09 mapping`);
    if (c.motion.enabled) assert.ok(V2.effects[c.motion.effect], `${id} effect ${c.motion.effect}`);
  }
  for (const id of ["BN-006", "BN-009", "BN-010"]) assert.equal(V2.primary[id].motion.enabled, false, `${id} effect stays disabled by default`);
  for (const [cat, cov] of Object.entries(V2.coverage)) assert.ok(V2.cards[V2.cardAliases[cov.photo] || cov.photo], `${cat} -> ${cov.photo}`);
  assert.ok(V2.cards[V2.cardFallback], "SC-038 universal fallback");
  // the active tab uses the approved filled variant where one exists (home, account); search and calendar have none and stay the base glyph in blue
  for (const k of ["home", "account"]) assert.ok(V2.uiIcons[k].filled, `${k} has its filled variant`);
  for (const k of ["search", "calendar"]) assert.equal(V2.uiIcons[k].filled, undefined, `${k} has no approved filled variant`);
});

test("server campaign validation accepts only approved assets, known categories and plain short copy", () => {
  const { clean } = require("../server/campaigns");
  assert.ok(clean({ placement: "primary", asset: "BN-001", category: "aircon", copy: { headline: "ล้างแอร์", cta: "ดู" } }));
  for (const bad of [
    { placement: "primary", asset: "BN-013", category: "aircon", copy: { headline: "x", cta: "y" } },
    { placement: "secondary", asset: "BN-001", category: "aircon", copy: { headline: "x", cta: "y" } },
    { placement: "primary", asset: "BN-001", category: "AIRCON!", copy: { headline: "x", cta: "y" } },
    { placement: "primary", asset: "BN-001", category: "aircon", copy: { headline: "<img>", cta: "y" } },
    { placement: "primary", asset: "BN-001", category: "aircon", copy: { cta: "y" } },
    { placement: "primary", asset: "BN-001", category: "aircon", copy: { headline: "x".repeat(61), cta: "y" } },
    null,
  ]) assert.equal(clean(bad), null, JSON.stringify(bad));
});
