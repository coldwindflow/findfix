# FF-001 — CWF Source Code & Reuse Assessment
Status: DONE (read-only static discovery). No CWF edits, no installs, no tests run, no production/DB access.

## Source inspected
- Repo: `github.com/coldwindflow/cwf-services-system` (only CWF repo found; all 5 local CWF worktrees point to it)
- Branch/commit: `main` @ `ab78cae9be7d58f3822b47fdadc5540e464b9bc5` (2026-10-23, "Merge PR #454")
- Reference clone: `C:\Projects\cwf-reference-readonly` (outside FindFix; push URL set to `DISABLED_READ_ONLY`)
- Note: local feature branches are newer than main (e.g. `fix/customer-app-booking-completion` 5bc96d9 2026-11-22, `fix/prepaid-lifecycle-db-gate-*` 2026-11-18). Assessment is pinned to main only.

## Stack & architecture
- Node 22 + Express 4, `pg` (raw SQL, no ORM), vanilla JS/HTML (no framework/build step), PWA (`sw.js`), web-push, Omise, LINE, Cloudinary.
- Monolith: `index.js` 25,118 lines (routes + schema bootstrap via `CREATE TABLE IF NOT EXISTS` at boot + helpers). Partial extraction into `server/services|routes|lib` (see `docs/INDEX_JS_SPLIT_PLAN.md`, `docs/REFACTOR_ROADMAP.md`).
- Migrations: `migrations/*.sql` (ad-hoc, per-feature runner scripts in `package.json`); core legacy tables (`users`, `technician_profiles`, `jobs`) not created in repo — only in `test/e2e/schema-core.sql`.
- Tests: `node --test test/*.test.js` (141 files), Playwright + real Postgres E2E `test/e2e/run-booking-e2e.js`, CI `.github/workflows/cwf-ci-tests.yml` (npm ci, npm test, postgres service).
- Tenancy: **none**. Zero `tenant_id/company_id/org_id` in JS/SQL. Identity keyed by `technician_username` TEXT.
- Money: `NUMERIC(12,2)` baht (`job_price`, `price`, `amount`), not integer satang.
- Auth: staff session via `getAuthContext` / `requireAdminSession` / `requireTechnicianSession` / `requireTechOwnsResolvedJob` (`index.js:1370-1800`), scrypt passwords (`index.js:2582`); customer JWT `server/customerAuth.js`.
- Existing `findfix/` folder in CWF repo = static mock (0 `fetch` calls) → not reusable as product.

## Core engines (priority: booking + dispatch)
| Area | Evidence (file : symbol) | Class | Multi-tenant change needed |
|---|---|---|---|
| Duration | `server/services/jobTiming.js` : `computeServiceDurationMin`, `computeServiceDurationMinMulti`, `steppedDuration`, `TURNAROUND_BUFFER_MIN`(env 30), `SLOT_STEP_MIN`=30, `minimumStartForDate` | REFACTOR | AC rules hardcoded (wash wall 60+30/unit, premium 80+50, coil 120+90, overhaul 180+120, non-wall 120+90, repair 60, install/parts = admin override). Move to tenant `ServicePlan` duration config (first/additional min per unit); keep CWF values as seed + parity tests. Buffer/step/TZ per tenant. |
| Collision / free slots | `index.js:23818` `listBusyBlocksForTechOnDate`, `index.js:23927` `buildStartIntervalsByCollision`, `buildTechWindowsMin`, `buildStartIntervalsForWindow`, `buildFreeIntervalsForWindow`, `mergeMinIntervals` | REUSE (extract) | Pure interval math → extract unchanged into a scheduling-core module; DB loader `listAssignedJobsForTechOnDate` must be tenant-scoped. |
| Availability | `server/services/booking/availabilityEngine.js` : `computePublicCustomerSlots`, `computeCalendarSummary`, `eligibleCustomerTechnicians`, `computeAdminAvailabilityByTech`, `computeForcedAvailability`, `diagnoseTechnicianEligibility`, `techMatchesAllCriteriaStrict` | REFACTOR | Already DI-based (`deps`). Add `tenant_id` to every query (`loadAdvanceCalendarMap`, `loadDailyUsageMap`, `loadServiceMatrixMap`, `loadSpecialMap`); replace AC-specific normalizers (`normalizeAcKey/WashKey/RepairKey`) with generic skill/service criteria. |
| Reservation / concurrency | `availabilityEngine.js:547` `reservePublicCustomerTechnician`: `pg_advisory_xact_lock(hashtext('customer_scheduled_auto_assign|'+date))` + calendar `FOR UPDATE` + re-check → 409 `CUSTOMER_SLOT_STALE` | REFACTOR | Lock key must include tenant (and ideally technician) — currently one global lock per date. Must become the single calendar authority for OWN/MARKETPLACE/REFERRAL (add `source`). |
| Fair assignment | `server/services/public/customerScheduledAssignment.js` : `rankCustomerScheduledCandidates`, `loadCustomerScheduledLoadMap` | REUSE (scope queries) | tenant filter on load map. |
| Daily caps / work calendar | `server/lib/technicianCalendar.js` : `resolveTechnicianCalendarCaps`, `normWorkDayPayload`, `validateLockedDaySafeEdit`, `loadLockedAdvanceUsageForDate`; tables `technician_monthly_work_calendar` (`index.js:11681`), `technician_special_slots_v2` (`index.js:11751`) | REUSE (+tenant cols) | composite keys (tenant_id, technician_id, work_date). |
| Multi-unit jobs | `server/services/booking/bookingJobUnits.js` : `ensureBookingJobUnits`, `loadCanonicalServiceCriteria`; tables `job_items`, `job_units`, `job_assignments` | REFACTOR | generic Asset/unit instead of AC fields. |
| Booking create | `server/services/booking/createBookingJob.js` : `createBookingJobService` (2,407 lines, DI) ; `adminBookingIdempotency.js` (`requestFingerprint`, `bookingToken`); `persistedBookingReplay.js`; `bookingApprovalService.js` | REFACTOR | Large; tightly coupled to CWF catalog/prepaid/packages. Extract scheduling path only; idempotency helpers REUSE. |
| Statuses | `bookingStatuses.js` : `JOB_STATUS` (Thai strings: รอดำเนินการ/รอช่างยืนยัน/รอตรวจสอบ/ไม่พบช่างรับงาน), `ASSIGNMENT_STATUS`, `OFFER_STATUS`; `PUT /jobs/:id/status` allow-list adds กำลังทำ/เสร็จแล้ว/ยกเลิก/ตีกลับ/งานแก้ไข | REWRITE (state machine) | Map to explicit code-based V2 state machine with transition table; keep Thai as labels. |
| Urgent dispatch / offers | `server/services/urgent/dispatch.js` : `createUrgentDispatchService` (zone gates, employment type, weekly off, ready-expiry, ranking `rankTechniciansForServiceZone`); `urgent/finalizer.js` `autoFinalizeUrgentJobs` (advisory lock, `setInterval` `index.js:18151`); `job_offers` (pending/accepted/declined/expired, `expires_at`), `job_offer_time_proposals` | REFACTOR | Gate logic reusable; scope by tenant; timer → tenant-aware job runner with idempotency. |
| Technician field flow | `index.js` routes: `POST /offers/:id/accept|decline|time-proposal` (18443-18655), `/jobs/:id/travel-start` (18745), `/checkin` (18810), `/assignment-done` (19829), `requireTechOwnsResolvedJob` | REFACTOR | Extract from monolith; assigned-technician-only check reuse. |
| Admin dispatch | `PUT /jobs/:id/assign` (13327), `POST /jobs/:id/dispatch_v2` (13537), `rebroadcast_offer_v2` (13428), `server/routes/admin/adminAvailability.js`, `adminBookings.js` | REFACTOR | see security risk below. |
| Zones | `server/services/serviceZoneResolver.js` | REUSE (tenant config) | zones per tenant. |
| Pricing | `server/pricing.js` `computeStandardPrice*`, `server/customerPricing.js`, `services/packages/*`, `booking/exactPricing.js` | REWRITE | AC/BTU hardcoded, NUMERIC baht. FindFix S03 needs price versions + snapshot + integer satang. Keep CWF values only as seed data. |
| Customer UI | `customer-app/modules/*` (vanilla SPA: `bookingScheduled.js` 1610, `bookingUrgent.js`, `availability.js`, `tracking.js`, `ui.js`); `customer-app/assets/customer-app.css` (42 CSS vars) | REFACTOR (UX patterns) | Preserve flow (3-step booking, slot picker, tracking); rebuild with FindFix tokens/brand (docs/DESIGN.md). |
| Tech/Admin UI | `tech.html`, `app.js` (7,403), `admin-*-v2.html/js`, `admin-v2-common.js` | REWRITE (UI) / keep workflow reference | page-per-file, CWF branding. |
| AI office, LINE OA, payroll/deductions, partner onboarding, AIR CARE, prepaid | `server/ai*`, `server/routes/adminAiOffice*`, `technicianIncome.js`, `partner*`, `services/prepaid/*` | OUT OF SCOPE for P0 (NEW later if needed) | — |
| Tenant, membership, RBAC, entitlements, subscription, audit/outbox | none | NEW | S01/S09. |

## Characterization tests available (reuse as parity suite)
Executed in FF-002 — see "FF-002 verified baseline" below (45 booking/dispatch files, 652 tests PASS; E2E API 13/13 PASS).

## FF-002 verified baseline (2026-11-26)
**Reference: `main` @ `ab78cae`.** Why: booking/dispatch engine files (`server/services/booking/*`, `urgent/*`, `jobTiming.js`, `technicianCalendar.js`, `customerScheduledAssignment.js`, `serviceZoneResolver.js`, pricing, `customer-app/modules/booking*|availability`) are byte-identical in `main`, `production/home-server` (0de0963), `fix/prepaid-lifecycle-db-gate-production|staging` and `staging/home-server-test`. Production differs only in partner-override (deferred) and the tech on-site note (`app.js`/`tech.html`, a7cef44). `main` has the merged DB-suite fixes (b7ab86a, 0177b9c). Newer branches are prepaid/release work and are not booking deltas.
**Pending delta (not baseline):** `fix/customer-app-booking-completion` @ `5bc96d9` (unmerged, 1 commit): reload/lost-confirmation recovery in `customer-app/modules/bookingScheduled.js` (+123), `createBookingJob.js` (+7), new `publicBookingIdempotency.js` (+20). Full suite 1832/0/4 there. Adopt only after it is merged upstream.

Behaviour FindFix must preserve (each item is covered by a passing CWF test or E2E scenario):
- Duration: per-line `computeServiceDurationMin` values (FF-001 table), multi-line sum, 0 = admin override needed (install/parts repair).
- Time grid: 30-min step, `TRAVEL_BUFFER_MIN` 30 after each job, same-day minimum start rounded up to the next step, Asia/Bangkok (`customerSlotBoundary`, `customerSameDayTiming`).
- Window fit (corrected 2026-11-27, FF-REVIEW-001 P1-1): CWF customer and admin slots require the service to **finish inside the technician window** (`availabilityEngine.js:443` start ≤ `window.endMin − durationMin`; `:595` reservation re-check; `:1094` admin slots). The earlier wording "a job may finish after 18:00" was wrong: it described the raw `buildStartIntervalsByCollision` helper and an `index.js` comment, not CWF booking behaviour.
- Algorithm vs business policy (M01-R1 Founder decision): FindFix reuses the CWF algorithms (duration stepping, collision kernel, caps, ranking, strict window fit as the default). The 09:00–18:00 hours, 30-minute buffer and Bangkok timezone are CWF tenant settings, not platform rules; every FindFix tenant configures its own hours, overnight shifts and overtime policy.
- Collision: a new start is forbidden in `(oldStart − (newDur+buffer), oldStart+oldDur+buffer)`, using merged busy blocks (`buildStartIntervalsByCollision`) (`customerBookingAvailabilityCharacterization`, `customerMultiServiceCalendar`).
- Capacity: per-day `max_jobs_per_day`/`max_units_per_day`, `day_status`, `can_accept_advance_job|urgent_job`; locked-day safe edits (`technicianCalendarWriteAndProfile.integration`).
- Reservation: transaction-scoped lock + calendar `FOR UPDATE` + re-check → 409 `CUSTOMER_SLOT_STALE`; 409 `SLOT_IN_PAST`; fair ranking (`customerScheduledCapacityFairness`, `customerBookingMutationCharacterization` 28).
- Urgent dispatch (E2E API1–API6): atomic offer set; a concurrent duplicate submit creates 1 job + 1 offer set; in an accept race exactly one assignment remains; cancel vs accept race gives one consistent outcome; a partial decline keeps searching; all declined or expired → trackable admin fallback; rebroadcast keeps partner/company/all; cancel is idempotent and rolls back on history failure; persisted kill switch works without restart.
- Recovery and privacy: `customerAppRecovery` (112), `customerBookingRecovery`, `customerTrackingPrivacy` (31), `trackingGpsRecovery` (24).

UI reuse (per component; no full rewrite approved):
| Component | Evidence | Class |
|---|---|---|
| Time/slot helpers | `customer-app/modules/availability.js` (`minimumStartForDate`, `ceilToStep`, `normalizePublicSlots`, `selectedSlotIsCurrent`, `bangkokNowParts`) | REUSE |
| 3-step scheduled booking + slot picker + reload recovery | `customer-app/modules/bookingScheduled.js` (+5bc96d9 delta); tests `customerAppThreeStepBooking` 19, `customerAppRecovery` 112 | REFACTOR (FindFix tokens/brand, generic services) |
| Urgent booking flow | `customer-app/modules/bookingUrgent.js`; `customerUrgentDirectAutoOffer`, `customerUrgentPreferredTimeGps` | REFACTOR |
| Tracking page | `customer-app/modules/tracking.js` + `server/services/public/trackingPrivacy.js`; `customerTrackingFullReadUi` 56 | REFACTOR |
| Admin add-job slot picker | `admin-add-v2.js`; `adminAddJobThaiUiAndSlotPicker` 17 | REFACTOR |
| Homepage/CMS/store renderers | `customer-app/modules/ui.js` `renderHomepage*`, `store.js` | REWRITE only CWF-branded marketing parts; keep the pattern |
| Design tokens | `customer-app/assets/customer-app.css` (42 vars, 601 `var(--)` uses) | REFACTOR into FindFix central tokens |

## Risks
1. **CWF security — CONFIRMED at runtime, locally only (FF-002):** an anonymous caller (no cookie, header or token) on a throwaway DB with synthetic data got:
   - `PUT /jobs/:id/assign` `{mode:"forced"}` → **200**; wrote `technician_username`, `technician_team` and a `job_team_members` row.
   - `PUT /jobs/:id/status` `{status:"ยกเลิก"}` → **200**; `job_status` changed.
   - `POST /jobs/:id/dispatch_v2` → **200** (forced dispatch, even on a cancelled job).
   - `DELETE /jobs/:id/admin-delete` → got past the guard into the delete transaction. It rolled back only because a table is missing from the test schema (42P01). The 400 message also discloses the booking code, and the only confirmation it needs is `confirm_code:"DELETE"`.
   - Root cause: those first two routes have no guard. `requireAdminSoft` (`index.js:13690`) lets callers through when no role is sent and trusts a client-supplied `x-user-role` / `?role=` / body `role`. It guards 25 routes; the 23 under `/admin/*` are still protected by `app.use("/admin", requireAdminSession)` (`index.js:4354`, verified 401). Exposed: the non-`/admin` routes `/jobs/:id/dispatch_v2` (13537) and `/jobs/:id/admin-delete` (17035), plus the two unguarded routes.
   - Controls behave correctly: `/checkin`, `/technicians/:u/accept-status` and `/admin/jobs_v2` → 401.
   - Production was NOT probed. Escalate to the CWF owner. FindFix must authorize every command server-side and must never trust client-supplied roles.
2. Global per-date advisory lock is not tenant-safe and serializes all bookings per day.
3. Core collision helpers live in the 25k-line `index.js`; extraction risk without characterization tests.
4. Schema bootstrapped at runtime + legacy tables outside repo → no reproducible migration baseline.
5. Money in NUMERIC baht vs FindFix integer satang → conversion layer + tests required.
6. main lags newer local branches; parity target must be pinned per commit.

## Blockers
- Implementation remains BLOCKED pending G0/G1 founder approvals (TASKS.md, V3 04).
- FF-002: CWF baseline executed (see TEST_EVIDENCE.md). The browser E2E scenarios (Playwright, scheduled-booking UI) are NOT RUN because Playwright is not a CWF dependency and installing it was outside the approved scope. FindFix parity cannot be claimed until the ported suite passes on FindFix.


## M02 reuse record (2026-11-28, implementation-author note)
- **Booking ticket / tracking:** CWF server/services/booking/bookingTicket.js builds a ticket containing the customer name, phone and exact total and is addressed by booking_code; server/services/public/trackingPrivacy.js adds signed selection references and phone lookup. M02 kept the idea of an HMAC-signed reference and constant-time handling but implemented an original design: a hashed capability token in the URL fragment, a fixed minimal projection with no contact data, address, price or ids, uniform 404s and throttling (anti-enumeration is a mandate requirement that booking-code plus phone lookup does not give). No CWF code was copied.
- **Notifications:** CWF notification code is LINE-specific and coupled to CWF production flows (customerBookingAdminNotifications, prepaidLineNotification). M02 extended FindFix's own outbox/audit pattern with a provider boundary; nothing was copied and no CWF credential or channel was used.
- **Scheduling, dispatch and lifecycle** continue to reuse the CWF algorithms recorded earlier; M02 did not change them.
- CWF source was inspected read-only; CWF was not modified.

## M03 reuse record (2026-11-28, implementation-author note)
- **Notifications (inspected before extending; read-only, cwf-reference-readonly at ab78cae):** CWF has no generic notification engine; its messaging is LINE-specific and embedded in booking approval, booking creation and prepaid flows (server/services/prepaid/prepaidLineNotification.js, server/services/booking/bookingApprovalService.js). Decision: extend FindFix's own M02 engine (planning in the business transaction, send-time eligibility, provider boundary); nothing copied; no CWF channel or credential used.
- **PDF:** CWF has no server-side PDF library (no pdfkit/puppeteer in server/ or package.json); FindFix uses pdfkit + Noto Sans Thai.
- **Inventory/purchasing:** CWF server code has no inventory/warehouse/stock module (grep negative); FindFix built it for the tenant's own operations. No Supplier Network.
- **Booking, availability, scheduling, dispatch, job lifecycle:** reused unchanged; storefront booking, branch scoping and leave all go through the same calendar lock and scheduling policy.
- CWF was not modified.

## M04 reuse record (2026-11-29, implementation-author note)
- **Partner eligibility:** CWF server/services/partner/jobEligibility.js decides eligibility from approved/suspended/revoked certification codes, zone match and pause flags; server/routes/partner/applications.js handles partner applications. FindFix adopted the same idea (certification and territory gates, suspension blocks) but in its own scheduling engine and network tables, with manual verification only, expiry, no admin override and no copied code or data.
- **Contracts/SLA, marketplace quotations, claims, reviews, consent:** CWF has no equivalent modules in server/ (grep negative apart from AI-office text and LINE-specific flows); FindFix extended its own warranty, scheduling, finance and notification modules.
- **Reused unchanged:** booking, availability, scheduling (one calendar), dispatch and job lifecycle through createBooking/availabilityFor; documents and the M02 profit definition for contract statements and profitability.
- CWF was not modified.

M05 (2026-11-29): CWF remains a read-only reference. The migration tooling (server/migration.js) uses only the documented CWF shape from this assessment (Thai job statuses, service codes, technician_username, prepaid out of scope) with SYNTHETIC fixtures; no CWF code, database or production data was read or modified. The mapping is marked unverified until the Founder/CWF owner confirms real export columns. Booking duration, availability, scheduling, dispatch and job lifecycle are preserved: imported jobs become read-only history and never enter the calendar.
