# Pending Founder decisions (website)

Run `npm run release:check` for the live list; production build refuses until it is empty.

## Checkpoint — 2026-12-01 · FINDFIX-N0-WEB-FINAL · status: N0 WEBSITE READY FOR FOUNDER REVIEW, release gates CLOSED
- Branch `feat/commercial-website`, base `11f4080`. Not merged, pushed or deployed. Registration closed (Core switch OFF; synthetic DB left `closed`).
- **Product screenshots:** genuine Core App screens from the FINDFIX-UAT-001 gallery (Core `344530a`, `docs/evidence/ui-001/r4`) on every product page, in a labelled section: Marketplace `marketplace/home`, Partner `partner/home`, Business `business/calendar-week`, Growth `growth/growth`, Pay `pay/finance`, Pro `pro/contracts`. Crop to first screen + resize to WebP only (`npm run import:screens`); provenance and SHA-256 in `docs/product-screens.json`. Each is labelled "ข้อมูลตัวอย่างสังเคราะห์"; gallery limitations shown (Growth: no external sending; Pay: no online payment, no escrow). Gallery founder acceptance is still pending → gate item #16.
- **Pre-launch status** now stated on every page (strip under the header) and as a status chip on each product page; copy corrected where it went beyond the app (Partner field steps / network offers, Pay profit wording, homepage "ใช้ได้จริง").
- **Applicant types:** config-driven (`src/config/integration.mjs → applicantKinds`). Technician and business ON; corporate customer and consumer prepared but OFF — FINDFIX-N0-CORE-001 has published no contract (no `CORPORATE_CUSTOMER`/`CONSUMER` anywhere in the Core repo at `344530a`). A test forbids enabling a kind the Core API is not verified to accept.
- Photography: none available; abstract visuals retained (not an N0 blocker).
- Verified: `npm test` 82/82 · browser 5 viewports × 19 pages · axe 0 violations · `test:register` 34/34 (real Core API, synthetic DB).

## Release triage (`npm run release:check` — 30 items; every item still blocks a production build)
| Tier | Items | Resolution |
|---|---|---|
| **Mandatory N0 release blocker** (15) | 10 FAQ/pillar claims that require modules/products to be live; pre-registration approval; Founding Technician 1000 terms; public contact channel; legal approval; pricing mode | Founder: approve or reword/hide each claim (#6, #15), FND-11 (#12), FND-08 (#13), contact (#3), legal (#5), pricing mode (#4 — `contact` is enough for N0) |
| **Founder approval required** (1) | product screenshots (FINDFIX-UAT-001) | accept (#16) or set `productScreens` empty → abstract visuals only |
| **Full product launch requirement** (14) | 8 modules + 6 products not `live` | disclosed on every page as not yet open; flip to `live` only after verification in the shipped app |
| Optional improvement (0) | — | photography (#11), favicon (#9) are tracked as decisions, not gate items |

Not in `release:check` but **mandatory for N0**: domain/`SITE_URL` (#2), Core-owner B1 OTP provider, B2 origin + `TRACKING_LINK_KEY`, B3 trust proxy, B6 notice activation + collection switch (`docs/INTEGRATION.md §3`), hosting/TLS, performance gate on an isolated runner (#10). Whether N0 may publish with products still `building` (status disclosed) needs a separate N0 release target — Founder decision #17; the gate is not relaxed until then.

## Performance — trace finding (N0-WEB-FINAL)
| Evidence (mobile, Lighthouse defaults, this dev machine) | Result |
|---|---|
| Homepage official runs `docs/lighthouse-n0-home-run1..3.json` | 66 / 67 / 66 · LCP 1.20–1.26 s ✅ · CLS 0–0.043 ✅ · TBT 4.0–8.7 s ❌ |
| Traced runs `docs/perf-trace-n0.json` (home, text-only control page, /pricing; 3 each, host CPU load recorded) | the longest main-thread task in **every** run is `ProxyMain::Stop` inside `~LayerTreeHost` at ≈1.05–1.13 s after navigation — the renderer blocks until GPU-process raster finishes (`RasterImplementation::Finish`, Skia Graphite/Dawn software raster). It is the whole "other/unattributable" bucket. |
| Control page (plain HTML, no CSS/JS/images) | same teardown at the same time: 87–169 ms → score 81–92 |
| /pricing (same build, same hour) | 100 (TBT 49 ms) in one batch, 67–69 (TBT 3.8–7.5 s) in the next |

Ruled out by trace/A-B: JavaScript (script evaluation 35–92 ms), third-party (none), fonts, layout (≤0.9 s total, unthrottled), image loading, hero animations (disabling them did not help). Confirmed and fixed: the vector hero image was the largest first-frame raster cost; it is now served as build-time WebP rasters of the same SVG (`/media/platform-blue-{720,1080,1460}.webp`), first-frame raster flush −12…18 % in paired runs. **Conclusion:** the remaining TBT comes from the compositor teardown waiting on software GPU raster on a contended host (host CPU load 8–94 % during runs; VS Code, Chrome and Codex running; stopping them is not permitted). It cannot be measured honestly here. **Blocker:** no isolated runner exists — this worktree has no git remote and no CI configuration, and pushing is not authorised. Re-measure with `npm run lighthouse` (acceptance) and `npm run perf:trace` (diagnosis) on a dedicated runner (#10).

## Performance gate — NOT PASSED (history: FF-WEB-004)
| Requirement (mobile homepage, default Lighthouse settings, median of 3) | Last result on dev machine | Status |
|---|---|---|
| Performance ≥ 90 | 66 / 67 / 66 → median **66** | ❌ (environment-bound, see above) |
| TBT ≤ 200 ms | median **6.3 s** | ❌ |
| LCP ≤ 2.5 s | 1.20–1.26 s | ✅ |
| CLS ≤ 0.1 | 0–0.043 | ✅ |
| Accessibility | 100 (axe: 0 violations) | ✅ |

Earlier evidence kept as-is: `docs/lighthouse-ff004-run1..3.json`, `docs/lighthouse-prelaunch*.json`. **Release rule (unchanged):** before any production release the gate must pass on an **isolated CI environment** (dedicated runner, no concurrent workloads, default Lighthouse settings, median of 3 mobile runs of the production build).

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
| 16 | **Accept the FINDFIX-UAT-001 product screens** shown on product pages (synthetic data, labelled) | `src/config/release.mjs → prelaunch.productScreensApproved`, `src/config/media.mjs → productScreens` |
| 17 | **N0 release target**: may the pre-registration site go public while products are `building` (status disclosed on every page)? Needs a separate gate mode; not implemented without approval | `scripts/release.mjs` |
