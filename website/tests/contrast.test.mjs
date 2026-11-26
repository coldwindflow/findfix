// WCAG 2.2 AA contrast for every text/control colour pair in the R1 visual system (parsed from site.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/site.css', import.meta.url), 'utf8');
// every :root block (base system + R2 brand layer)
const tok = Object.fromEntries([...css.matchAll(/:root \{([^}]*)\}/g)].flatMap((b) => [...b[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]])));
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const v = (n) => (n.startsWith('#') ? n : tok[n]);

const pairs = [
  ['ink', 'paper', 4.5, 'headings/body'], ['ink', 'paper-2', 4.5, 'body on tint'],
  ['ink-2', 'paper', 4.5, 'secondary text'], ['ink-2', 'paper-2', 4.5, 'secondary on tint'],
  ['ink-3', 'paper', 4.5, 'captions, headline second line'], ['ink-3', 'paper-2', 4.5, 'captions on tint'],
  ['accent', 'paper', 4.5, 'eyebrows/links'], ['accent', 'paper-2', 4.5, 'eyebrows on tint'], ['accent-ink', 'paper', 4.5, 'link hover'],
  ['#ffffff', 'ink', 4.5, 'primary button'], ['#ffffff', '#1c2b45', 4.5, 'primary hover'],
  ['ink', '#ffffff', 4.5, 'secondary button'],
  ['#ffffff', 'ff-navy', 4.5, 'dark band text'], ['#c3d0e4', 'ff-navy', 4.5, 'dark band lead'], ['#9cc3f5', 'ff-navy', 4.5, 'dark band eyebrow'],
  ['ink', '#ffffff', 4.5, 'band button (white)'], ['#ffffff', 'ff-navy', 3, 'band focus ring'],
  ['#5c4600', '#fffbea', 4.5, 'preview slot (preview builds only)'],
  ['focus', 'paper', 3, 'focus ring'], ['focus', 'paper-2', 3, 'focus ring on tint'],
  ['ink', 'paper', 3, 'nav underline / FAQ icon'],
  // R2 brand layer
  ['#ffffff', 'ff-blue', 4.5, 'primary button (brand blue)'], ['#ffffff', 'ff-navy', 4.5, 'primary hover (navy)'],
  ['ff-navy', 'ff-gold', 4.5, 'gold button'], ['ff-navy', '#ffd23f', 4.5, 'gold button hover'],
  ['ff-navy', 'paper', 4.5, 'navy headings'], ['ff-navy', 'tint-blue', 4.5, 'navy on hero tint'], ['ink-2', 'tint-blue', 4.5, 'lead on hero tint'],
  ['ff-blue', 'paper', 3, 'headline accent (large text)'], ['ff-blue', 'tint-blue', 4.5, 'accent on tint'],
  ['green-ink', 'paper', 4.5, 'green eyebrow'], ['gold-ink', 'paper', 4.5, 'gold eyebrow / icons'],
  ['#ffffff', 'blue-band', 4.5, 'blue band headings'], ['#d6e4fb', 'blue-band', 4.5, 'blue band body'], ['ff-gold', 'blue-band', 3, 'blue band step numbers/eyebrow (bold)'],
  ['ff-gold', 'ff-navy', 3, 'focus/accents on navy'],
  // R3 refinement: lightest points of gradients carrying text
  ['#ffffff', '#1268d6', 4.5, 'primary button top stop'], ['#ffffff', '#0053b8', 4.5, 'primary button bottom stop'],
  ['#ffffff', '#165bbc', 4.5, 'band headings at brightest glow'], ['#d6e4fb', '#165bbc', 4.5, 'band body at brightest glow'], ['ff-gold', '#165bbc', 3, 'band numbers at brightest glow'],
  ['#d6e4fb', '#0a3d91', 4.5, 'band body at gradient end'],
  ['#ffffff', 'ff-green', 3, 'icon on green tile (non-text)'], ['ff-navy', 'ff-gold', 3, 'icon on gold tile (non-text)'], ['#ffffff', 'ff-blue', 3, 'icon on blue tile (non-text)'],
];
for (const [fg, bg, min, use] of pairs) {
  test(`${use}: ${fg} on ${bg} >= ${min}:1`, () => {
    assert.ok(v(fg) && v(bg), `unknown token ${fg}/${bg}`);
    const r = ratio(v(fg), v(bg));
    assert.ok(r >= min, `${r.toFixed(2)}:1`);
  });
}
