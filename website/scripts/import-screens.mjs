// Imports genuine Core App screenshots (FINDFIX-UAT-001 gallery) into public/product/ as optimized WebP.
// Read-only on the Core repo: CORE_DIR=<FindFix worktree at the gallery commit> node scripts/import-screens.mjs
// Pixels are never edited. Only two operations: crop to the first screen (top edge, fixed height) and resize.
// Writes docs/product-screens.json with the source path, gallery id and SHA-256 of every source file.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { productScreens, screenSource } from '../src/config/media.mjs';

const core = process.env.CORE_DIR;
if (!core) throw new Error('CORE_DIR is required (read-only path of the Core worktree holding docs/evidence/ui-001)');
const head = execFileSync('git', ['-C', core, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
if (head !== screenSource.commit) throw new Error(`Core worktree is at ${head}, gallery commit is ${screenSource.commit}`);
const gallery = JSON.parse(readFileSync(`${core}/acceptance/gallery.json`, 'utf8'));
const out = new URL('../public/product/', import.meta.url);
mkdirSync(out, { recursive: true });

const manifest = { gallery: gallery.generated_for, commit: head, founder_acceptance: gallery.founder_acceptance, screens: {} };
for (const [product, s] of Object.entries(productScreens)) {
  const entry = gallery.screens.find((x) => x.id === s.galleryId);
  if (!entry || !entry.images.some((i) => i.file === s.from)) throw new Error(`${product}: ${s.from} is not in the gallery entry ${s.galleryId}`);
  const src = readFileSync(`${core}/docs/evidence/ui-001/${s.from}`);
  const meta = await sharp(src).metadata();
  const crop = { left: 0, top: 0, width: meta.width, height: Math.min(meta.height, s.height * (meta.width / s.width)) };
  for (const w of s.widths) {
    const file = `${s.file}-${w}.webp`;
    await sharp(src).extract(crop).resize({ width: w }).webp({ quality: 82, effort: 6 }).toFile(fileURLToPath(new URL(file, out)));
  }
  manifest.screens[product] = { galleryId: s.galleryId, source: `docs/evidence/ui-001/${s.from}`, sha256: createHash('sha256').update(src).digest('hex'), sourceSize: [meta.width, meta.height], crop: [crop.width, crop.height], status: entry.status, limitation: entry.limitation || null, outputs: s.widths.map((w) => `/product/${s.file}-${w}.webp`) };
  console.log(product, entry.status, s.from, '→', s.widths.join(','));
}
writeFileSync(new URL('../docs/product-screens.json', import.meta.url), JSON.stringify(manifest, null, 2) + '\n');
