"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 WP02: the menu's lock metadata (PAGE_FEATURES) must agree with what the API enforces (FEATURE_ROUTES),
// name only real features, and name only pages the business app has.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PAGE_FEATURES, featureOfPath, FEATURES } = require("../server/subscription");

const app = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");

test("each page's feature is the one the API enforces for the request the page needs", () => {
  for (const [page, meta] of Object.entries(PAGE_FEATURES)) {
    if (meta.feature === null) { assert.equal(meta.api, undefined, page); continue; }
    assert.ok(FEATURES.includes(meta.feature), `${page}: unknown feature ${meta.feature}`);
    assert.equal(featureOfPath(meta.api), meta.feature, `${page}: ${meta.api} is enforced as ${featureOfPath(meta.api)}, menu says ${meta.feature}`);
  }
});
test("paid parts of open pages name real features", () => {
  assert.equal(featureOfPath("/api/finance/jobs/00000000-0000-0000-0000-000000000000/profit"), PAGE_FEATURES.finance.parts.profit);
  assert.equal(featureOfPath("/api/notification-channels"), PAGE_FEATURES.notifications.parts.channels);
  for (const p of ["/api/retention/due", "/api/recurrence-rules", "/api/service-schedules"]) assert.equal(featureOfPath(p), PAGE_FEATURES.service.parts.schedules, p);
  assert.equal(featureOfPath("/api/warranty-requests"), PAGE_FEATURES.service.feature, "warranty requests stay with the page feature");
  for (const meta of Object.values(PAGE_FEATURES)) for (const f of Object.values(meta.parts || {})) assert.ok(FEATURES.includes(f), f);
});
test("every listed page exists in the business app menu", () => {
  for (const page of Object.keys(PAGE_FEATURES)) assert.match(app, new RegExp(`\\b${page}: \\[`), page);
});
test("pages not listed are not feature-gated", () => {
  for (const p of ["/api/jobs", "/api/technicians", "/api/services", "/api/customers", "/api/business-profile", "/api/service-areas", "/api/scheduling-policy", "/api/automation", "/api/integrations", "/api/dashboard/summary"])
    assert.equal(featureOfPath(p), null, p);
});
