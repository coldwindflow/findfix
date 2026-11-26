// WCAG 2.2 AA contrast for every text/background pair the site uses (values parsed from tokens.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const tok = Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const T = (n) => tok[n] ?? n; // token name or literal hex
// [foreground, background, min ratio, usage]
const pairs = [
  ['text', 'bg', 4.5, 'body text'], ['text', 'bg-soft', 4.5, 'body on soft'],
  ['text-soft', 'bg', 4.5, 'secondary text'], ['text-soft', 'bg-soft', 4.5, 'secondary on soft'],
  ['text-soft', 'blue-50', 4.5, 'secondary on tint'],
  ['text-faint', 'bg', 4.5, 'faint text (illustration only)'],
  ['navy-900', 'bg', 4.5, 'headings'], ['navy-900', 'bg-soft', 4.5, 'headings on soft'],
  ['blue-600', 'bg', 4.5, 'links/eyebrow'], ['blue-600', 'bg-soft', 4.5, 'links on soft'], ['blue-600', 'blue-50', 4.5, 'icon/chip on tint'],
  ['#ffffff', 'blue-600', 4.5, 'primary button'], ['#ffffff', 'navy-800', 4.5, 'primary button hover'],
  ['navy-950', 'gold-500', 4.5, 'gold button'], ['navy-950', 'gold-400', 4.5, 'gold button hover'],
  ['green-700', 'green-100', 4.5, 'ok chip'], ['green-700', 'bg', 4.5, 'green text'], ['green-700', 'bg-soft', 4.5, 'green text on soft'],
  ['gold-800', 'gold-100', 4.5, 'build chip'], ['#5a4300', 'gold-100', 4.5, 'status note'], ['#0b5a27', 'green-50', 4.5, 'illustration'],
  ['navy-800', 'blue-50', 4.5, 'illustration/lead'],
  ['#ffffff', 'navy-900', 4.5, 'navy section text'], ['on-navy-soft', 'navy-900', 4.5, 'navy section secondary'],
  ['gold-400', 'navy-900', 4.5, 'navy eyebrow/accent'], ['on-navy-soft', 'navy-950', 4.5, 'footer links'], ['#9fb4d6', 'navy-950', 4.5, 'footer note'],
  ['#ffffff', 'navy-950', 4.5, 'footer headings'], ['gold-400', 'navy-950', 4.5, 'footer link hover'],
  ['#d3e2fa', 'blue-600', 4.5, 'flow core subtext'],
  // Non-text UI: focus ring and control boundaries (3:1)
  ['blue-600', 'bg', 3, 'focus ring on white'], ['gold-500', 'navy-900', 3, 'focus ring on navy'], ['line-strong', 'bg', 1.4, 'decorative border (not required)'],
];
for (const [fg, bg, min, use] of pairs) {
  test(`contrast ${use}: ${fg} on ${bg}`, () => {
    const r = ratio(T(fg), T(bg));
    assert.ok(r >= min, `${r.toFixed(2)}:1 < ${min}:1`);
  });
}
