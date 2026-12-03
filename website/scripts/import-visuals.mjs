// `node scripts/import-visuals.mjs <extracted FINDFIX_MASTER_VISUAL_ASSETS_V1_3 dir> <extracted FF_VISUAL_COMPLETION_REVIEW dir>`
// Copies the web-ready variants named in src/config/visuals.mjs into public/visuals/ after verifying each file against the
// package's own CHECKSUMS.sha256. Master PNGs, concepts, contact sheets and reference boards are never copied.
// Original logos are only resized (no crop, no recolour, backing kept) — docs/DESIGN.md: never redraw or alter the logo.
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import sharp from 'sharp';
import { visuals, logos } from '../src/config/visuals.mjs';

const [master, completion] = process.argv.slice(2);
if (!master || !completion) { console.error('usage: import-visuals.mjs <master dir> <completion dir>'); process.exit(1); }
const out = new URL('../public/visuals/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(out, { recursive: true });
const sums = (dir, file) => Object.fromEntries(readFileSync(join(dir, file), 'utf8').trim().split(/\r?\n/).map((l) => { const [h, ...p] = l.trim().split(/\s+/); return [p.join(' ').replace(/^\*?\.?\/?/, ''), h]; }));
const pkg = [{ dir: master, sums: sums(master, '07_DOCUMENTATION/CHECKSUMS.sha256') }, { dir: completion, sums: sums(completion, 'CHECKSUMS.sha256') }];
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const locate = (rel) => { for (const p of pkg) if (p.sums[rel]) return { path: join(p.dir, rel), sum: p.sums[rel] }; throw new Error(`not in any package checksum list: ${rel}`); };

let n = 0;
for (const v of Object.values(visuals).filter((x) => !x.blocked)) for (const s of v.sources ?? []) { // blocked assets are never copied
  const { path, sum } = locate(s.from);
  if (sha(path) !== sum) throw new Error(`checksum mismatch: ${s.from}`);
  copyFileSync(path, join(out, s.as ?? basename(s.from))); n++;
}
for (const l of Object.values(logos)) {
  const { path, sum } = locate(l.from);
  if (sha(path) !== sum) throw new Error(`checksum mismatch: ${l.from}`);
  const target = join(out, l.file);
  await sharp(path).resize({ height: l.h, withoutEnlargement: true }).webp({ quality: 92 }).toFile(target); n++;
  if (l.favicon) for (const [size, name] of [[32, 'favicon-32.png'], [180, 'apple-touch-icon.png']]) await sharp(path).resize(size, size).png().toFile(join(out, name));
}
console.log(`[visuals] ${n} files verified and written to public/visuals/`);
if (!existsSync(join(out, 'favicon-32.png'))) console.warn('[visuals] no favicon generated');
