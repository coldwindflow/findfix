// Imports genuine FindFix application screenshots into public/product/ as optimized WebP (FF-WEB-V5-COMMERCIAL-001).
//   node scripts/import-screens.mjs            (sources: screenshots/ff-web-v5/source, see src/config/media.mjs → screenSource)
// Pixels are never edited. Only two operations: crop to the first screen (top edge, fixed height) and resize.
// Writes docs/product-screens.json with the provenance and SHA-256 of every source file.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { productScreens, screenSource } from '../src/config/media.mjs';

const src = new URL(`../${screenSource.dir}/`, import.meta.url);
const out = new URL('../public/product/', import.meta.url);
mkdirSync(out, { recursive: true });

const manifest = { task: screenSource.task, captured: screenSource.captured, sources: screenSource.origins, screens: {} };
for (const [id, s] of Object.entries(productScreens)) {
  const buf = readFileSync(new URL(s.from, src));
  const meta = await sharp(buf).metadata();
  const crop = { left: 0, top: 0, width: meta.width, height: Math.min(meta.height, Math.round(s.height * (meta.width / s.width))) };
  for (const w of s.widths) await sharp(buf).extract(crop).resize({ width: w }).webp({ quality: 82, effort: 6 }).toFile(fileURLToPath(new URL(`${s.file}-${w}.webp`, out)));
  manifest.screens[id] = { from: `${screenSource.dir}/${s.from}`, origin: screenSource.origins[s.origin], sha256: createHash('sha256').update(buf).digest('hex'), sourceSize: [meta.width, meta.height], crop: [crop.width, crop.height], outputs: s.widths.map((w) => `/product/${s.file}-${w}.webp`), gated: s.gate || null };
  console.log(id, s.from, '→', s.widths.join(','));
}
writeFileSync(new URL('../docs/product-screens.json', import.meta.url), JSON.stringify(manifest, null, 2) + '\n');
