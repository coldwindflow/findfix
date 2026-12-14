// FF-WEB-VISUAL-002: visual assets ship only once the Founder releases them (src/config/visuals.mjs → released).
// Removes every unreleased file from <out>/visuals so it is not reachable by URL in a production deployment,
// even though public/visuals/ holds it for preview builds. Returns { kept, removed }.
import { readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { releasedFiles } from '../src/config/visuals.mjs';

export function pruneVisuals(out) {
  const dir = join(out, 'visuals');
  if (!existsSync(dir)) return { kept: [], removed: [] };
  const keep = new Set(releasedFiles());
  const all = readdirSync(dir);
  const removed = all.filter((f) => !keep.has(f));
  removed.forEach((f) => rmSync(join(dir, f)));
  if (!readdirSync(dir).length) rmSync(dir, { recursive: true });
  return { kept: all.filter((f) => keep.has(f)), removed };
}

// FF-WEB-V5-COMMERCIAL-001: an application screen gated on pricing (it shows the launch prices) ships only once the Founder approves
// publishing those prices (src/config/pricing.mjs → launchModel.publicApproved). Returns the removed file names.
export async function pruneGatedScreens(out) {
  const { productScreens } = await import('../src/config/media.mjs');
  const { launchModel } = await import('../src/config/pricing.mjs');
  const removed = [];
  for (const s of Object.values(productScreens)) {
    if (s.gate !== 'pricing' || launchModel.publicApproved) continue;
    for (const w of s.widths) { const f = join(out, 'product', `${s.file}-${w}.webp`); if (existsSync(f)) { rmSync(f); removed.push(`${s.file}-${w}.webp`); } }
  }
  return removed;
}
