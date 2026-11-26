// `npm run release:check` — lists everything that must be resolved before a public launch.
import { readinessProblems } from './release.mjs';
const p = readinessProblems();
if (!p.length) { console.log('[release] ready: no blocking items'); process.exit(0); }
console.log(`[release] ${p.length} item(s) block a production launch:\n  - ${p.join('\n  - ')}`);
process.exit(1);
