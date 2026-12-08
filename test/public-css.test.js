"use strict";
// FF-PUBLIC-TRUST-001: the sidebar upgrade-card icon must keep a SOLID background so its contrast is real and measurable
// (a translucent background was read as gold-on-gold by the accessibility audit).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const css = fs.readFileSync(require("node:path").join(__dirname, "../public/styles.css"), "utf8");
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("upgrade-card icon: opaque six-digit background and gold text above 4.5:1", () => {
  const rule = css.match(/\.upgrade-card \.upgrade-icon \{ width: 28px;[^}]*\}/)?.[0];
  assert.ok(rule, "rule present");
  const bg = rule.match(/background: (#[0-9a-fA-F]{6});/)?.[1];
  assert.ok(bg, "background is an opaque #rrggbb (no alpha, no rgba)");
  const gold = css.match(/--gold: (#[0-9a-fA-F]{6})/)?.[1];
  assert.ok(gold, "--gold token");
  assert.ok(ratio(gold, bg) >= 4.5, `contrast ${ratio(gold, bg).toFixed(2)}`);
});
