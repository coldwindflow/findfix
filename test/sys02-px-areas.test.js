"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP06: operational group presets and approximate neighbours (server/service-area-groups.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { areaPlan } = require("../server/service-area-groups");

const all = (p) => p.presets.flatMap((g) => g.areas.map((a) => a.code));
const baseGroup = (p) => p.presets.find((g) => g.has_base);
test("presets resolve to geo-master district codes in Bangkok and its three neighbours only, each district once", () => {
  const p = areaPlan(null);
  assert.equal(p.presets.length, 8);
  const codes = all(p);
  assert.equal(new Set(codes).size, codes.length, "a district belongs to one group");
  assert.ok(codes.every((c) => ["10", "11", "12", "13"].includes(c.slice(0, 2))));
  assert.equal(p.base, null);
  assert.deepEqual(p.nearby, []);
});
test("inner Bangkok (คลองเตย): its own group first, never ดอนเมือง; no invented distance where the master has no coordinates", () => {
  const p = areaPlan("1033");
  assert.equal(p.base.name, "คลองเตย");
  assert.equal(p.presets[0].key, "bkk-inner");
  assert.ok(!baseGroup(p).areas.some((a) => a.code === "1036"), "ดอนเมือง is not suggested with คลองเตย");
  assert.ok(!p.nearby.some((a) => a.code === "1036"));
  if (!p.base_has_coordinates) assert.deepEqual(p.nearby, []);
});
test("east (บางนา) and north (ดอนเมือง) Bangkok pick their own groups", () => {
  assert.equal(baseGroup(areaPlan("1047")).key, "bkk-east");
  const north = baseGroup(areaPlan("1036"));
  assert.equal(north.key, "bkk-north");
  assert.ok(north.areas.some((a) => a.name === "ดอนเมือง"));
});
test("Samut Prakan (บางพลี): group and approximate neighbours within 12 km, nearest first", () => {
  const p = areaPlan("1103");
  assert.equal(baseGroup(p).key, "samut-prakan");
  assert.ok(p.nearby.length > 0 && p.basis.includes("โดยประมาณ"));
  assert.ok(p.nearby.every((n, i) => n.km <= 12 && (i === 0 || p.nearby[i - 1].km <= n.km)));
});
test("a province outside the presets (เมืองเชียงใหม่) still gets approximate neighbours, no group", () => {
  const p = areaPlan("5001");
  assert.equal(baseGroup(p), undefined);
  assert.ok(p.nearby.length > 0 && p.nearby.every((n) => n.province_code === "50"));
  assert.ok(p.nearby.some((n) => n.name === "สันทราย"));
});
test("duplicate district names resolve by province: จอมทอง Bangkok is in a group, จอมทอง Chiang Mai is not", () => {
  const codes = all(areaPlan(null));
  assert.ok(codes.includes("1035") && !codes.includes("5002"));
  const cm = areaPlan("5002");
  assert.equal(cm.base.province, "เชียงใหม่");
  assert.equal(baseGroup(cm), undefined);
});
