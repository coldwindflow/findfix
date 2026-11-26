# FF-004 reference regression manifest

The original FF-002 runner output at CWF ab78cae recorded 45 files, 652 passes and zero failures or skips. Recovered from the FindFix Claude Code project session 90f0db81-893d-4545-848b-0f453baa436a, tool-result record 447. Counts below are historical CWF cases. The last column describes FindFix evidence or the remaining difference. FindFix suite results are in TEST_EVIDENCE.md.

| CWF test file | CWF passes | FindFix behavior or scope |
|---|---:|---|
| adminAddJobThaiUiAndSlotPicker.test.js | 17 | Shared booking form and dispatcher calendar. Browser suite exercises customer slot selection and owner calendar. |
| adminBookingIdempotency.test.js | 1 | Actor and tenant scoped idempotency, conflict and concurrent replay in workflow.test.js. |
| adminPrepaidBookingOnBehalf.test.js | 9 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| adminServicePackageBooking.test.js | 4 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| adminStorePromotionBookingUi.test.js | 3 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| bookingTicket.test.js | 5 | Authenticated job detail and status. Public ticket/code rendering is absent. |
| catalogBookingModePurchaseMigration.test.js | 6 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| catalogBookingPolicy.test.js | 5 | Persisted tenant booking controls and versioned catalog. Store purchase modes are outside local booking. |
| customerAppOrderTracking.test.js | 4 | Authenticated jobs, state transitions and completion evidence in browser-test.js. |
| customerAppPageAvailability.test.js | 49 | Role-based booking and persisted mode switches. CWF CMS page flags have no equivalent. |
| customerAppRecovery.test.js | 112 | Draft restoration, fresh availability after reload and lost-response replay in browser-test.js. Full recovery case comparison remains open. |
| customerAppThreeStepBooking.test.js | 19 | Three-step workflow in browser-test.js. |
| customerBookingAdminNotifications.test.js | 17 | Atomic audit/outbox. External messaging delivery is outside local scope. |
| customerBookingAvailabilityCharacterization.test.js | 9 | Skills, visibility, windows, collision math, daily overrides and anonymous slot rows in availability.test.js and scheduling.test.js. |
| customerBookingKillSwitch.test.js | 19 | Both customer modes checked on availability and create. Real persisted switch tests. |
| customerBookingMutationCharacterization.test.js | 28 | Stale slot, idempotency, quote versions, rollback and mixed-source races in workflow.test.js. |
| customerBookingPendingApproval.test.js | 7 | Explicit approval for alternates, scope changes and completion. Scheduled auto-assignment tested separately. |
| customerBookingProductionCopy.test.js | 16 | Thai local booking screens covered by browser journey. CWF production copy is not a FindFix output. |
| customerBookingRecovery.test.js | 7 | Replay after committed response loss and persistence after reload in browser-test.js. |
| customerBookingTicketUi.test.js | 7 | Authenticated job detail on mobile. Public shareable ticket is absent. |
| customerMultiServiceCalendar.test.js | 16 | Multiple items require one eligible technician and accumulated minutes, units and price. |
| customerSameDayTiming.test.js | 8 | Tenant local time, grid, past rejection and buffer tests in scheduling/availability/workflow. Window fit corrected in M01-R1: strict fit is the default (last 120-min start 16:00 in a 09:00–18:00 window); finishing after hours only under an explicit tenant overtime policy (scheduling-policy tests). |
| customerScheduledCapacityFairness.test.js | 7 | Projected load, ranking and capacity tests in scheduling.test.js and workflow.test.js. |
| customerScheduledLocationPin.test.js | 10 | Customer-supplied coordinate pair stored on the scoped site. UI and assigned-job detail round trip exercised. Device geolocation is disabled locally. |
| customerScheduledRuntimeCapability.test.js | 3 | Authenticated role and booking controls. CWF client capability surface differs. |
| customerServicePackageBooking.test.js | 18 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| customerSlotBoundary.test.js | 15 | Strict skills and visibility, no fallback, customer identity spoof rejection and stale-slot tests. |
| customerTrackingFullReadUi.test.js | 56 | Authenticated customer detail and assigned field workflow tested. CWF public/GPS projection remains unmatched. |
| customerTrackingPrivacy.test.js | 31 | Session, membership, customer and assigned-technician boundaries tested. Public code/token endpoint is absent. |
| customerUrgentDirectAutoOffer.test.js | 9 | One atomic offer set, accept/cancel race, partial declines and expiry in workflow.test.js. |
| customerUrgentPreferredTimeGps.test.js | 11 | Preferred time, alternatives, synthetic site coordinates and server-derived zone exercised. Tenant-configured geographic regions determine routing. |
| exactBookingPricing.test.js | 3 | Integer satang catalog quote, stale quote rejection and stored snapshot. CWF AC packages use different pricing inputs. |
| jobLocationRoundtrip.test.js | 26 | Composite tenant/site relation, persistent coordinates, assigned job detail and address-only fallback. No external map provider in local execution. |
| jobLocationRoute.integration.test.js | 19 | Tenant/site ownership, location detail, scoped staff overrides and trusted coordinates tested. External map navigation unavailable locally. |
| prepaidBookingBridge.test.js | 4 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| prepaidLifecycleDatabase.test.js | 9 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| servicePackageBookingV3.test.js | 3 | Prepaid, store promotion, purchase or package-specific workflow outside M01. Generic service lines use tenant catalog values. |
| technicianCalendarWriteAndProfile.integration.test.js | 7 | Capacity, safe edits, strict published days and daily urgent permission tested. |
| technicianJobProjectionCompatibility.test.js | 2 | Assigned technician job detail and field evidence. Pre-assignment offer reads only projected service names and quantities. |
| trackingGpsRecovery.test.js | 24 | Authenticated job reload and check-in with explicit customer arrival acknowledgment tested. CWF short-code links and device GPS capture/retry are different surfaces. |
| urgentCompositePreflight.test.js | 3 | All-line skills, readiness, eligible group, trusted site zone, day, capacity and intervals exercised. Per-day additional windows merge when adjacent, preserve breaks and respect confirmed allocations. |
| urgentFinalizer.integration.test.js | 3 | Tenant-scoped worker expiry, audit, idempotent fallback in workflow.test.js. |
| urgentProductionHotfix.test.js | 4 | Persisted switches, retries, rebroadcast and fallback exercised by workflow and availability suites. |
| urgentPublicAdapter.test.js | 10 | Authenticated customer booking interface, offer expiry and customer decision. Anonymous CWF adapter is not exposed. |
| urgentZoneCandidateParity.test.js | 7 | Trusted tenant zone, secondary zone, published date and urgent-day checks in availability.test.js. Persisted synthetic coordinates resolve against tenant-defined envelopes in explicit priority order. Staff override and zone disable tested. CWF-specific district seeds and map parsing are not global FindFix defaults. |

## M01-R1 correction: algorithm correctness vs tenant business policy

| Concern | Classification | FindFix evidence |
|---|---|---|
| Strict window fit (service ends inside the working window) | CWF algorithm, preserved as the default | `test/scheduling-policy.test.js`, `test/integration/scheduling-policy.test.js` (16:00 last start, 16:30 → 409, exact 18:00 completion) |
| Collision kernel, buffer, merged busy blocks | CWF algorithm, preserved | `buildStartIntervalsByCollision` on absolute epoch minutes in `core.prepare()`; cross-midnight and cross-tenant collision tests |
| Duration stepping, daily caps, ranking | CWF algorithm, preserved | `test/scheduling.test.js` and the existing integration suites |
| 09:00–18:00 hours, 30-minute buffer, Asia/Bangkok, no overtime | CWF tenant settings, not platform rules | Tenant-owned policy: weekday/date rules, overnight windows, 24h, breaks, branch/team/technician/service layers, overtime finish/start/emergency/max/approval/fee, IANA timezone |
| Finishing after hours | Tenant overtime policy, off by default | `ot.finish` + overtime windows + maximum; overtime tests in the unit and integration suites |
