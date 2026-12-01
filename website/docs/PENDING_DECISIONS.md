# Pending Founder decisions (website)

Run `npm run release:check` for the live list; production build refuses until it is empty.

## Checkpoint — 2026-12-01 · FINDFIX-WEB-PRELAUNCH-001 · status: COMPLETE FOR REVIEW, release gates CLOSED
- Branch `feat/commercial-website` (start `3df16d9`). Includes cherry-picked `d97d094` (UI-001 website checkpoint from the FindFix-UI-Web worktree: lighter hero, tighter rhythm, 44px small buttons). Not merged, pushed or deployed.
- New: product family pages (`/marketplace /partner /business /growth /pay /pro`), `/features` as product hub, `/founding` (Founding Technician 1000 — target, not a count), `/register` + `/register/manage` (existing Core waitlist API, OTP-verified), `/privacy` + `/registration-terms` (drafts, preview only), network-first homepage.
- Verified: `npm test` 78/78 · browser 5 viewports × 19 pages · axe 0 violations (all pages + form/code/success/manage states) · `test:register` 34/34 against the real API on a synthetic DB.
- Product screenshots: **none used**. The only real captures (`docs/evidence/ui-001/r3|r4` in the Core repo) show test labels ("Synthetic tenant", "ร้านทดสอบ") and sample prices, and FINDFIX-UI-FINAL founder acceptance is pending. Abstract visuals remain until #8.
- Photography: **none used** — no licensed photography exists in the repo. See #11.

## Pre-launch status (FINDFIX-WEB-PRELAUNCH-001)
| Item | Status |
|---|---|
| Pre-registration API | wired + verified on synthetic DB; production needs Core-owner items B1–B3, B6 (`docs/INTEGRATION.md §3`) |
| Applicant types | technician, business (API-supported). Corporate customer and consumer **not offered** — needs B4 |
| Collection in Core App | OFF (owner switch); OTP provider not selected → form correctly shows "not accepting registrations" |
| Analytics | none; UTM/ref first-touch kept in the visitor's tab and sent only with a registration. Third-party tracking not activated |
| Lighthouse (dev machine, 2026-12-01) | mobile: all pages except home 96–100; home 70/73/71/76/72/89 (median ≈72, TBT dominated by unattributable work, as in FF-WEB-004); desktop 100 everywhere. `docs/lighthouse-prelaunch*.json`. **Not acceptance evidence** — isolated CI required (#10) |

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
| 11 | **Licensed service photography** (source, licence, model releases) — none exists | `src/config/media.mjs` (add a `photo` kind with licence fields when supplied) |
| 12 | **Pre-registration approval** (FND-11): privacy notice text, legal basis, retention, marketing wording; OTP provider; collection switch | Core App notices + `src/config/release.mjs → prelaunch.waitlistApproved` |
| 13 | **Founding Technician 1000 terms** (FND-08): eligibility, benefits, limits — none stated on the site | `src/config/release.mjs → prelaunch.foundingTermsApproved`, `docs/legal/REGISTRATION_TERMS_DRAFT.md` |
| 14 | Corporate-customer and consumer registration (needs Core change B4) | Core App + `src/config/integration.mjs → waitlist.kinds` |
| 15 | Product family copy (Marketplace, Partner, Business, Growth, Pay, Pro) verified against the shipped app | `src/content/products.mjs`, `src/config/features.mjs → products` |
