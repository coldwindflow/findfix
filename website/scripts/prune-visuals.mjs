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
