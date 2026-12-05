# FINDFIX-MULTISERVICE-VISUAL-TRANSFORMATION-001: implementation report

**Status:** implemented on a branch. It needs Founder review. It is not deployed and not pushed.

## A. Checkpoint
- **Branch:** `feat/multiservice-visual-001`, worktree `C:\Projects\FindFix-MS`. It starts from `d4c8ed7`, the approved RC-002 code. `release/rc-002`, the VIS worktree and the server workloads were not touched.
- **Preview:** `http://127.0.0.1:3356` (local loopback only) on the new synthetic database `findfix_uat_ms`.
  - Marketplace: `/marketplace.html`
  - Customer app: `/` (`uat-home-customer@example.test`, or `uat-customer1@example.test` for the aircon shop)
  - The password is the usual synthetic one.
- **Evidence:** `C:\Projects\FINDFIX_MULTISERVICE_REVIEW\{before,after}\<width>\*.png`, with `qa-before.json`, `qa-after.json` and `multi-trade-forms.json` alongside.
  - "Before" is the approved build (port 3352, `findfix_uat_vis`). "After" is this branch.

## What changed
**Problem-first Marketplace home (`public/marketplace.js`).**
- **Hero.** The multi-trade discovery artwork (MKT-001: electrician, plumber, driller) is the card.
  - The live heading "วันนี้มีอะไรให้เราช่วย?", the brand line "ทุกปัญหาเรื่องบ้าน มีทางแก้" and the real action "บอกปัญหาของคุณ" sit in the left blue negative space.
  - On phones the crop shows the artwork's left wave, so the copy never covers a face or a hand.
- **Unified search ("ค้นหาบริการ หรือบอกปัญหาของคุณ").**
  - It filters providers.
  - It offers "บอกปัญหา “…”", a real request with the typed text.
  - It suggests related trades. This is a keyword match, not a diagnosis.
- **Two entry paths:** "รู้ว่าต้องใช้บริการอะไร" and "มีปัญหา แต่ไม่แน่ใจว่าต้องเรียกใคร".
- **Every active platform category is shown** (20 in UAT). The categories come from the new public read endpoint.
  - Trades with genuine approved artwork appear as artwork cards: plumbing, electrical, cleaning, general repair, handyman and aircon. Aircon is fifth, not first.
  - Every other trade appears as an icon tile. No trade is shown with another trade's photograph.
  - Each tile shows its real provider count. With no providers it says "ยังไม่มีผู้ให้บริการในหมวดนี้", and the request option stays available.
- **"ไม่แน่ใจว่าต้องเรียกช่างแบบไหน?" section.** It lists the ten example problems from the directive. Each opens the real request form with the problem prefilled and a suggested category that the customer can change.
- **Request form in problem mode.**
  - Electrical, gas and structural cues show safety guidance: 199 for fire, 1784 for disasters.
  - The form states that the request is not an emergency service.
  - It explains that the repair price comes only from the provider's quotation.
  - Urgent assistance is not offered: the Marketplace has no emergency dispatch.

**Customer app home (`public/customerhome.js`).**
- **Hero.** HERO-001 now carries "วันนี้มีอะไรให้เราช่วย?" and "ทุกปัญหาเรื่องบ้าน มีทางแก้", with the existing booking action.
- **Unified search.** It matches service names and described problems against this business's real services.
- **Problem chips.** They narrow to the shop's real matching services.
  - If the shop has nothing that matches, the app says so: "ร้านนี้ยังไม่มีบริการที่ตรงกับปัญหานี้". It offers the shop's real inspection service when the shop has one.
  - The tenant app never sends the customer to other businesses.
- **"บริการยอดนิยม" is renamed "บริการที่เปิดจอง".** There is no popularity data behind the old title.
- **Service card media.** A service uses its trade's artwork, or the trade icon when no approved artwork depicts it. Before, the toolbox photo was the fallback for every unknown service.

**Shared pieces.**
- `public/service-taxonomy.js` (new) is presentation only. It holds the 20 trades with their icons, the artwork they really match, the problem examples and the safety texts.
  - The categories themselves stay platform-configured in `service_categories`, through the existing platform admin "หมวดบริการ".
  - A business's services stay in its own catalogue. No hard-coded trade attributes enter any workflow.
- Shared visual helpers:
  - `app-visuals.js`: `categoryTile()`, `serviceMedia()`.
  - `category-art.js`: delegates to the taxonomy.
  - `ui.js`: 15 new line icons in the existing style.
- `server/public-profiles.js`: new `GET /api/public/categories`. It is read-only, rate-limited and closed when the directory is closed. It returns active categories as code and name only.
  - No schema, migration or permission change.
- `scripts/uat-seed.js` adds synthetic data only:
  - 16 more platform categories.
  - One multi-trade business, "บ้านดีมัลติเซอร์วิส", with a technician and a customer login. It offers 8 services: inspection, electrical, plumbing, appliance, cleaning, furniture, painting and aircon.
  - Each service has its own trade questions and units, published to the Marketplace as instant booking, quotation or both.
- Partner, Business, Pay, Growth, Pro and Admin screens: **no change.** They stay operational and data-first. Their headers already use the approved signature backgrounds from the previous task.

## B. Assets
**Available:** 29 approved masters (`C:\Projects\FINDFIX_APP_VISUAL_ASSETS`, V7.0, checksums unchanged).

**Integrated: 19.** This is the same set as the approved V2 correction.
- No master was modified and no image was generated.
- No new derivatives were needed. The existing WebP set covers every new placement.

**New or changed placements:**
| Asset | Placement |
|---|---|
| MKT-001 | Problem-first hero with a real CTA. New phone art direction: `--focus: 0% 20%`, safe zone 47% (50% at 320 px). |
| MKT-003 | Now also in the Marketplace problem section and the problem request heading. |
| HERO-001 | New problem-first copy. |
| SVC-001…006 | Bound to trades by taxonomy. "tools" is now used only for the handyman category ("ช่างทั่วไป"), no longer as a generic fallback. |

**Still unused, with reasons unchanged from the approved V2 report:**
- REQUIRES REVIEW: OPS-001, OPS-002 and OPS-003 (inaccurate embedded logo); STATE-001 and MKT-004 (semantic review).
- RESERVED: HERO-003, MKT-002, SUP-001 and SUP-002 (no screen where they add information).

## C. Visual evidence
Screens at 320, 375, 390, 430, 768, 1024 and 1440 px:
- Marketplace home, before and after.
- Problem request.
- Customer home for the aircon shop, before and after.
- Customer home for the multi-trade shop.
- Partner home and Business home.

Additional screens:
- Search for a problem.
- Empty category.
- Problem chip.
- An electrical problem at the aircon-only shop.
- The multi-trade provider profile.
- One form per trade offer (`after/390/offer-1…8.png`).

**Rendered review:** I inspected the screenshots and found and fixed three defects before the final capture.
1. On phones, the Marketplace hero heading sat over the left technician's face. The phone composition was re-art-directed.
2. At 768 px the artwork category row left an empty gap. It now uses 3 columns on tablets and a full-width grid on desktop.
3. On the problem form, the illustration wrapped onto its own line. It now stays beside the heading.

**Automated audit, final capture (all 7 widths):**
- Horizontal overflow: 0.
- Hero heading and action inside the artwork: yes.
- Broken images: 0.
- One flag predates this change: the Business dashboard filter chips are under 40 px. The before build shows the same flag, and this screen was not changed.

## D. Functional evidence
- **Multi-trade checks:** 24 of 25 PASS on synthetic data, through real logins and real API calls.
  - A problem request ("น้ำรั่ว ไม่ทราบสาเหตุ") was created through `/api/consumer/requests`.
  - The electrical request is preselected as "ไฟฟ้าในบ้าน", with safety guidance.
  - Electrical, plumbing, appliance, cleaning, furniture, painting and inspection never ask BTU or unit count.
  - Painting asks "พื้นที่ผนังโดยประมาณ (ตร.ม.)".
  - Plumbing is quotation-only, with no fixed repair price.
  - The customer chip "น้ำรั่ว" narrows the list to the shop's real plumbing and inspection services.
  - The aircon-only shop answers an electrical problem honestly.
  - The one check that did not pass is a gap that existed before this change; see F.1.
- **Unit tests:** PASS, 37/0.
- **Integration `public-profiles.test.js`:** PASS, 8/0. It includes the new categories endpoint: closed while the directory is closed, active categories only, no ids.
- **Browser suites:**
  - UI-001, R3, M06 and core `browser-test`: PASS on the first run.
  - MP-001 and MP-003 failed on the first run because of test selectors, and PASS after the fix:
    - Both tests still looked for the old search label "ค้นหาผู้ให้บริการ"; the label is now "ค้นหาบริการหรือบอกปัญหา".
    - In MP-001, the no-results image locator `.mp-main .visual-state` also matched the new problem-section illustration. It was narrowed to `.mp-list .visual-state`.
    - No assertion was removed or relaxed.
  - Rerun results: MP-001 PASS (10 audits, 7 widths); MP-003 PASS (20 audits, 5 widths).
- **Full integration and isolated suites:** NOT RUN. The only server change is one read-only endpoint, and its test file was run.

## E. Missing assets (all OPTIONAL)
The app works and stays truthful without them, because icon tiles cover every trade. Add them only if the Founder wants artwork parity for the most-used trades. The other trades (doors and locks, pest control, garden, internet and smart home, moving, renovation, deep cleaning) work well as icon tiles; no artwork is recommended for them.

**Shared specification for every prompt below (same as B02 SVC-001…006):**
- 1672×941 px (16:9), PNG, RGB, no transparency.
- Photograph on the right (about 50–100% x). The left 40% is a smooth deep-blue gradient wave (#06234D to #005BC5) with a thin green (#169C46) curve at the lower left; this is the live label zone.
- Mobile crop uses object-position at 78% 50%. Nothing important may sit left of 45% x.
- **No logo, brand mark, text, watermark or price anywhere.** OPS-001 to 003 were blocked for an inaccurate embedded logo.

| Priority | Asset ID | Filename | Target |
|---|---|---|---|
| 1 | FF-APP-SVC-007 | ff-app-category-inspection.png | Marketplace category card "ตรวจเช็กและวิเคราะห์ปัญหา"; media for inspection service cards. This is the core of the problem-first path. |
| 2 | FF-APP-SVC-008 | ff-app-category-appliance.png | Category card "ซ่อมเครื่องใช้ไฟฟ้า"; appliance service cards |
| 3 | FF-APP-SVC-009 | ff-app-category-painting.png | Category card "ทาสีและตกแต่ง"; painting service cards |
| 4 | FF-APP-SVC-010 | ff-app-category-carpentry.png | Category card "เฟอร์นิเจอร์และงานไม้"; furniture assembly service cards |
| 5 | FF-APP-SVC-011 | ff-app-category-roofing.png | Category card "หลังคาและกันซึม" |
| 6 | FF-APP-SVC-012 | ff-app-category-security.png | Category card "กล้องวงจรปิดและระบบความปลอดภัย" |

No existing asset can serve these trades. SVC-001…006 depict aircon, plumbing, electrical, cleaning, repair and a toolbox, and reusing them would misrepresent the trade.

**Prompts:**

**SVC-007 inspection**
> Photorealistic commercial photograph, 16:9, 1672×941. A friendly Thai home-service technician in a plain navy work uniform with small green shoulder accents (no logo, no text) kneels beside an interior wall of a modern Thai home. He uses a moisture meter and a flashlight to inspect a faint damp patch near the skirting. A tablet with an abstract checklist (no readable text) rests on a toolbox. The subject and equipment occupy the right 55% of the frame. The left 40% is a clean, smooth deep-blue gradient wave (#06234D to #005BC5) with a thin vivid green (#169C46) curve at the lower left, empty for text. Soft natural daylight, shallow depth of field, premium and trustworthy mood, true-to-life skin tones. No logos, no brand marks, no text, no watermark.

**SVC-008 appliance**
> Photorealistic commercial photograph, 16:9, 1672×941. A Thai technician in a plain navy uniform with green shoulder accents (no logo) repairs a front-loading washing machine in a bright laundry corner. The back panel is open, and he uses a multimeter, with a neat tool roll beside him. The subject is in the right 55%. The left 40% is a smooth deep-blue gradient wave (#06234D to #005BC5) with a thin green (#169C46) curve at the lower left, empty for text. Clean, premium, realistic. No logos, no appliance brand names, no text, no watermark.

**SVC-009 painting**
> Photorealistic commercial photograph, 16:9, 1672×941. A Thai painter in a plain navy uniform with green shoulder accents (no logo) rolls warm white paint onto a living-room wall. Masking tape and a drop cloth are neatly placed, with a paint tray and an extension pole. The subject is in the right 55%. The left 40% is a smooth deep-blue gradient wave (#06234D to #005BC5) with a thin green (#169C46) curve at the lower left, empty for text. Bright, tidy, premium. No logos, no can labels, no text, no watermark.

**SVC-010 carpentry and furniture**
> Photorealistic commercial photograph, 16:9, 1672×941. A Thai technician in a plain navy uniform with green shoulder accents (no logo) assembles a light-oak wardrobe in a modern bedroom with a cordless screwdriver. Hardware is organised in a small tray. The subject is in the right 55%. The left 40% is a smooth deep-blue gradient wave (#06234D to #005BC5) with a thin green (#169C46) curve at the lower left, empty for text. Natural light, premium realism. No logos, no packaging text, no watermark.

**SVC-011 roofing and waterproofing**
> Photorealistic commercial photograph, 16:9, 1672×941. A Thai technician in a plain navy uniform with green shoulder accents, wearing a safety harness and a helmet (no logo), applies a waterproof membrane coating along a roof edge of a modern Thai townhouse under a clear sky. The safe working posture is clearly visible. The subject is in the right 55%. The left 40% is a smooth deep-blue gradient wave (#06234D to #005BC5) with a thin green (#169C46) curve at the lower left, empty for text. Premium, realistic, safety-correct. No logos, no text, no watermark.

**SVC-012 security**
> Photorealistic commercial photograph, 16:9, 1672×941. A Thai technician in a plain navy uniform with green shoulder accents (no logo) stands on a short stable ladder and mounts a white dome CCTV camera under the eave of a modern Thai house. A small network box hangs open nearby with neat cabling. The subject is in the right 55%. The left 40% is a smooth deep-blue gradient wave (#06234D to #005BC5) with a thin green (#169C46) curve at the lower left, empty for text. Clean, premium, trustworthy. No logos, no camera brand marks, no text, no watermark.

## F. Remaining blockers and gaps (actual)
1. ~~Instant booking does not collect trade questions.~~ **Resolved; see G.** Requirements now apply to every booking channel.
2. **No photo attachment on requests or bookings.** There is no backend storage for request photos, so no attach button was added.
3. **Urgent assistance is not offered in the Marketplace** (no emergency dispatch there). Tenant urgent booking is unchanged.
4. Production categories must be added by the platform admin through the existing "หมวดบริการ" screen. The 20 UAT categories exist only in the synthetic seed.
5. The OPS, STATE-001 and MKT-004 asset decisions are still open, from the previous task.
6. Real devices and screen readers were not tested.

## G. Service requirements in every booking channel
Two follow-up tasks: FINDFIX-MULTISERVICE finalization (`084fb92`, `a7f2d71`) and FINDFIX-SHARED-SERVICE-REQUIREMENTS-001.

**Who controls the questions**
- The business owns the questions for each service:
  - from the service catalogue: "บริการและราคา" → "คำถามสำหรับลูกค้า", through `PUT /api/services/:id/requirements`;
  - or from the Marketplace tab, which uses the same editor and the same definitions.
- The questions apply whether or not the business uses the Marketplace.
- Answer types: text, number (with unit, minimum and maximum), single choice, multiple choice, yes/no; each can be required or optional.
- `affects` on a question:
  - `QUANTITY`: the answer is the booking quantity. The existing engine prices it per unit and computes the first and additional minutes and the slots from it. Only one such question per service: required, a whole number, between 1 and 20.
  - `PRICE`: the engine cannot compute that price, so customers cannot book the service themselves (`QUOTATION_REQUIRED`) and Marketplace instant booking is off for it. Staff can still create the job.
  - `NONE`: information for the technician only.

**One engine for every channel**
- All checks run inside the existing engine, in `server/jobs.js` `requirementLines()` after `quote()`, per line item.
- Channels covered: the customer app (OWN), staff-created jobs, the storefront availability preview, and Marketplace instant booking.
- The client's configuration hash must match the current one; every answer is validated on the server.
- **Concurrency.** `quote()` holds each service row `FOR SHARE`, and a requirement change takes the row `FOR UPDATE`. A change racing a booking is therefore applied either after the booking commits, or before it, in which case the booking gets `ATTRIBUTES_CHANGED`. A booking is never saved with a stale snapshot.
- **Snapshot.** Written in the same job INSERT and immutable afterwards: `jobs.booking_requirements = {booking: source, lines: [{line, service_id, name, quantity, attributes, config_hash}]}`. It is shown in the job dialog to the business, the assigned technician and the customer.
- **Exempt callers.** Contract visits (agreements and representatives) and Network award conversions are marked `requirements: "exempt"`, because their terms come from the agreement or the accepted quotation.
- **OWN jobs** still record `commission_exempt=true`.

**Migrations (additive, with tested rollback)**
- 058: multiple-choice answers, `affects`, `jobs.booking_requirements` and its immutability guard, the configuration hash, and server-side category counts.
- 059: `service_requirement_list()`, shared by the tenant engine and the public projection, so both compute the same hash.

**Tests (candidate `4d7f275`)**
- New `test/integration/service-requirements.test.js`: 9/9 PASS, with Marketplace and Network switched off. It covers:
  - OWN customer booking with several line items, including the same service on two lines;
  - staff-created booking and the storefront preview;
  - missing, invalid, unknown and stale answers;
  - a configuration change racing a booking;
  - quantity, price and duration;
  - snapshot immutability, tenant isolation and the OWN commission exemption.
- `test/isolated/marketplace-requirements.test.js`: 7/7 PASS.
- Also PASS: rollback 2/2 (chain 059..020), availability 9/9, storefront 7/7, public-profiles 8/8, marketplace-instant 9/9, marketplace-lifecycle 6/6, unit 37/0.
- Rendered UAT on the preview (`findfix_uat_ms3`): 48/48 PASS, 0 audit issues at 7 widths. This includes the original 25 multi-trade scenarios, 4 real Marketplace instant bookings and 1 OWN customer-app booking.
- Browser suites: PASS for core `browser-test`, `browser-scheduling-test`, MP-001, MP-003, UI-001, R3 and M06.
- Full integration suite (`scripts/test-integration.js`): shared phase 376/376 PASS, isolated phase 37/37 PASS.
  - The first full run had 9 failures, all in the new test: it assumed the global Network switch was off, but an earlier suite leaves it on.
  - The test now turns the Marketplace and Network switches off itself and restores them afterwards. The product code is unchanged.
- Not covered: real devices, screen readers, production data. Nothing is deployed. The branch is not merged into `main`.
