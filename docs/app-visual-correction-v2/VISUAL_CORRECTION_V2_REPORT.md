# FF-APP-UI-CORRECTION-002 — Visual correction V2 report

Written for: the owner and the Creative Director, for visual acceptance.

**Status: OWNER APPROVED (2026-12-04).** The owner approved the delivered correction at `8a70274` for use, as reported. Nothing was deployed. Production deployment still needs its own Founder approval and the applicable release gates.

The open items under "Remaining visual issues and decisions for the owner" were not part of this approval and remain open: OPS-001/002/003 embedded logo, STATE-001 and MKT-004 semantic review. Those assets stay unused.

## Source and baseline
- **Branch:** `feat/app-visual-correction-002`, worktree `C:\Projects\FindFix-VIS`.
- **Base:** `bcc4136`, the rejected FF-APP-UI-INTEGRATION-001 implementation on `feat/app-visual-integration-001`. That branch and its worktree (`C:\Projects\FindFix-Visual`) still have another agent's uncommitted changes, and they were not touched.
- **Masters:** `C:\Projects\FINDFIX_APP_VISUAL_ASSETS`, V7.0. All 29 still match `SHA256SUMS.txt` after the build. No master was modified and no image was generated.
- **Derivatives:** WebP files in `assets/visual-*`, built by `node scripts/build-app-visuals.js C:\Projects\FINDFIX_APP_VISUAL_ASSETS`. The script refuses a master whose checksum does not match. AVIF is not produced: the encoder in this toolchain (Chromium canvas) cannot write AVIF, and no new dependency was added.
- **Evidence:** `C:\Projects\FINDFIX_VISUAL_CORRECTION_V2\{before,after}\<width>\*.png`, viewport-only, real logins on the synthetic UAT data in `findfix_uat_vis`. `qa-metrics.json` holds the automated checks.

## Why the previous implementation was rejected, and what replaced it
| Component | Previous (bcc4136) | Correction |
|---|---|---|
| Customer home hero (`public/customerhome.js`, HERO-001) | A navy card with a text column, plus the artwork as a separate `<img>` in a grid. On phones the image was stacked **below** the CTA, with its own radius and padding. | `visualHero()`: the artwork is the card (absolute, `object-fit: cover`, art-directed `object-position`). Greeting, heading, one short line and the existing "จองบริการ" action sit in the blue-wave safe zone on the left. A localized scrim covers only the text zone. Mobile height is about 196 px. Search follows directly. |
| Marketplace hero (`public/marketplace.js`, MKT-001) | The same stacked text-then-image pattern. | `visualHero()` with the three technicians kept on the right. On phones ≤480 px the copy is anchored to the lower left, over uniforms and never over faces. On 481–899 px the safe width is 44%, so the heading wraps before the left technician's face. No new action was invented: search and filters follow directly. |
| Category cards (Marketplace `#/` row and `#/p/:slug`, SVC-001…006) | A small 112 px white pill with a thumbnail and a disconnected label below it. | `categoryCard()`: the artwork fills a 16:10 card and the live category name sits in the left gradient zone (58% width). The pressed state is a ring plus a check mark. A `class` merge bug in the first draft (the attrs spread overwrote the card class) was found in a rendered review and fixed. |
| Customer service product cards (`.mk-service`) | Artwork inset with 8 px padding and its own radius inside the card. | Price and duration need a readable area, so these remain product cards. The artwork is now the card's **edge-to-edge media region** (no inset, no inner radius), with live information below. |
| Business dashboard header (`public/workspace.js`) | A light background with a nested white box behind the title (a card in a card). | The signature navy background (BG-001) is the header's own background. Title, business name and the existing "＋ สร้างงาน" action are live on it. Left-aligned on phones. No data on the artwork. |
| Technician home and profile header (`public/techhome.js`) | Navy background under an extra opaque gradient. | The signature navy background as the container itself. Avatar, date, greeting, status chip and bell are live. Metrics and job cards stay on plain surfaces. |
| Information cards (representative branded cards) | — | Customer "ผู้ให้บริการของคุณ" card on the signature light background (BG-002). Technician quick-offer banner on the signature green background (BG-003), with a localized dark scrim behind the text for AA contrast. |
| Customer empty bookings | Used STATE-001 empty-bookings, whose prominent green checkmark QC flagged as reading like success. | STATE-002 (neutral clipboard and toolbox) with the existing explicit text. |

**OPS-001 and OPS-003 not deployed.** The mandate asks for the technician-workspace and business-management artwork as full-bleed heroes. FINAL_QC_REPORT records an inaccurate generated FindFix logo in both, and the logo sits in the top-left, which is the artwork's own text-safe area. Using them would publish an incorrect brand mark, and live text would land on the logo. Both are REQUIRES REVIEW. The headers use the approved, logo-free navy signature background with the same layered architecture. Switching to OPS-001/003 after the Creative Director disposes of the exception is a CSS background change.

## Safe-zone audit (full-bleed assets)
| Asset | Class | Text-safe zone | Subject and focal point | Text | CTA | Mobile crop | Desktop crop |
|---|---|---|---|---|---|---|---|
| HERO-001 customer-home | A | left ~50% (blue wave) | technician at 55–90% x, face in the upper third | white | left, below copy | focus 74% 18%, safe 60% | focus 80% 12%, safe 50% |
| MKT-001 discovery | A | left ~35% | 3 technicians from 35% x, faces in the upper half | white | none added | ≤480: bottom-left copy, safe 66%; 481–899: safe 44% | focus 100% 16%, safe 44% |
| SVC-001…006 | B | left ~40% gradient | equipment or person on the right | white | the card itself | focus 78% 50% | same |
| BG-001 navy | C | center and left | edge geometry bottom-right | white | inherits | 70% 60% | same |
| BG-002 light | C | center and left | geometry top-right | navy | — | 100% 0% | same |
| BG-003 green | C | left with scrim | bright diagonal right | white over scrim | — | 0% 40% | same |
| OPS-001 / OPS-003 | A | left, **contains an inaccurate logo** | technician / business owner | — | — | not deployed | not deployed |

## Asset integration map (all 29)
| ID | File | Status | Where / reason |
|---|---|---|---|
| FF-APP-HERO-001 | ff-app-hero-customer-home.png | INTEGRATED | Customer app `/#custhome`, `visualHero` (full-bleed) |
| FF-APP-HERO-002 | ff-app-hero-booking.png | INTEGRATED | Customer booking step (`public/booking.js`), transparent illustration beside the form |
| FF-APP-HERO-003 | ff-app-hero-technician.png | RESERVED | No screen where a generic friendly-technician illustration adds information |
| FF-APP-SVC-001…006 | ff-app-category-*.png | INTEGRATED | Marketplace category cards (`#/`, `#/p/:slug`) and the media region of customer service cards. `tools` is the generic fallback. |
| FF-APP-MKT-001 | ff-app-marketplace-discovery.png | INTEGRATED | Marketplace home hero (full-bleed) |
| FF-APP-MKT-002 | ff-app-marketplace-compare.png | RESERVED | The compare pages work without it; no placement yet |
| FF-APP-MKT-003 | ff-app-marketplace-request.png | INTEGRATED | Marketplace `#/new` heading and the network portal request card (transparent) |
| FF-APP-MKT-004 | ff-app-marketplace-provider-trust.png | REQUIRES REVIEW | Shield and checkmark can read as verification or endorsement; not shown next to providers |
| FF-APP-OPS-001 | ff-app-technician-workspace.png | REQUIRES REVIEW | Inaccurate embedded logo in the text-safe area (QC) |
| FF-APP-OPS-002 | ff-app-operations-schedule.png | REQUIRES REVIEW | Inaccurate embedded logo (QC) |
| FF-APP-OPS-003 | ff-app-business-management.png | REQUIRES REVIEW | Inaccurate embedded logo in the text-safe area (QC) |
| FF-APP-OPS-004 | ff-app-business-team.png | INTEGRATED | Business dashboard team empty state (transparent) |
| FF-APP-STATE-001 | ff-app-state-empty-bookings.png | REQUIRES REVIEW | Checkmark can read as success (QC); its derivative was removed |
| FF-APP-STATE-002 | ff-app-state-empty-jobs.png | INTEGRATED | Technician home with no job; customer home with no bookings |
| FF-APP-STATE-003 | ff-app-state-no-results.png | INTEGRATED | Customer service search, Marketplace no providers, join directory search |
| FF-APP-STATE-004 | ff-app-state-booking-success.png | INTEGRATED | Job dialog right after a customer booking, only when the job is CONFIRMED |
| FF-APP-STATE-005 | ff-app-state-job-completed.png | INTEGRATED | Technician job dialog, only when ACCEPTED (customer confirmed) |
| FF-APP-STATE-006 | ff-app-state-pending-response.png | INTEGRATED | Job dialog after a booking that is still SEARCHING or ADMIN_FALLBACK |
| FF-APP-SUP-001 | ff-app-support-help-center.png | RESERVED | No help-center screen exists |
| FF-APP-SUP-002 | ff-app-support-communication.png | RESERVED | No support chat exists |
| FF-APP-SUP-003 | ff-app-support-report-issue.png | INTEGRATED | Claims "แจ้งปัญหา" (transparent) |
| FF-APP-BG-001 | ff-app-background-signature-navy.png | INTEGRATED | Business dashboard header; technician home and profile headers |
| FF-APP-BG-002 | ff-app-background-signature-light.png | INTEGRATED | Customer provider information card |
| FF-APP-BG-003 | ff-app-background-signature-green.png | INTEGRATED | Technician quick-offer banner (with scrim) |

**Totals:** 19 assets integrated (HERO-001, HERO-002, SVC ×6, MKT-001, MKT-003, OPS-004, STATE-002…006, SUP-003, BG ×3). 5 RESERVED. 5 REQUIRES REVIEW. 0 BLOCKED by technical defect.

## Derivative sizes (WebP, quality 0.84)
Masters are 0.3–2.1 MB each; derivatives are 6–81 KB.
- Hero: 480 / 768 / 1200 w = 17 / 28 / 54 KB (customer) and 25 / 42 / 81 KB (Marketplace).
- Categories: 320 / 640 w = 11–14 / 28–38 KB.
- Backgrounds: 640 / 1280 w = 6–10 / 14–22 KB.
- Hero images load eagerly with `fetchpriority=high`, because they are the LCP element. Category and product images are lazy-loaded with explicit width and height. Backgrounds use `image-set` at 1x/2x.

No network performance profile (LCP/CLS trace) was recorded in this correction, so no performance improvement is claimed.

## Verification
- **Rendered review:** I inspected the screenshots myself at 320, 360, 390, 430, 768, 1024 and 1440 px. That inspection found four defects, all fixed before the final capture:
  - The category-card class bug.
  - The centered business header on phones.
  - A clipped face and forehead on the customer hero at 1440 px.
  - The Marketplace heading touching a face at 768 px.
- **Automated checks per screen and width (`qa-metrics.json`):**
  - Horizontal overflow: 0 px.
  - Hero text inside the hero: yes.
  - No inset image in any hero.
  - Text contrast measured against the actual rendered artwork pixels (10th percentile per text line): all lines meet AA (4.5:1, or 3:1 for large text).
- **Final QA capture (after all fixes):** 77 screenshots across 7 widths, before and after. `afterIssues: []`.
- **Regression.** Same synthetic data; every browser script ran with `FF_EVIDENCE_DIR` under `.local/reg/`.
  - Unit tests: **PASS**, 37 pass, 0 fail.
  - `browser-test` (core E2E): **PASS**.
  - MP-001: **PASS** (10 audits, 7 widths).
  - MP-003: **PASS** (20 audits, 5 widths).
  - M08: **PASS**.
  - ACCEPTANCE-001: **PASS**.
  - M06: **PASS** (14 audits including contrast, 0 issues).
  - UI-001 first run: **FAIL**. The "ไม่มีงานที่กำลังทำ" chip on the technician header used a translucent white fill (`#ffffff1f`), and the audit reads that as white on white. Fixed in the product: the chip and bell on the navy surface now use an opaque `#1d3d6b`. The audit itself is unchanged. Rerun: **PASS** (13 audits including contrast, 0 issues, 7 widths).
  - R3 first run: **FAIL**. It waited for the removed customer `.mk-hero` class. The selector was moved to `.ff-visual-hero.ff-hero--hero-customer-home`, with an added assertion that the h1 is live text inside the composition. Rerun: **PASS** (73 screens, 73 audits).
  - After both fixes, `browser-test` and MP-001 were rerun: **PASS**.
  - Integration and isolated suites (`scripts/test-integration.js`): **NOT RUN**. The change is frontend-only, with no server, API, schema or permission change.

## Modified files
- `public/app-visuals.js`: `visualHero`, `categoryCard`, `surface`, `serviceCategory`.
- `public/customerhome.js`, `public/marketplace.js`, `public/category-art.js`, `public/techhome.js`, `public/workspace.js`.
- `public/styles.css`: the rejected `visual-*` hero, category and header rules were replaced by the `ff-*` architecture block.
- `scripts/build-app-visuals.js` (derivative selection).
- `scripts/browser-mp001-test.js`, `scripts/browser-r3-test.js` and `scripts/browser-ui001-test.js`: selectors moved from the removed `.mk-hero` and stacked-image classes to the integrated structure. They now assert that the heading is live text inside the artwork card. No assertion was removed or relaxed.
- `assets/visual-*.webp`: added hero 768/1200, discovery 480/768/1200, backgrounds 640/1280 including green. Removed empty-bookings-240, hero-960, discovery-640 and light-960.

## Remaining visual issues and decisions for the owner
1. OPS-001, OPS-002 and OPS-003 need a Creative Director decision on the embedded logo before they can be used as the technician and business heroes.
2. STATE-001 and MKT-004 need a semantic review (success-looking checkmark; verification-looking shield).
3. Customer service cards repeat the aircon artwork when a business offers several aircon services. That is the real catalogue, mapped by service name; there is no per-service artwork.
4. The AVIF format is not produced; WebP only.
5. Dark mode does not exist in the app, so it was not reviewed.
6. Real devices and screen readers were not tested.

## Rollback
The change is frontend-only: no API, schema, migration, data or permission change. To revert, check out the previous commit of the branch (or `bcc4136`) for `public/` and `assets/`. No data step is needed. The masters stay untouched in `C:\Projects\FINDFIX_APP_VISUAL_ASSETS`.
