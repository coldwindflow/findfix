# Pending Founder decisions (website)

Run `npm run release:check` for the live list; production build refuses until it is empty.

## Checkpoint — 2026-11-27 · status: PAUSED, waiting for Core Application integration
- Branch `feat/commercial-website`, checkpoint commit **`ff200cd`** (FF-WEB-004 deferred), plus a mobile-menu bug fix after it (backdrop-filter clipped the menu on mouse devices). Not merged, pushed or deployed.
- Design: R3 (brand-led, refined) is the current design; **founder design approval still pending** (#1).
- Website work is stopped. Resume only with Core integration (#6–#8) or an explicit new task. No further performance or design changes in the meantime.
- Resume steps: `npm install` → `npm test` (67/67 at checkpoint) → `npm run build && npm run preview` → `npm run test:browser`, `npm run test:a11y`.

## Performance gate — NOT PASSED (FF-WEB-004 deferred)
| Requirement (mobile homepage, default Lighthouse settings, median of 3) | Last result on dev machine | Status |
|---|---|---|
| Performance ≥ 90 | 100 / 74 / 75 → median **75** | ❌ |
| TBT ≤ 200 ms | 80 / 1454 / 1380 → median **1380 ms** | ❌ |
| LCP ≤ 2.5 s | 0.81 / 0.81 / 0.75 s | ✅ |
| CLS ≤ 0.1 | 0 / 0 / 0 | ✅ |
| Accessibility | 100 (axe: 0 violations) | ✅ |

Evidence (kept as-is): `docs/lighthouse-ff004-run1.json`, `-run2.json`, `-run3.json` (official 3 runs), `docs/lighthouse-results.json` (full-site run). Other pages: mobile 98–100, desktop 100.

What was fixed in `ff200cd` (each verified by trace): startup forced layout removed; hero artwork served as static vector image; hero motion compositor-only; SVG blur filters removed; infinite loops and frosted header limited to fine-pointer devices; masked dot grid desktop-only (mobile raster 45–74 ms → 14–26 ms). Unthrottled main-thread blocking during load ~80 ms → ~25–30 ms.

Open finding: in failing runs, an uninstrumented main-thread task at ~1 s (68–717 ms) appears only on the homepage, only inside Lighthouse's Chrome session. It persists with entrance animations off and with the hero visual hidden; source not identified. Same-server A/B (before vs after) shows no score difference while the dev machine is under load (VS Code, Chrome and Codex running concurrently).

**Release rule:** before any production release the performance gate must be re-measured on an **isolated CI environment** (dedicated runner, no concurrent workloads, default Lighthouse settings unchanged, median of 3 mobile runs of the production build). If it still fails there, the ~1 s task is a real page issue and must be fixed before release; dev-machine results are not acceptance evidence.

## Decisions
| # | Decision | Where it lands |
|---|---|---|
| 1 | **Design approval** of the current design (R3; not yet approved) | — |
| 2 | **Public domain** (logo artwork shows `findfix.net`; unconfirmed) | `SITE_URL` → `npm run build:production` |
| 3 | **Official contact channels** | `src/config/release.mjs` → `company` |
| 4 | **Pricing** mode, plans and amounts | `src/config/pricing.mjs` |
| 5 | **Legal approval** of `docs/legal/*_DRAFT.md`, then `/privacy` `/terms` pages | `src/config/release.mjs` → `legal` |
| 6 | **Verify every product claim** against the live Core App, module by module | `src/config/features.mjs` (`status: 'live'`) |
| 7 | Core Platform confirmation of lead/signup/login contracts | `src/config/integration.mjs`, `docs/INTEGRATION.md` |
| 8 | Real product screenshots when Core App ships | `src/config/media.mjs`, `public/product/` |
| 9 | Approved favicon / transparent logo variant (optional) | `public/`, `Base.astro` |
| 10 | **Performance gate on isolated CI** (above) | CI pipeline (to be set up with Core Platform) |
