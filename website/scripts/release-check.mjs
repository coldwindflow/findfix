// `npm run release:check` — lists everything that must be resolved before a public launch, grouped by triage tier.
// Every item blocks a production build; the tiers only say which decision is needed and when.
import { readinessProblems, classifyProblem, TIERS } from './release.mjs';
const p = readinessProblems();
if (!p.length) { console.log('[release] ready: no blocking items'); process.exit(0); }
console.log(`[release] ${p.length} item(s) block a production launch:`);
for (const [tier, label] of Object.entries(TIERS)) {
  const items = p.filter((x) => classifyProblem(x) === tier);
  if (items.length) console.log(`\n${label} (${items.length}):\n  - ${items.join('\n  - ')}`);
}
process.exit(1);
