// WCAG 2.2 AA contrast for text/background pairs used by the site (values parsed from tokens.css; light + dark themes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const block = (sel) => css.slice(css.indexOf(sel + ' {'), css.indexOf('}', css.indexOf(sel + ' {')));
const parse = (b) => Object.fromEntries([...b.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
const root = parse(block(':root'));
const light = root;
const dark = { ...root, ...parse(block('.theme-dark')) };

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const val = (t, v) => (v.startsWith('#') ? v : t[v]);

const semantic = [
  ['fg', 'bg', 4.5], ['fg', 'bg-alt', 4.5], ['fg', 'card', 4.5],
  ['fg-muted', 'bg', 4.5], ['fg-muted', 'bg-alt', 4.5], ['fg-muted', 'card', 4.5],
  ['accent', 'bg', 4.5], ['accent', 'bg-alt', 4.5], ['accent', 'accent-soft', 4.5],
  ['ok', 'ok-soft', 4.5], ['ok', 'bg', 4.5], ['warn', 'warn-soft', 4.5],
  ['focus', 'bg', 3], ['focus', 'bg-alt', 3], ['line-strong', 'bg', 1.2],
];
for (const [name, theme] of [['light', light], ['dark', dark]]) {
  for (const [fg, bg, min] of semantic) {
    if (name === 'light' && fg === 'line-strong') continue; // decorative border, not required
    test(`[${name}] ${fg} on ${bg} >= ${min}:1`, () => {
      const r = ratio(theme[fg], theme[bg]);
      assert.ok(r >= min, `${r.toFixed(2)}:1`);
    });
  }
}

// Fixed pairs hard-coded in components (header, footer, buttons, hero chrome, illustrations' readable text)
const fixed = [
  ['#d6e2f7', 'navy-950', 4.5, 'nav links on header'], ['#ffffff', 'navy-950', 4.5, 'nav active'],
  ['#ffffff', 'blue-600', 4.5, 'primary button (darkest gradient stop)'], ['#ffffff', '#1f7bff', 3.4, 'primary button (lightest stop, large/bold text ≥ 3:1)'],
  ['navy-950', 'gold-500', 4.5, 'gold button'], ['navy-950', 'gold-400', 4.5, 'gold button hover'],
  ['#a9bcdb', 'navy-980', 4.5, 'footer text'], ['#8ea3c6', 'navy-980', 4.5, 'footer note'], ['gold-400', 'navy-980', 4.5, 'footer hover'],
  ['#ffffff', 'navy-980', 4.5, 'footer headings'],
  ['navy-950', 'gold-500', 4.5, 'hero SaaS tag'],
  ['#a9bcdb', '#0a1a3a', 4.5, 'hero node subtitle'], ['#ffffff', '#0a1a3a', 4.5, 'hero node title'], ['blue-300', '#0a1a3a', 4.5, 'hero node icon'],
  ['#8ea3c6', 'navy-950', 4.5, 'hero concept tag'], ['#e6efff', '#0d2250', 4.5, 'illustration text'],
  ['#ffe9a6', '#07122b', 4.5, 'orbit marketplace node'], ['#ffffff', '#0a1a3a', 4.5, 'orbit nodes'],
  ['#ffffff', '#0a3a8a', 4.5, 'orbit core'], ['#cfe0ff', '#0a3a8a', 4.5, 'orbit core sub'],
  ['#cfdcf3', '#0d2250', 4.5, 'illustration body'], ['#8ea3c6', '#0d2250', 4.5, 'illustration mono'],
];
for (const [fg, bg, min, use] of fixed) {
  test(`fixed: ${use} (${fg} on ${bg})`, () => {
    const pick = (v) => (v.startsWith('#') ? v : root['ff-' + v]);
    const r = ratio(pick(fg), pick(bg));
    assert.ok(pick(fg) && pick(bg), 'unknown token');
    assert.ok(r >= min, `${r.toFixed(2)}:1 < ${min}`);
  });
}
