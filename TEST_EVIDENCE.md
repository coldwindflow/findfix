# Evidence
Record task, commit, environment, command, result, evidence and reviewer.
Founder accepted FF-001/FF-002 within the recorded scope in the 2026-11-26 handoff instruction; their historical commands/results below are retained, not rerun.



## M01-R1 remediation (2026-11-27) | implementer: Claude Code | independent reviewer: Codex (pending)
Environment: Node 22.23.5; project PostgreSQL 18.3 cluster on 55432. Tests use disposable `findfix_test_*` databases with synthetic data and the restricted runtime role. Final run on ea21c06 (the app on 3210 was started afterwards).
| Command | Result |
|---|---|
| `node --test test/*.test.js` | PASS 15/15 (incl. the heavy-route concurrency gate) |
| `node --env-file=.env scripts/test-integration.js` | PASS 47/47 incl. subtests. Includes recovery.test.js (key rotation grace/expiry/unknown key/mismatch/privilege; verified backup + tampered-expectation failure), membership.test.js (deactivation block/offer release/history/race), quote-into-OT and the per-actor availability throttle. Mid-run, workflow.test.js failed 1 subtest because of the intentional early QUOTE_OUTSIDE_SCHEDULE; the test was restructured to keep acceptance-time atomicity (ea21c06), then the suite passed |
| `scripts/browser-test.js` (FF_EVIDENCE_DIR/FF_FAILURE_DIR set) | PASS both journeys; tracked screenshots untouched |
| `scripts/browser-scheduling-test.js` | PASS: hours/OT/fee/overnight/validation, team scheduling, OT approval in the UI, technician scope note, customer fee-change recovery without booking, CRM mobile without overflow, desktop + mobile, non-manager 403 |
| FF-REVIEW-001 `review-probe.js` | 53/53 PASS |
| `window-fit-probe.js` | Last start 16:00; 17:30 → 409 |
| `perf-probe.js` (120 min) | Single call 52/49/88 ms (1/5/20 technicians). The 10-parallel bursts now include immediate 429 SCHEDULER_BUSY above the 6-slot gate (by design) |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Local DB (phase 9) | Identity verified: FindFix-only cluster `.local/postgres`, findfix_local, all 28 users @example.test, customer data synthetic. `scripts/backup.js` produced a verified backup (25 tables identical, 0 key rows, no unsafe definer owners) in git-ignored `.local/backups`. Migrations 017–019 and grants applied; 14 jobs intact; app health 200, unauthenticated session 401 |
Remote CI NOT RUN. Independent review NOT RUN. G0/G1 unchanged.

## M01-R1 Phase A — tenant-owned scheduling (2026-11-27) | implementer: Claude Code | independent reviewer: Codex (pending)
Environment: Node 22.23.5 workspace runtime, project PostgreSQL 18.3 loopback cluster 55432; every run uses a fresh `findfix_test_<random>` database (dropped afterwards) and the restricted `findfix_app` role; synthetic data only.
| Command | Result |
|---|---|
| `node --test test/*.test.js` | PASS 14/14, incl. `scheduling-policy.test.js` 9/9: named mandate cases and a 20,000-case equivalence test of the interval engine against the per-minute evaluator from 5dac0fb (Bangkok, New York, London, Lord Howe 30-min DST, Kathmandu; DST transition dates) |
| `node --env-file=.env scripts/test-integration.js` | PASS 36/36 incl. subtests. New `scheduling-policy.test.js` covers strict fit/exact boundary, validation/authorization/foreign references, overnight + cross-midnight collision, 24h, breaks, branch/team/technician/service layers, holiday, leave, OT disabled/finish/start/emergency + fee integrity, approval roles, existing-booking protection + audit/outbox, save-vs-booking and save-vs-save races, cross-tenant shared technician across midnight, DST timezone, isolation, persistence after restart and auth throttling |
| `node --env-file=.env scripts/browser-scheduling-test.js` | PASS (Chromium): owner sets hours + OT + baht fee, copies days, preview → save, technician overnight shift, validation error state; DB and customer availability verified; reload; desktop 1440 and mobile 390 without overflow; non-manager 403; no console errors |
| `node --env-file=.env scripts/browser-test.js` (run from an evidence folder so tracked screenshots are untouched) | PASS both existing journeys (regression) |
| FF-REVIEW-001 probe `review-probe.js` on the new code | 53/53 PASS (tenant isolation, role matrix, CSRF, races, idempotency, restart) |
| FF-REVIEW-001 `window-fit-probe.js` | P1-1 fixed: 09:00–18:00 window and 120 min → last offered start 16:00; 17:30 → 409 CUSTOMER_SLOT_STALE |
| Migration 017 compatibility (disposable restore of findfix_local, 016 → 017) | Tenants/jobs/allocations unchanged (MD5 identical), after_hours_satang 0, RLS forced on both new tables, all 6 future active jobs still fit the default schedule |
| Availability benchmark, 120-min service, `perf-probe.js` | 82676da: 291/925/2311 ms single and 1854/1812/5154 ms for 10 parallel (1/5/20 technicians). Codex WIP 5dac0fb: 305/493/1594 ms and 1508/2251/9146 ms. After e8647f3: 24/35/68 ms and 335/201/443 ms |
Changed tests: Codex's WIP updated the availability.test.js late-finish assertion to strict fit (intended P1 fix). No assertion was weakened. Throttling is reset only inside the new test file's disposable fixtures and is now asserted explicitly.
Evidence files: `C:\Projects\FindFix-Review-Evidence\r1\` (logs, JSON results, screenshots). Remote CI NOT RUN. Independent review NOT RUN.

## M01 / FF-003–006 local checkpoint — 2026-11-26 | independent reviewer: pending
Environment: Node 22.23.5 (workspace-local runtime), PostgreSQL 18.3 isolated loopback cluster 55432, synthetic fixtures; application uses non-superuser/non-bypassrls `findfix_app`. Local `.env` and cluster excluded from Git. No CWF writes or external integrations.
- `node --env-file=.env scripts/migrate.js` + `scripts/grant-app.js`: PASS, migrations 001–003; explicit migration checksums and least-privilege runtime grants.
- `node --test test/*.test.js`: PASS 5/5 (config; CWF-derived duration/interval/cap/ranking behaviors).
- `node --env-file=.env --test --test-concurrency=1 test/integration/*.test.js`: PASS 7/7 including subtests. Actual PostgreSQL/API: sessions, CSRF/origin, role spoofing, membership revocation, session expiry, tenant/customer boundaries, RLS denial, immutable audit; rollback; concurrent idempotency; OWN/MARKETPLACE/REFERRAL collision and exclusion constraint; capacity/locked days; snapshots; assigned-tech lifecycle/photo evidence; explicit customer quote/completion approval; urgent duplicate/accept/cancel races, partial/all decline, expiry/fallback; tenant export.
- Initial workflow run: FAIL because exclusion-constraint test inserted an existing allocation primary key (23505 before 23P01). Corrected test to move the existing allocation into an occupied interval; same exclusion assertion now PASS. No production behavior or assertion weakened.
- Local DB bootstrap initially waited for the Windows process tree instead of launcher; fixed to wait on launcher only. Stopped only the new FindFix cluster and preserved initial empty cluster in ignored `.local/postgres-initial`; successful cluster recreated. No existing database touched.
- `npm install` dependency audit: 0 reported vulnerabilities at install. Browser, restore and independent review still pending. This is a ported behavior subset, NOT a claim that all 45 CWF files/652 cases have been ported or that full CWF parity is achieved.

## M01 implementation/verification checkpoint — 2026-11-26 | independent review NOT RUN

Commands below used `.local/runtime/node_modules/node/bin/node.exe` (Node 22.23.5), PostgreSQL 18.3, synthetic fixtures, loopback only. Integration/browser runners provision a fresh `findfix_test_<random>` database, use the restricted application role for HTTP requests and remove only that test database. Actual SQL, transactions, RLS, locks and exclusion constraints are exercised. No CWF suite rerun or source modification.

| Command | Actual result |
|---|---|
| `node --test test/*.test.js` | PASS 5/5; config, CWF-derived duration/multi-line/override, intervals/buffers, same-day grid, caps/safe edits and ranking |
| `node --env-file=.env scripts/test-integration.js` | PASS 13/13 including subtests; latest run after expected_version enforcement and canonical booking lock order |
| `node --env-file=.env scripts/browser-test.js` | PASS: three independent browser sessions, tenant/service/branch/invitation/technician setup, customer profile/site, three-step booking, scheduled-date travel, customer arrival/scope acknowledgement, assigned-tech checkin/photo/checklist/completion, explicit customer approval, reload persistence and lost-HTTP-response replay without duplicate booking |
| `npm audit --omit=dev` | PASS: 0 reported vulnerabilities |
| `git diff --check` | PASS at checkpoint |
| `.github/workflows/local-milestone.yml` | Authored; remote execution NOT RUN (no remote/push/deploy) |

Security evidence now includes signed tenant/actor/session/transaction/expiry validation; forged GUC/signature denial; cross-transaction replay denial; private signing-key/table/role/DDL/TRUNCATE denial; raw DB credentials cannot mint sessions or memberships; audit actor forgery denial; worker contexts cannot read CRM/catalog; revoked/expired sessions; CSRF/origin/role spoofing; cross-tenant/customer/job/photo/export boundaries; entitlement read-only and restoration. Shared authenticated person across two synthetic tenants cannot double-book; losing tenant sees only unavailable time, not competitor job data. Security-definer helper search paths explicitly put pg_temp last; temp membership shadowing is tested.

Concurrency/failure evidence includes idempotent duplicates, mixed-source and cross-tenant person races, urgent accept/cancel races, partial/all declines, persisted kill switches, worker expiry idempotence, quote extension collision rollback, audit-failure rollback for create and cancel, stale/missing expected_version rejection, and reschedule proposals that retain old capacity until atomic customer acceptance. Catalog changes reject stale customer quote fingerprints; existing jobs keep price snapshots and travel buffers.

Migration/restore evidence: migrations 001–011 fresh apply and repeat no-op; deliberately failing test-only migration rolls back its table/record; changed checksum rejected; actual pg_dump/pg_restore into a second fresh database preserves service totals, migration records, runtime grants and tenant isolation. The successful test-only migration is confined to the disposable test database. Backup artifacts are ignored under `.local/backups` and are not published.

Browser evidence: `docs/evidence/m01/dashboard-desktop.png`, `calendar-desktop.png`, `calendar-mobile.png`, `customer-booking-mobile.png`, `technician-evidence-mobile.png`, `customer-completion-mobile.png`. 1440px desktop and 390px mobile tested; no horizontal overflow or uncaught JavaScript errors. Original logo preserved. Shared controls use visible labels, focus states and keyboard navigation. Test-only domain clock advances the scheduled visit date while authentication/DB clocks stay real; app production entry point has no time override. No browser/API mocks; only the response-loss test deliberately drops a response after the real request commits.

Fix history: identity-table RLS initially hid rows under SELECT FOR SHARE because PostgreSQL also applies UPDATE policies. A targeted diagnostic proved visible=1/lockable=0; narrow signed identity/invitation lock helpers fixed this without granting runtime broad identity updates. Browser failures exposed dropdown accessible-name ambiguity and timing/hidden-layout locator issues; labels and observable-state waits were corrected, not assertions removed. Visual QA removed a literal null node, improved mobile job cards, and corrected offscreen skip-link capture.

Limits: independent security/tenant/calendar/migration review NOT RUN; G0/G1 business validation UNVERIFIED; full 45-file/652-case CWF parity NOT CLAIMED. The accepted assessment gives the total but not the complete file manifest. Remaining reconciliation includes CWF urgent zone/employment-group/time proposals, monthly-calendar semantics and broader recovery/privacy/UI contracts. These are open scope/coverage items, not waived tests. No production or external-pilot approval.
FF-001 | cwf-services-system main @ ab78cae | static read-only discovery | tests NOT RUN (no installs permitted) | docs/CWF_REUSE_ASSESSMENT.md | reviewer: pending

## FF-002 — CWF baseline (2026-11-26) | reviewer: pending
Env: isolated copy `C:\Projects\cwf-baseline-run` (local clone of the reference; no remote; LF checkout; tree identical to the commit). Node v25.9.0 (CI uses 22). Throwaway PostgreSQL 18.3 cluster on 127.0.0.1:5433, fsync off, synthetic data only; removed after the run. LINE/VAPID/Omise/Cloudinary/AI envs blank. `npm ci --no-audit --no-fund --ignore-scripts`: 141 packages; the lockfile has no install scripts and every package resolves from registry.npmjs.org.
| Commit | Command | Result |
|---|---|---|
| ab78cae (CRLF checkout) | `PG*=127.0.0.1:5433/cwf_test node --test --test-reporter=tap test/*.test.js` | 1827 tests: 1805 PASS / 18 FAIL / 4 SKIP. Root cause: `core.autocrlf=true` (checksum and source-regex tests). Environment artifact, not a CWF defect. |
| ab78cae (LF) | same | **1827: 1823 PASS / 0 FAIL / 4 SKIP** (64 s) |
| ab78cae (LF) | `CWF_ISSUE267_TEST_DATABASE_URL=… CWF_ISSUE267_TEST_BOOTSTRAP=1 node --test test/storeServicePackageBundlesPostgres.test.js`; same for ISSUE310 `servicePackageMinimumQuantityPostgres` | 1/1 + 3/3 PASS (these are the 4 SKIPs above) |
| ab78cae (LF) | booking/availability/scheduling/dispatch/job-workflow subset, one file at a time (45 files) | **652 PASS / 0 FAIL / 0 SKIP** |
| ab78cae | `E2E_API_ONLY=1 E2E_PG_PORT=5433 node test/e2e/run-booking-e2e.js` (run ×2) | **13/13 PASS** both runs (API1–API6 urgent dispatch/offer/cancel/race) |
| ab78cae | browser E2E (Playwright scheduled-booking scenarios) | NOT RUN: Playwright is not a CWF dependency |
| 5bc96d9 (unmerged) | full suite, LF | 1836: 1832 PASS / 0 FAIL / 4 SKIP |
| ab78cae | local auth probe (synthetic job, anonymous requests; script kept in session scratchpad `ff002-probe/`) | CONFIRMED: assign 200, status 200, dispatch_v2 200, admin-delete got past the guard (rolled back: 42P01). Controls 401. |
CWF reference `C:\Projects\cwf-reference-readonly`: HEAD ab78cae, `git status` clean, push URL `DISABLED_READ_ONLY`. Only remote-tracking refs were fetched (no source change).

## FF-004?008 local acceptance candidate after 95f7b29

On 2026-11-26 the original runner output identified every file in the accepted 45-file/652-case CWF baseline. See docs/FF004_REGRESSION_MAP.md for per-file counts and coverage. Earlier notes about the missing manifest describe previous checkpoints.

| Command (workspace Node 22) | Result |
|---|---|
| node --test test/*.test.js | PASS 5/5 |
| node --env-file=.env scripts/test-integration.js | PASS 20/20 including subtests, fresh PG18, real HTTP, isolation, migration failure/restore, concurrency and field lifecycle |
| node --env-file=.env scripts/browser-test.js | PASS three browser sessions. Scheduled visit through customer completion. Draft date after reload, lost-response replay once. Urgent visit through technician alternative, admin selection and customer confirmation at the persisted time. |
| node --env-file=.env scripts/migrate.js and scripts/grant-app.js | Applied 012?014 and restricted grants to FindFix local database |
| git diff --check | PASS |
| Independent review / remote CI | NOT RUN |

Availability integration now covers strict all-line skills, revoked and invisible members, manual duration, late scheduled finish, mode switches, closed days, full urgent window, employment group preserved on rebroadcast, trusted site zones and strict published-day controls. Two eligible technicians can propose different times. An admin selection supersedes the other choice. Customer cannot approve before selection, and a subsequent day closure prevents allocation. The final customer acceptance creates exactly one allocation for the selected technician. Runtime DB grants are transactional and request settings are reloaded under the membership/session/tenant locks. Unassigned offers omit asset identifiers and prices.

Browser failure investigations found a confirmation toast cleared during same-page refresh and a customer detail dialog that could only be refreshed by reopening it. Fixed both. The browser journey verifies the advertised controls. Failure captures stay in ignored .local/browser-failures. Six synthetic screenshots are in docs/evidence/m01.

## Local delivery for Claude Code review, 2026-11-27

| Verification | Observed result |
|---|---|
| Node 22 unit tests, node --test test/*.test.js | PASS 5/5 |
| node --env-file=.env scripts/test-integration.js | PASS 22/22 including subtests, no skips, real PostgreSQL and HTTP |
| node --env-file=.env scripts/browser-test.js | PASS scheduled booking through approval, recovery and urgent alternate-time confirmation in Chromium. Owner created a geographic region and edited an existing technician's eligibility. Customer booked using synthetic site coordinates. |
| scripts/migrate.js and scripts/grant-app.js | PASS on findfix_local through 016. Fresh migration, checksum failure, transactional rollback and separate database restore exercised in integration suite. |
| npm audit --omit=dev | 0 reported production dependency vulnerabilities |
| GET /api/health | HTTP 200, status ok on loopback 3210 |
| Independent review by Claude Code / remote CI | NOT RUN |

Additional coverage includes multi-window days, preservation of breaks and committed appointments, atomic skill replacement and stale edits, overlapping geographic regions, role boundaries, tenant isolation, and the assigned-only site location projection. Published-day filtering is opt-in. Region overlap precedence is an explicit unique priority set by a tenant administrator. Local GPS fixtures are synthetic coordinate pairs. Device geolocation, public tracking links and all historical CWF UI cases remain outside these executed assertions. For per-file coverage see docs/FF004_REGRESSION_MAP.md.


## M02 business operations (2026-11-28) | implementer: Claude Code | independent reviewer: PENDING
Environment: Node 22.23.5; project PostgreSQL 18.3 cluster; clean CI worktree on port 3221; disposable synthetic databases; no external service contacted. Final run at commit 62500a1.
| Command | Result |
|---|---|
| `node --test test/*.test.js` | PASS 19/19 (adds VAT-extraction and taxpayer-id fixtures, map-link parsing incl. SSRF refusals) |
| `node --env-file=.env scripts/test-integration.js` | PASS 105/105 (job-source, notifications, tracking, map links, finance, costs, warranty, retention, rollback 026-020 and re-apply, pre-migration backup restore) |
| `scripts/browser-test.js` (M01 journeys) | PASS |
| `scripts/browser-scheduling-test.js` | PASS |
| `scripts/browser-m02-test.js` | PASS: setup, booking, notification, public tracking, execution, completion, invoice, partial/full manual payments (over-collection refused), receipts, PDF (%PDF header, >4 KB), expense, profit, warranty request, service reminder, repeat booking; desktop and mobile, no overflow, no console errors |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Dev database findfix_m02 | verified backup (restore, table hashes, no key rows, no unsafe definer owners), migrated to 026, grants applied |
Financial correctness: expected values were worked by hand before the assertions (VAT 123,400 incl. 7% = 8,073; net 115,327; margin 5,665 bp; discount, partial-payment, refund and receivable balances; period summary). Two hand calculations were wrong and corrected from a re-checked division; no production code was changed to satisfy a test.
Intermediate CI heads: b943ca9 unit 19 / integration 72, 6ce982e 80, 94c4eaf 87, a7593ff 103.
NOT RUN: remote CI, T13-T35 as formal gates (M02 tests are supporting evidence only), real-device mobile, any external channel delivery, notification settings/template screens in the browser journey. Independent review NOT RUN.

## M03 commercial SaaS & business management (2026-11-28) | implementer: Claude Code | independent reviewer: PENDING
Environment: Node 22.23.5; project PostgreSQL 18.3 cluster; clean CI worktree on port 3221; disposable synthetic databases; no external service contacted. Final verification ran on a clean checkout of f48e4c7 (code identical to the later docs-only evidence commit).
| Command | Result |
|---|---|
| node --test test/*.test.js | PASS 21/21 (adds VAT-exclusive fixtures and the frontend syntax guard) |
| node --env-file=.env scripts/test-integration.js | PASS 162/162 (M01 + M02 regressions, finance-m03, notification contract, subscription/platform, storefront, branches, inventory, analytics, rollback 031-020 and re-apply, pre-migration backup restore) |
| scripts/browser-test.js (M01 journeys) | PASS |
| scripts/browser-scheduling-test.js | PASS |
| scripts/browser-m02-test.js | PASS |
| scripts/browser-m03-test.js | PASS: platform console plan creation, tenant registration (UI), platform starts subscription, tenant plan page, branding + logo upload + invalid upload refused, storefront settings, public storefront desktop/mobile (no CWF text, JSON-LD, logo), customer sign-up from storefront, booking (UI), OWN with zero commission, dispatch to a branch technician, execution, acceptance, invoice, branded PDF, warranty and reminder planned, inventory add/receive/issue in UI with hand-computed stock and profit (10 units for 50 baht, 3 issued = 1,500 satang, profit 118,500), analytics UI, technician leave + owner approval, notification channel sandbox + template edit/validation/reset, repeat booking (OWN), platform suspend (tenant writes 402, reads and export allowed) and resume, platform audit, mobile overflow checks, no console errors |
| npm audit --omit=dev | 0 vulnerabilities |
| Dev database findfix_m03 | migrated to 031; verified backup (restore, 74 tables hash-matched, no signing keys in dump, no unsafe definer owners, runtime role cannot read key) |
Financial and inventory correctness: expected values worked by hand before assertions (VAT-exclusive add-on rounding, credit-note and payment bounds, weighted-average fixtures 400/625/875 and 33/34/33, return shares 334+333=667, purchase total 7,997, analytics revenue 290,000 / expenses 22,200 / profit 267,800 / margin 9,234 bp / cash 160,000 / receivables 130,000). Concurrency: 10 parallel issues of 5 units (exactly 5 succeed), 5 identical idempotent retries (one movement), opposite-direction transfers conserve quantity and value without deadlock.
Entitlement bypass: path-case, trailing-slash and method variants, BLOCKED mode, usage limits, and every inventory/analytics route tested on the backend.
Defects found by M03 verification and fixed (see TASKS.md): app-shell syntax error, slug pattern, sidebar overflow, export reachability in BLOCKED mode, CSP style, test isolation, transfer deadlock.
Browser evidence: docs/evidence/m03/*.png and invoice-branded.pdf.
NOT RUN: remote CI, real-device mobile, any external channel delivery, load/performance testing, penetration testing, independent review (REQUIRED for migrations 027-031 and the areas listed in TASKS.md), T13-T35 as formal gates.

## M04 advanced operations and service network (2026-11-29) | implementer: Claude Code | independent reviewer: PENDING
Environment: Node 22.23.5; project PostgreSQL 18.3 cluster; disposable synthetic databases (network switched on only inside those test databases); no external service contacted. Final verification ran on code HEAD 5cb246e (the docs commit after it changes no code).
| Command | Result |
|---|---|
| node --test test/*.test.js | PASS 21/21 (includes the frontend syntax guard over every public module, including the new portal and views) |
| node --env-file=.env scripts/test-integration.js | PASS 234/234: M01-M03 regressions plus hardening-m04 (forged flags), activation-m04 (plan selection vs activation, direct DB attempts), storefront-availability, agreements, workforce, network (onboarding, marketplace, internal assignment, managed, exchange, independent calendar, relationships, isolation), claims, cdp, channels-calendar (four channels, one calendar), rollback 042-020 and re-apply |
| browser: M01, scheduling, M02, M03 | PASS (regression) |
| browser-m04-test.js | PASS: corporate contract and SLA, skills and manual certification, provider onboarding with platform approval and synthetic verification, consumer request -> quotation -> award -> scheduling on the shop calendar -> completion -> claim -> platform resolution, privacy consent/withdrawal/export, mobile overflow checks on tenant, portal and platform pages, no console errors |
| npm audit --omit=dev | 0 vulnerabilities |
| scripts/backup.js on findfix_m04 | verified (no signing key in the dump, runtime role cannot read the key) |
Security evidence: runtime role cannot forge app.stock_fn / app.schedule_event or a signed event (bad signature) and cannot read the signing key; a tenant owner cannot change plan, status or period by API or direct SQL; paid, trial and grant activations need a verified basis; network tables are writable only under a signed event; a provider cannot approve or verify itself; customer contact is never in a cross-party projection and every disclosure is logged; tenants never read other tenants' requests, quotations, claims, links or attribution; platform projection and network activation cannot be switched on through any API; concurrent awards, four-channel bookings, award-vs-OWN bookings and independent-vs-shop bookings each have exactly one winner.
Financial integrity: contract price 400 baht (not list 500) flows to the invoice; statement outstanding 25,000 satang after a 15,000 payment; contract profit 35,000 satang on 40,000 revenue and 5,000 material (margin 8,750 bp); claim recommendations create no payment or compensation record.
Defects found by M04 verification and fixed: RLS returning-row visibility for INSERT ... RETURNING (profile, engagement); NULL platform_role() defeating a guard; trigger functions reading protected tables as invoker; FOR UPDATE needing the same event as the update; nested signed events restoring the wrong state; definer updates for rows a party cannot read; attribution foreign key blocking job removal; pattern attributes invalid under the Chrome v flag; tests asserting global counts in a shared database.
NOT RUN: remote CI, real-device mobile, any external channel delivery, real identity verification, load/performance testing, penetration testing, independent review (REQUIRED for migrations 032-042 and the areas in TASKS.md), T13-T35 as formal gates (not accepted).

DOC-003 (2026-11-29): documentation-only reconciliation; no tests were executed or changed by it and no historical evidence was altered. T36-T41 and N0-N2 are NOT RUN. M05 evidence is recorded by the M05 tasks, not by this entry.

## M05 final verification (2026-11-29) | final code HEAD 8070031 (later commits: test isolation fixes and documentation only)
Environment: Windows 11, Intel i5-10310U (8 logical CPUs), 17 GB RAM, Node 22.23.5, PostgreSQL 18.3 on 127.0.0.1:55432, synthetic data only, disposable findfix_test_* databases.
- Unit (npm test): 24/24 PASS (includes log redaction and worker-health tests).
- Integration (scripts/test-integration.js, all 40 files, serial, one shared database): 288/288 PASS after test-isolation fixes. The first full run on 8070031 had 12 failures, all test-side: new tests and notifications.test.js made global (cross-tenant) assertions on a shared database; fixed by tenant-scoping, no application code change. Targeted files pass in isolation as well.
- Browser (real Chromium, desktop and mobile): browser E2E PASS, scheduling PASS, M02 PASS, M03 PASS, M04 PASS, M05 PASS with 34 structural accessibility audits and 0 issues (names, labels, landmarks, heading order, table scope, dialog focus). Screenshots and docs/evidence/m05/m05-accessibility.json in docs/evidence/m05. Colour contrast, screen-reader behaviour and real-device testing NOT RUN.
- Load/concurrency (scripts/load-test.js, single machine, app+DB+client share CPU; NOT a capacity claim; raw results docs/evidence/m05/load-test.json): public availability 120 req @10 -> 5x200, 115x429 (rate limit works); same-slot booking 20 @20 -> exactly 1 success; spread bookings 48 @16 -> 8x201, no technician overlap; payments 40 x 5,000 on a 50,000 invoice -> 10 accepted, never over-collected; same idempotency key x20 -> one payment; inventory 40 x5 from 100 -> 20 accepted, stock 0, ledger = balance; 8 concurrent worker sweeps -> one alert; public tracking 60 @10 -> 60x200. 12/12 invariants PASS. p95 latencies 35-1043 ms depending on scenario. NOT RUN as load: urgent dispatch offers, marketplace awards, job exchange, multi-process topology, soak.
- Preflight: all checks PASS. Backup/restore: verified (161 tables, fingerprints match, no signing key in dump, runtime role cannot read the key); docs/evidence/m05/backup-restore.json. Migration rollback (047-020 and re-apply): PASS. npm audit --omit=dev: 0 vulnerabilities.
- Remote CI: configured in .github/workflows/local-milestone.yml, NOT RUN.
Fifteen synthetic workflows -> executed evidence: 1 registration to authorized activation (subscription-platform, activation-m04, foundation); 2 setup to branded storefront (storefront, storefront-availability, M03 browser); 3 booking to dispatch (workflow, availability, scheduling, browser E2E); 4 completion to documents/payments/expenses/profit (finance, finance-m03, costs, load payments); 5 inventory to job profitability (inventory, load inventory); 6 warranty to claim and resolution (warranty, claims); 7 reminder to original-shop repeat booking (retention, notifications); 8 representative request to approval, booking, SLA (corporate-portal, agreements, M05 browser); 9 marketplace request to award (network, M04 browser); 10 managed service to assignment and replacement (network); 11 flash exchange to authorized transfer (network); 12 identity linking to withdrawal and suppression (cdp); 13 campaign eligibility to synthetic delivery and attribution (growth, integrations); 14 CWF-shaped import to operational use (migration-tooling: imported customers booked, rollback blocked by the booking); 15 backup restoration to resumed operation (restore-resume, migrations, recovery).
T13-T41 and N0-N2: NOT formally accepted (independent reviews pending; documentation and local tests are not acceptance).

## M06 final verification (2026-11-29) | final code HEAD e37df26 (later commits: evidence and documentation only)
Environment: Windows 11, Intel i5-10310U (8 logical CPUs), 17 GB RAM, Node 22.23.5, PostgreSQL 18.3 on 127.0.0.1:55432, synthetic data only, disposable findfix_test_* databases.
- Unit: 24/24 PASS. Integration (all files, serial, one shared database): 336/336 PASS (new: waitlist 11, monetization 13, founding 9, public-profiles 8, free-tools 7; rollback test now covers 051-020 and re-apply). npm audit --omit=dev: 0 vulnerabilities.
- Browser (real Chromium): E2E, scheduling, M02, M03, M04, M05 PASS; M06 PASS with 14 audits that include WCAG 2 text-colour contrast (computed from rendered styles; 4.5:1 normal, 3:1 large) and structural checks, 0 issues; mobile overflow checks on landing, platform, provider and technician pages. Screenshots and m06-accessibility.json in docs/evidence/m06 (landing closed/open/mobile, directory, platform waitlist/founding/moderation/policies, provider founding and profile, technician home on a 390 px viewport, tenant terms). Screen-reader behaviour and real-device testing NOT RUN.
- Load/concurrency (scripts/load-test.js): 12/12 invariants PASS (single machine, not a capacity claim). Preflight PASS. Verified backup/restore PASS. Migration rollback 051-020 PASS. Remote CI NOT RUN.
- Defects found by the browser and integration runs and fixed: see TASKS.md M06.
T36-T41 evidence map (local, synthetic; NOT formally accepted): T36 -> waitlist.test.js (consent, attribution, dedupe, abuse limits, export/deletion, no marketing without consent) + browser landing/manage flows. T37 -> public-profiles.test.js (ownership, public/private projection, unpublish, moderation, takedown, no cross-provider leakage, no synthetic verification shown as real) + browser directory. T38 -> free-tools.test.js (shared calendar, zero commission, independent provider without subscription, upgrade preserves history, concurrent quota). T39 -> monetization.test.js (server entitlement, concurrent quota, scoped admin, draft/effective-date/rollback, audit events, unknown-capability denial) + founding.test.js (capacity under concurrency). T40 -> monetization.test.js (consent, grandfathering, snapshots, downgrade/export, no retroactive or duplicate charge, billing disabled); the sandbox reconciliation part is NOT RUN because no billing or PSP sandbox path exists. T41 -> monetization.test.js (promotion cap under concurrency, once per tenant, reversal), founding.test.js (one application per provider), public-profiles.test.js (ratings only from real published reviews; no fabricated counts); referral credits between tenants and fair-exposure rules beyond newest-first ordering are NOT built. N0-N2 and G0-G3: NOT RUN / not accepted.

## M07 final verification (2026-11-29) | code HEAD dbdd21a (later commits: documentation and regenerated M07 evidence only) | implementer: Claude Code | independent reviewer: PENDING
Environment: Windows 11, Intel i5-10310U (8 logical CPUs), 17 GB RAM, Node 22.23.5, PostgreSQL 18.3 on 127.0.0.1:55432, synthetic data only, disposable findfix_test_* databases; application, database and load client share one machine.
- Unit: 28/28 PASS (includes the service-worker allowlist/cache tests). Integration (all files, serial, one shared database): 345/345 PASS on the final code. Earlier in this task one matrix run failed ONLY because two matrix runs were started at once and collided on port 3270 and left stale disposable databases; after the orphan processes were stopped and the databases dropped, a clean run exposed two shared-database test-isolation assumptions in the new fee-preview and waitlist assertions, which were fixed in the tests (no product code changed). npm audit --omit=dev: 0 vulnerabilities.
- Browser (real Chromium, headless): E2E, scheduling, M02, M03, M04, M05, M06 and M07 journeys PASS. M07: 5 audits (structural + WCAG 2 text contrast, 4.5:1 / 3:1) with 0 issues; keyboard-only landing flow (skip link, field order, honeypot unreachable, focus moves to the result), kill switch (owner flag off gives 403 and a disabled form, nothing stored), real PNG upload then moderation preview then approval then public directory image, dialogs return focus and Escape closes them, offline shows connection errors and no success toast, the cached shell opens offline, logout leaves zero caches, only static files are cached. Screenshots and m07-accessibility.json are in docs/evidence/m07. Technician app screenshots: docs/evidence/m06/m06-technician-home-mobile.png and docs/evidence/m05/m05-technician-mobile.png (390 px; the app was not changed by M07). Screen-reader testing and real-device testing: NOT RUN (instructions in docs/MOBILE_UAT.md).
- Load/concurrency: scripts/load-test.js 12/12 invariants PASS; scripts/load-test-m07.js 8/8 PASS (concurrent waitlist dedupe, concurrent founding approvals under capacity, concurrent usage metering with idempotency, public directory, 30 s mixed soak 5086 x 200, 2392 x 201, 2093 x 429, no 5xx; hardware, workload, latency and throughput in docs/evidence/m07/load-test-m07.json). NOT RUN: urgent dispatch offers, provider awards, job exchange load, multi-hour soak, multi-process topology. No production capacity or SLA is claimed.
- Operations: preflight PASS; verified backup/restore PASS (183 tables, verification ok); backup --copy-to byte-identical (NOT off-host unless the target is on other storage); rollback 052 down to 020 and re-apply PASS; worker recovery and restore-to-resumed-operation tests PASS (integration). Off-host/PITR recovery: configuration templates only, NOT verified by a recovery drill. Remote CI NOT RUN. Baseline V2: 11/11 SHA-256 hashes identical to the pre-V3.5 record.
- Defects confirmed and fixed in M07 (code): referral check constraint expression; legacy plan creation vs UNLIMITED; directory per-address throttle asserted as 200-or-429 (no 5xx).
Technician workflow vs CWF (mapping, NOT a parity claim): offers/accept/decline/expiry -> network.test.js + workflow.test.js; calendar/availability -> availability.test.js + scheduling-policy.test.js + browser scheduling; job details/travel/check-in/evidence/completion/history -> workflow.test.js + browser E2E + M06 technician home; four channels on one calendar -> channels-calendar.test.js; independent onboarding -> network.test.js + free-tools.test.js; public profile/storefront -> public-profiles.test.js + storefront*.test.js; navigation is a map link only (no GPS). CWF parity decisions remain pending (see DECISIONS.md).
T01-T41 evidence map (local and synthetic; formal acceptance NOT given for any): T01 security.test.js + foundation.test.js (+ per-module isolation subtests); T02 workflow.test.js + membership.test.js; T03/T13 channels-calendar.test.js + availability.test.js + browser scheduling; T04 finance.test.js + finance-m03.test.js; T05 idempotency subtests in finance/notifications/integrations + load tests; T06 subscription-platform.test.js; T07 tracking.test.js; T08 network.test.js + job-source.test.js; T09 recovery.test.js + restore-resume.test.js + rollback.test.js + migrations.test.js; T10 retention.test.js + cdp.test.js + waitlist.test.js; T11 finance-m03.test.js; T12 browser E2E (desktop and mobile; network failure and retry through the M07 offline test); T14 subscription-platform.test.js + security.test.js; T15 finance-m03 + network + free-tools; T16 network.test.js; T17 workflow + agreements; T18 activation-m04.test.js + network.test.js; T19-T24 network.test.js + membership.test.js + workforce.test.js + hardening-m04.test.js; T25-T29 network.test.js + claims.test.js + costs.test.js; T30-T34 cdp.test.js + notify-contract.test.js + notifications.test.js + growth.test.js + retention.test.js; T35 branches, workforce, ops and automation tests; T36-T41 as listed in the M06 block, now extended by release-hardening.test.js (explicit unlimited vs missing, referral credits with dedupe, self and cycle refusal, reversal and waitlist scope, fair-exposure ordering without payment, deterministic fee preview, effective dates, portfolio images including hostile files and moderation, retention purge, unauthorized activation attempts) and browser-m07. T40 sandbox reconciliation INCOMPLETE (no PSP sandbox path; none fabricated).
Distinctions (all gates): implementation complete locally = yes for M07 scope; local tests passed = yes (above); independently verified = NO (pending); formal gate accepted = NO; Founder authorized for activation = NO; production activated = NO.

## FINDFIX-SEC-001 local verification, 2026-11-30

Start `fa02f05`, final implementation `5e366e5`, final code/test checkpoint `bc0fd66`. Migration 053. Codex authored the remediation. Independent acceptance is pending.

| Evidence | Result |
|---|---|
| Node 22 unit suite | 29/29 PASS |
| Eligible PostgreSQL/API integration tests including subtests | 343/343 PASS at 5e366e5. Whole unfiltered suite NOT RUN. The two excluded files and the excluded network subtest are named in the report. |
| Chromium | 8/8 distinct journeys PASS, including two successful repetitions of the repaired M03 driver. Mobile screenshots include technician home, incoming offer, field evidence and completed history. |
| Original rotation probe and comparison driver | Rotation PASS. Historical driver 16/18 on schema 053. Its two checkpoint-specific expectations are retained. Adapted driver 18/18. |
| Local load and recovery | 20/20 load invariants. Three eight-command decisions each returned one 201 and seven 409. 180-second soak, 35,622 requests, p95 111.7 ms, zero 5xx/transport failures. Worker disconnect/restart and local restore passed. Schema-047 restore matched 161 tables. |
| Dependency and documents | Production dependency audit reported zero known vulnerabilities. 11/11 Baseline V2 hashes matched the supplied V3.5 archive. |

Commands and exact SHA-scoped results are in [the remediation report](docs/SEC001_REMEDIATION.md). Raw TAP, browser screenshots, workload JSON and hashes are stored under `C:/Projects/FindFix-Review-Evidence/SEC-001`. The run used disposable synthetic databases. T40 genuine PSP sandbox, remote CI, off-host/PITR and real-device UAT remain NOT RUN.

## UI-001 verification (2026-11-30) | implementer: Claude Code (takeover from Codex) | visual acceptance: Founder PENDING | independent review: not requested
Environment: Windows 11, Node 22.23.5, PostgreSQL 18.3 on 127.0.0.1:55432, synthetic data only, disposable findfix_test_* databases, Chromium headless.
- Unit 29/29 PASS. Integration (all files, serial, one shared database) 350/350 PASS. npm audit --omit=dev: 0 vulnerabilities. Preflight PASS. scripts/load-test.js and load-test-m07.js PASS (invariants unchanged; single machine, not a capacity claim).
- Browser journeys PASS on the final code: E2E (customer booking to completion), scheduling, M02, M03, M04, M05, M06, M07 (including their accessibility audits, PWA cache and logout checks), and the new scripts/browser-ui001-test.js: 13 structural + WCAG contrast audits with 0 issues; no horizontal overflow at 320/360/390/430/768/1024/1440 px on the Business dashboard, Partner home and calendar, customer home and booking, storefront, Platform console and sign-in; the job dialog is a bottom sheet on mobile; API error shows a retry state and offline shows a connection error with no success toast. Existing tests were adjusted only where the UI intentionally moved (Partner history and offers moved to the Profile page; mobile secondary pages are reached through a shared navigation helper); no assertion about behaviour, security or data was weakened.
- Screenshots (actual running application, synthetic data): docs/evidence/ui-001/{auth,business,partner,marketplace,storefront,platform,website,reports}; before/after of the legacy journeys in docs/evidence/ui-001/{before,after}; the first-state capture in docs/evidence/ui-001/start and intermediate captures in docs/evidence/ui-001/wp1. The website frames are viewport captures of the Astro build from C:\Projects\FindFix-UI-Web (67/67 website tests PASS there).
- NOT RUN: real-device UAT, manual screen-reader testing, remote CI, independent review, Founder visual acceptance, the commercial website's own browser/lighthouse suites.

## UI-001 follow-up verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review NOT RUN
Synthetic data, Node 22.23.5, PostgreSQL 18.3, disposable databases. Final code: unit 29/29 PASS; integration 357/357 PASS (includes new login-email-only 7 checks); browser E2E, scheduling, M02, M03, M04, M05 (34 audits), M06 (14 audits), M07, UI-001 (13 audits, 0 issues, 7 widths) PASS; load and load-m07 PASS; preflight PASS; npm audit 0 vulnerabilities. Test navigation changed only to follow the moved menu (shared helper `go`); no behavioural, security or data assertion weakened. NOT RUN: real-device UAT, screen reader, remote CI, independent review of the sign-in change, social sign-in (not implemented).

## UI-001-R3 verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review NOT RUN
Final-code run of the whole matrix (synthetic data, Node 22.23.5, PostgreSQL 18.3, disposable databases): unit 29/29 PASS; integration 357/357 PASS; browser E2E (re-run after a test-only tab step) PASS; scheduling, M02, M03, M04, M05 (34 audits), M06 (14 audits), M07, UI-001 (13 audits, 0 issues, 7 widths) PASS; new R3 journey PASS (27 screens, 27 structural + contrast audits, widths 320/390/768/1024/1440, no console errors); load and load-m07 PASS; preflight PASS; npm audit 0 vulnerabilities; website build + 67/67 tests PASS (checkpoint design, unchanged). Evidence screenshots: docs/evidence/ui-001/r3/<product>/ (actual running app, synthetic data). Tests changed only to follow moved UI (tab clicks, list/agenda containers, shared navigation helper); no behavioural, security or data assertion weakened. NOT RUN: real-device UAT, manual screen reader, remote CI, independent review, website browser/lighthouse/a11y suites.

## UI-001-R4 verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review NOT RUN
Final-code run of the whole matrix (synthetic data, Node 22.23.5, PostgreSQL 18.3, disposable databases): unit 29/29; integration 357/357; browser E2E, scheduling, M02-M07, UI-001 (13 audits, 7 widths) and the R3 journey (28 screens, 28 audits, widths 320/390/768/1024/1440) all PASS; load and load-m07 PASS; preflight PASS; npm audit 0 vulnerabilities. The website was not changed in R4 (last verified build and 67/67 tests earlier on this branch). Screenshots inspected visually: Marketplace home, provider, booking step 2, my bookings, partner job sheet, notifications, register. Evidence: docs/evidence/ui-001/r4/. NOT RUN: real-device UAT, manual screen reader, remote CI, independent review, website browser/lighthouse/a11y suites.

## FINDFIX-MP-001 verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review NOT RUN
Synthetic multi-provider journey (scripts/browser-mp001-test.js, real PostgreSQL test database, 5 fictional providers): discovery shows exactly the 4 published providers (the draft is absent), 3 carry the verified badge, nobody shows a rating before real reviews; search, region, verified and category filters; moderated portfolio image renders; public projection leaks no phone, provider id, tenant id, owner id or e-mail; unpublished profile returns 404; closed directory switch shows the closed notice and no cards; consumer sign-up, request, two quotations from eligible providers, comparison flags, selection creates a MARKETPLACE engagement at the quoted price; scheduling is refused with CHANNEL_INACTIVE until the tenant channel switch is on, then creates a job with source MARKETPLACE and MARKETPLACE lineage; another consumer cannot read the request, quotes or engagement (404); a non-awarded provider cannot read the customer contact or respond to the award; a published synthetic review makes only that provider show a rating. Audits (structure + contrast) and widths 320/390/768/1024/1440 on discovery, profile, request and comparison. Screenshots inspected visually: docs/evidence/ui-001/mp001/. Full regression results are recorded below when the final run completes.

Full final regression on the final MP-001 code (all PASS): unit 29/29; integration 357/357; browser E2E, scheduling, M02-M07, UI-001, R3 (28 screens) and MP-001; load and load-m07; preflight; npm audit 0 vulnerabilities. NOT RUN: real-device UAT, manual screen reader, remote CI, independent review of SEC-001 and the authentication changes, website suites.

## FINDFIX-MP-002 verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review REQUIRED (new policies, definer functions, scope)
Synthetic data, Node 22.23.5, PostgreSQL 18.3, disposable databases. Final regression: unit 29/29; integration 357/357 (shared-database suite) + 9/9 (test/isolated/marketplace-instant.test.js, own database); browser E2E, scheduling, M02-M07, UI-001 (13 audits), R3 (28 screens), MP-001 incl. instant booking and favourites (10 audits, 5 widths) PASS; load 12/12 and load-m07 8/8; npm audit 0 vulnerabilities; preflight 11/11 after applying 054 to the dev database.
Integration covers: publication privacy and validation, gates closed by default, ephemeral availability preview leaves no trace, quote-fingerprint and after-hours integrity, slot refusal, sequential and concurrent collision (one 201, one 409), idempotent replay, MARKETPLACE attribution (never OWN), customer-role lifecycle through the existing tenant customer app, no CRM/finance access, isolation, staff/provider cannot book, favourites isolation, migration 054 rollback in reverse order and roll-forward (rollback.test.js now starts at 054), migration tooling.
Defects found by this run and fixed: rollback 054 did not delete its schema_migrations row; the MP-002 test polluted the shared database (moved to its own database; the runner now has two phases).
NOT RUN / not covered: independent security review; tracking-token and warranty-specific tests beyond the existing suites (reused unchanged); targeted/structured quotation requests, review texts and cross-provider comparison (not built).

## FINDFIX-MP-003 verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review REQUIRED
Synthetic data, Node 22.23.5, PostgreSQL 18.3, disposable databases. Tested code = commit 7346b67 (docs-only changes follow). Full regression run once at completion, all PASS: unit 29/29; integration 357/357 (shared suite) + 15/15 (test/isolated: marketplace-instant 9, marketplace-lifecycle 6, each on its own database); browser E2E, scheduling, M02-M07, UI-001 (13 audits), R3 (28 screens), MP-001, MP-003 (20 audits, 5 widths on key screens); load 12/12, load-m07 8/8; npm audit 0 vulnerabilities; preflight 11/11.
MP-003 tests cover: attribute/price-kind/group validation and owner-only configuration; structured OPEN and TARGETED requests (required, range, select, boolean, unknown-key rejection; unpublished service and draft provider refused; region mismatch refused; snapshot keeps labels after a form change; target and mode immutable); targeted visibility (selected provider only, other eligible provider cannot list or quote by id, other consumer sees nothing, no contact data in the provider inbox); IN_APP-only notification; award flow unchanged; comparison (same declared group only, fixed/starting/quotation-only, no invented price or warranty, unpublished excluded, region filter, closed directory discloses nothing); bridge (stranger, other provider, independent provider and anonymous refused; own jobs only; no CRM/finance/technician access; cross-customer job isolation; tracking link of a Marketplace job, no contact data, revocation); reviews (not before completion, only the customer, one per engagement, moderation, text hidden while the Founder switch is closed, consent immutable, alias only, hidden review never shown); migration 055 rollback in reverse order and re-apply (rollback.test.js starts at 055).
Not covered by new tests: document and warranty authorization beyond the existing suites (same customer role/session as e-mail login), independent security review, real devices.
Screenshots (inspected): docs/evidence/ui-001/mp003/ (home-results, service-comparison mobile+desktop, provider-profile, targeted-quotation, targeted-request-detail, open-quotation, instant-booking, booking-confirmation, my-work-providers, my-bookings, job-detail, tracking, documents, warranty, claims, notifications, repeat-booking, review-form, reviews, favorites, owner-service-form-desktop). Defects found by inspection and fixed: literal "null" in the owner question editor and in the customer job ticket box (pre-existing), English comparison note.

## FINDFIX-UI-FINAL verification (2026-12-01) | Claude Code | Founder visual acceptance PENDING | independent review REQUIRED (unchanged security scope)
Synthetic data, Node 22.23.5, PostgreSQL 18.3, disposable databases. Tested code = commit cde1d3c (one test-only edit follows: M05 now expects the Thai wording of an API explanation). Full regression run once at final completion: unit 29/29; integration 357/357 + 15/15 (test/isolated); browser E2E, scheduling, M02, M03 (storefront tabs), M04, M06, M07, UI-001 (13 audits), R3 = 73 screens / 73 audits / 5 widths each (business, business on a phone, partner, marketplace customer, pro, network, platform console with 18 sections signed in through the real login, public join/track/portal), MP-001, MP-003; load 12/12; load-m07 8/8; npm audit 0 vulnerabilities; preflight 11/11. M05 failed once in the matrix because it asserted the English wording that the display layer now translates; after the test-only edit it was re-run alone and PASSED (34 audits, 0 issues).
Screenshots (inspected through contact sheets): docs/evidence/ui-001/r4/<product>/ and docs/evidence/ui-001/mp003/.

## FINDFIX-UAT-001 verification (2026-12-01) | Claude Code | Founder acceptance NOT PASSED | independent review REQUIRED (unchanged)
Evidence discrepancy resolved: the earlier UI-FINAL matrix tested cde1d3c and M05 passed only on a re-run after a test-only edit. The full regression was run again, once, on application code of **d5a769a** (no change under public/, server/, migrations/ since; verified with git diff) with disposable databases (screenshots written to .local, not to docs/evidence). Node 22.23.5, PostgreSQL 18.3, synthetic data. Results: unit 29/29 (32/32 afterwards with the new UAT guard test); integration 357/357 + 15/15 (test/isolated); browser E2E, scheduling, M02, M03, M04, M05 (34 audits, 0 issues, first attempt), M06 (14), M07 (5), UI-001 (13, 7 widths), R3 (73 screens / 73 audits, 5 widths), MP-001 (10), MP-003 (20) PASS; load 12/12, load M07 8/8, preflight 11/11, npm audit 0 vulnerabilities. M05 edit reviewed: one line, same locator and wait, Thai text is the exact mapping of the unchanged English API string in public/thai.js; behavioural assertion not weakened.
Acceptance data and center (not part of the regression): findfix_uat seeded through the real API with no gaps (2 service businesses, 3 independent providers + 1 draft, 21 users, 18 jobs of which 8 completed through the real lifecycle, 8 invoices with payments, refund and partial payment, 5 job costs, 4 inventory items with receipts, purchase and issue, 5 warranties, 2 claims, 1 corporate agreement with representatives, 3 Marketplace requests, 1 exchange transfer); every role was opened through its real login and screenshots were inspected (no console errors). Center guard test test/uat-center.test.js 3/3. NOT RUN: manual UAT by the Founder, independent security review, real-device testing, screen-reader review.


## FINDFIX-N0-CORE-001 verification (2026-12-01) | Claude Code | independent review REQUIRED | NOT deployed
Branch feat/n0-core-001, synthetic disposable databases, Node 22.23.5, PostgreSQL 18.3, no real message (the e-mail gateway is a local stub). Relevant regression after the change: unit 37/37 (adds test/n0-config.test.js 5 tests: fail-closed production config, OTP provider rules, adapter leak checks, IPv6 buckets); integration 357/357 + isolated 27/27 (adds test/isolated/n0-edge.test.js, 12 subtests: route isolation (28 denied path/method pairs, route table equals the approved set), host/origin/type/size guards, config exposure, OTP delivery/expiry/attempts/replay/contact binding/provider failure/unsupported kind/global cap/per-contact limit, four applicant types and minimal storage, duplicates, consent history/marketing/withdraw/export/delete, rate limits behind a trusted proxy vs direct (forged headers), kill switch, scoped and audited administration, verified backup and restore of registrations); migration 056 rollback test included; M06 browser (14 audits) and M07 (5 audits) PASS; load 12/12; preflight 11/11 (after applying 056 to the development database); npm audit 0. Process smoke: n0-main refuses an unsafe production configuration (exit 1) and serves only the approved routes (login and platform pages answer 404). NOT RUN: real OTP delivery, real proxy/TLS, production DNS, restore on production, real-device test, independent review. The earlier first integration run failed 3 tests because the new test polluted the shared database (notice versions); the test was moved to test/isolated and the suite re-run green.


## FINDFIX-ACCEPTANCE-001 verification (2026-12-01) | Claude Code | Founder acceptance PENDING
UI-only change on branch feat/acceptance-001 (server, migrations and authentication untouched since 9ab462f, so unit/integration were not re-run; they were green on 9ab462f). New scripts/browser-acc001-test.js PASS (return from job incl. refused over-return, compensation record and reversal with persistence checks, customer import with validation and duplicate skipping, independent provider regions/availability/invalid window/withdraw, growth lifecycle; desktop and phone; accessibility audits clean). Browser regression after the changes, disposable databases: browser E2E, scheduling, M02, M03, M04 (one label updated for the regions checklist, same behaviour), M05, M06, M07, UI-001, R3 (73 screens / 73 audits), MP-001, MP-003 PASS in the first pass; after the last two UI changes (tappable cards, growth lifecycle) browser, scheduling, M02, M05, M06, UI-001, R3, MP-003 PASS again. Real-login inspection of the acceptance data (owner, dispatcher, accountant, technician, customer, representative, platform admin; phone and desktop): no overflow or clipped table; findings fixed as listed in docs/UI_SCREEN_INVENTORY.md. NOT RUN: Founder acceptance, real devices, independent review, load tests (no server change).


## FINDFIX-RC-001 release candidate verification (2026-12-01/02) | Claude Code | Founder acceptance PENDING | independent review NOT STARTED
Release candidate branch release/rc-001 (from ec0c7d1). **Tested HEAD dd2e82b** (application code identical to ec0c7d1 plus docs/RC001_REVIEW_HANDOFF.md; the evidence commit after it changes only TEST_EVIDENCE.md, TASKS.md, HANDOFF.md, DECISIONS.md, docs/RC001_REVIEW_HANDOFF.md and acceptance/*.json, verified with git diff on server, public, migrations, scripts, test and package.json). One complete regression on disposable databases, Node 22.23.5, PostgreSQL 18.3, 56 migrations (latest 056): unit 37/37; integration 357/357 + isolated 27/27 (includes SEC-001 and security suites, authentication/tenant selection, Marketplace MP-002/003 and consumer bridge, documents/warranty/tracking, N0 edge route isolation, OTP, rate limits behind a trusted proxy, privacy/consent, kill switch, scoped export, backup/restore of registrations, migration rollback 056→020); browser: E2E, scheduling, M02, M03, M04, M05 (34 audits), M06 (14), M07 (5), UI-001 (13), R3 (73 screens / 73 audits, 5 widths), MP-001 (10), MP-003 (20), ACCEPTANCE-001 PASS; load 12/12 and M07 8/8; preflight 11/11; npm audit 0 vulnerabilities. Nothing was re-run after a pass without a code change.
Backup and restore of the two synthetic databases before restarting the previews (scripts/backup.js, verified restore into a disposable database, 189 tables, 0 mismatches, 0 signing-key rows): findfix_ui sha256 9f33810f2482d81b…, findfix_uat 42fd30c980008b11… (.local/backups/rc001, not committed). Both databases at migration 056 = repository. Previews restarted on RC code: 3280 (findfix_ui), 3285 and 3290 (findfix_uat): health 200, real-login smoke OK.
Test modifications since the SEC-001 baseline (6148741) reviewed line by line: 25 deleted lines in existing tests, all navigation-helper, selector, label-wording or cache-version (sw.test v3→v4) replacements; no assertion was removed; the only loosening is browser-m05 comparing the business menu as a set instead of an exact order (recorded in docs/RC001_REVIEW_HANDOFF.md).
NOT RUN: Founder acceptance, independent review, real devices, real OTP/provider, production TLS/DNS/hosting, off-host backup.


## FINDFIX-M08 verification (2026-12-02) | Claude Code | Founder UAT PENDING | independent review REQUIRED
| Suite | Command (Node 22, `--env-file=.env`, free PORT/APP_ORIGIN) | Result |
|---|---|---|
| Unit | `node --test test/*.test.js` | PASS 37/37 |
| Integration (all) | `node scripts/test-integration.js` (integration then isolated) | PASS 366/366 integration, PASS 29/29 isolated |
| M08 core remediation | `scripts/test-files.js test/integration/m08-core-remediation.test.js` | PASS. It FAILS on 9f46f12 (null row → 500): this is the before evidence. |
| M08 staging and cookies | `scripts/test-files.js test/isolated/m08-staging.test.js` | PASS 2/2 |
| M08 lifecycle | `scripts/test-files.js test/integration/m08-lifecycle.test.js` | PASS 8/8 |
| Rollback 057 → 020 and re-apply | inside the integration suite (`rollback.test.js`) | PASS |
| Browser journeys | `node scripts/browser-{acc001,m05,m06,m08}-test.js` | PASS acc001, m05 (34 audits, 0 issues), m06 (14 audits incl. contrast, 0 issues), m08 (desktop + phone) |
| UAT seed on `findfix_uat_m08` | `uat:setup` + `uat:seed` | PASS, no gaps |
| Other browser journeys (m02, m03, m04, m07, mp001, mp003, r3, ui001, scheduling) | | NOT RUN in M08 (unaffected screens; last PASS at rc-001) |
Screenshots: docs/evidence/m08 (desktop 1440x900, phone 390x844). Self-verification only; no independent approval is claimed.

## FINDFIX-RC002 verification (2026-12-03) | Claude Code | Founder UAT PENDING | independent review REQUIRED
Candidate: branch release/rc-002 (base M08 8466f16). Self-verification only.
| Suite | Result |
|---|---|
| Browser: scheduling, m02, m03, m04, m07, mp001, mp003, r3 (73 screens x 5 widths), ui001, M01 E2E (browser-test.js) | PASS 10/10 |
| Unit after the RC-002 changes | PASS 37/37 |
| Affected integration: ops, security, security-remediation, release-hardening, recovery, restore-resume, corporate-portal, rc2-corporate-technician (new), m08-core-remediation, m08-lifecycle, workflow, migrations | PASS 52/52 |
| Isolated (includes the staging metrics guard) | PASS 29/29 |
| Browser m05 (corporate booking path) | PASS (34 audits, 0 issues) |
| Before/after | proxied /api/metrics 200 → 404; corporate booking for a busy chosen technician 409 → 201 |
| Staging install, smoke, verified backup, restore drill | PASS (docs/RC002_RELEASE_MANIFEST.md §5) |
Not repeated (no change since M08): full integration 366, browser acc001/m06/m08. NOT RUN: the real Cloudflare tunnel and Access, real devices, screen reader, remote CI.

## FINDFIX-RC002 review remediation (2026-12-03) | fresh-context AI reviewer | ACCEPTED for restricted private staging at 96b94111 (not a human/organisational approval)
- F1 (Access enforcement), F2 (corporate booking lock time), F3 (branch scope), N1 (direct-local exemption limited to the probe endpoints) and N2 (key-fetch throttling): fixed.
- Each fix has a regression test that fails before it and passes after.
- Author results: unit 37/37; full integration 367/367 at 8b9df93; isolated 30/30 at 96b9411; browser M03 and M05 PASS.
- Reviewer: probes A1–A7, K1–K12 and V2–V4 pass; isolated m08-staging 4/4.
- NOT RUN: the real Cloudflare Access and tunnel, and the Founder's server.

## FINDFIX-SERVER-DEPLOYMENT-001 (2026-12-05) | Founder's server, restricted UAT then Public Beta (browse-only)
Candidates (all HQ accepted, branch `fix/deploy-reliability-001`): `95682df` reliability (DB pool error handling, deterministic automation test, CI key), `5c0db53` Public Beta (explicit mode, platform-only Access, public sign-up closed, beta guard). No migration.

| Check | Result |
|---|---|
| GitHub Actions run 47531781381 on 5c0db53 (first attempt) | PASS all 22 steps: unit 40/40, integration 382/382, isolated 38/38, commercial 13/13, browser E2E/scheduling/M02-M05, backup+restore, load 12/12, npm audit 0 |
| GitHub Actions run 47511798170 on 95682df | PASS all 22 steps |
| On the server (95682df, Node 22.23.5, PG 18.6, disposable DBs) | integration 382/382, isolated 37/37, commercial 13/13 |
| Real PostgreSQL restart of the FindFix cluster while the app runs | app PID unchanged, 0 restarts, ready again in 3.0 s, `57P01` logged as a warning |
| Application-level Access (restricted UAT, live service) | 42/42 forged/expired/wrong-aud/wrong-iss/alg-none/HS256/real-kid-attacker-key/missing tokens refused |
| External (Internet -> Cloudflare -> tunnel), Public Beta | `/` 200 without Cloudflare login; `/api/session` 401; `/api/health` 200 `{"status":"ok"}`; `/api/ready`, `/api/metrics` 404; `/platform.html`, `/api/platform[/...]` incl. case, `//`, trailing `/`, `%70` variants -> Access login; HSTS, CSP, noindex |
| Rate limit through Cloudflare with spoofed X-Forwarded-For / True-Client-IP / X-Real-Ip / Forwarded | 429 from the 31st login attempt (limit 30/15 min); client-supplied Cf-Connecting-Ip is rejected by Cloudflare (403) |
| Public channels (tunnel-style, no token) | register x3 routes -> 403 PUBLIC_SIGNUP_NOT_OPEN; waitlist 403 COLLECTION_NOT_ACTIVE; no storefront published; 0 invitations, 0 seed users in findfix_staging_beta |
| External tenant isolation (two operator-provisioned trial businesses, HTTPS) | 10/10: Secure/HttpOnly/SameSite=Strict cookie, real phone refused, B cannot list or open A's customer (404), tenant session cannot reach platform, anonymous 401 |
| Backup / restore | verified dump restored into a disposable DB and compared (ok: true) for findfix_staging (final UAT) and findfix_staging_beta; daily timer 03:30, 14 kept |
| Storage paths | app writes no files (state dir empty; systemd ProtectSystem=strict); data in PostgreSQL only |
| Resources (systemd slice findfix-core-uat.slice, max 6 GiB) | after cutover: slice 212 MB (peak 224), app 108 MB / 3 GiB, PG 84 MB / 2 GiB, tunnel 16 MB / 128 MiB; 0 OOM since install |
| CWF / AEON before vs after | identical health, StartedAt and restart counts; CWF 8781/8782 HTTP 200; host RAM used 4,037 -> 4,368 MB |
NOT RUN: physical-device UAT (Founder), screen reader, off-server restore, authenticated platform console through Access (Founder login).

## FINDFIX-FULL-BETA-001 (2026-12-05) | Founder-led UAT handover on app.findfix.net
Deployed `6d797705fabfda8308572cf42d0ca3e0eff22b73` (HQ accepted; earlier accepted UI fix `c517675`). CI run 47539968483: all 23 steps PASS (unit 40, integration 382, isolated 38, commercial 13, browser E2E/scheduling/M02-M05, public-beta 40/40, backup/restore, load 12/12, npm audit 0).
- Beta database `findfix_staging_beta` provisioned: network, public directory, synthetic provider verification, public review text, founding program, CDP projection (synthetic data) and channels MARKETPLACE/FINDFIX_MANAGED/JOB_EXCHANGE opened; real billing, real KYC, reward payouts and the N0 waitlist kept closed. Synthetic marketplace fixture: 6 providers (4 verified, 5 public), 4 categories; MARKETPLACE channel active for 4 businesses.
- Accounts for every role (platform admin, approver, moderator, business owner/admin/dispatcher/accountant/technician/customer, network consumer and independent providers); no account on the public fixture password; root-only `/etc/findfix-core-uat/beta-credentials.txt`.
- External (Internet -> Cloudflare): all 19 business/network accounts sign in over HTTPS; directory lists 5 providers; /marketplace.html opens without Cloudflare login; /platform.html behind Access.
- Self-service test sign-up: closed by default; opened only in a controlled, auto-closing window (`/opt/findfix-core-uat/bin/signup.sh open <hours>`), because the beta guard cannot classify names, addresses or image content.
- CWF/AEON unchanged (health, StartedAt, restart counts, CWF HTTP 200); FindFix slice 196 MB; 0 OOM.
Acceptance of every screen is the Founder's (Founder-led UAT); no agent acceptance is claimed.

## SYS-01 R1 (2026-12-06) | candidate 46e4ada, deployed for Founder UAT round 2
CI run 47560264348: all 24 steps PASS (unit 40, integration 387, isolated 38, commercial 14, browser E2E/scheduling/M02-M05, public-beta 40/40, sys01 34/34, backup/restore, load 12/12, npm audit 0). Live check (Internet, desktop + phone): new sign-in screen, original logo, password show/hide, test-data notice, sign-up open (2-hour window), no business-code field, no console errors except the Cloudflare Web Analytics beacon that Cloudflare injects and the application CSP blocks (recorded; Cloudflare unchanged). Data and accounts kept (users 22, tenants 8, providers 6). Acceptance is the Founder's.

## SYS-01 R3 / FINDFIX-UAT-01-FIX-R3 (2026-12-06) | candidate on base 46e4ada, NOT deployed (HQ acceptance pending)
Scope: FF-001 sign-in/registration presentation, FF-007 package sales cards, FF-008 profile menu with business switcher and add business.
New API (existing auth scopes, no migration): GET /api/session/businesses, POST /api/session/switch, POST /api/session/businesses.
Results (local, sequential):
- Unit 40/40 PASS. Integration suite (scripts/test-integration.js) PASS: shared 389/389, isolated 38/38 (incl. add-business closed with public sign-up), commercial 14/14.
- test/integration/sys01-auth.test.js 7/7 PASS, incl. R3: own businesses only, switch with password (wrong password / non-member refused, old session revoked, replay refused, CSRF required), add business (password, name required, nothing created on failure, concurrent double submit -> exactly one tenant, separate tenant/membership/subscription/customers, audited), security (no session or forged cookie -> 401 on all three; customer -> ROLE_FORBIDDEN, nothing created; deactivated membership and closed business not listed and not enterable).
- Browser PASS: browser-test, scheduling, M02, M03, M04, M05, M06 (14 audits incl. contrast, 0 issues; first run found a 2.22:1 "–" in the comparison table, fixed), Public Beta 40/40, SYS-01 52/52 (desktop + phone: login, validation, chooser, profile menu, switch in place, add business once, sign-out).
Screenshots: docs/evidence/sys01-r3 (login dev/open/closed desktop+phone+Android 360, registration, package cards + comparison, profile menu with plan, business switcher, add business, menu after add).

### SYS-01 R3 deployment and Founder acceptance (2026-12-06)
- HQ accepted 72da3aa. Backup 20261205T212458Z complete before cutover; release staged from GitHub at the exact SHA (tree clean); current -> 72da3aa; /api/ready 200, 0 restarts, no errors in the last 10 minutes; no migration.
- Data kept (findfix_staging_beta): users=22 tenants=8 providers=6. Test sign-up opened for 2 hours (auto-close 2026-12-06 06:25 +07).
- External smoke: / /portal.html /marketplace.html /api/health 200; R3 assets served; the three new endpoints answer AUTH_REQUIRED without a session; platform.html still behind Cloudflare Access (302).
- CWF / AEON: container states, health, restart counts, host services and CWF :8781/:8782 identical before and after.
- Founder UAT R3 on iPhone: 5/5 PASS. SYS-01 CLOSED.

## SYS-02 Business Settings R1 (2026-12-06) | candidate on base 72da3aa, NOT deployed (HQ acceptance pending)
Results (local, sequential):
- Unit 40/40 PASS. Integration suite PASS: shared 403/403 (incl. sys02-settings 13/13, sys02-migration, rollback 064->020->064), isolated 38/38, commercial 14/14.
- sys02-settings: profile saved/reloaded, printed Thai address (ตำบล/อำเภอ/จังหวัด, Bangkok แขวง/เขต), validation (area chain, postcode, tax id, time zone, e-mail, version); new quotation uses the profile, issued quotation unchanged; VAT never switched on; public copy only for chosen items; areas by district incl. duplicate name จอมทอง (Bangkok/Chiang Mai), ids generated, off-not-deleted, invalid codes refused; suggestions from business address and branch text (ambiguous flagged, province narrowing, nothing auto-added); dispatch: district zone offered, other/none district refused under zone filter, area off refused, manual override wins, scheduled unaffected; Marketplace territory = master province slug, legacy region codes are master slugs; audit actor/role/before-after, tax id not repeated, no secrets, other tenant isolated, dispatcher 403; export owner/admin only (dispatcher/technician/accountant/customer 403), own tenant only, no credentials, each download audited; settings APIs owner/admin, other business cannot see or change.
- sys02-migration: 063/064 on a pre-SYS-02 database keep every existing value, identical RLS policies (FORCE RLS kept), old coordinate zones and the manual override resolve exactly as before, invalid states refused by constraints, rollback 064/063 keeps the data, re-apply clean.
- Browser PASS: browser-test (E2E incl. urgent booking dispatched by district), scheduling, M02-M06, Public Beta 40/40, SYS-01 52/52, SYS-02 54/54 (desktop+phone: six sections in order, profile save+reload, help open/close, searchable time zone default กรุงเทพฯ (UTC+7), suggestions, manual add, switch off, location granted: one request on the button only, no watchPosition, no request carries coordinates, nothing stored; location denied: explained, manual available; booking wording per channel; branch guidance; Thai history with actor and before/after; JSON copy download; dispatcher denied).
Screenshots: docs/evidence/sys02-r1.

### SYS-02 R1 — HQ changes (2026-12-06) | on base 117f924, NOT deployed
1. Public data privacy: a public contact value (tenant_branding) that differs from the internal value is kept on every save until the owner ticks "ใช้ข้อมูลด้านบนแทนบนหน้าร้าน" (public_replace); values already equal to the internal data follow it; unticking hides. Integration: legacy tenant with different public/internal phone, e-mail and address (kept, single explicit replace, follow after sync, untick clears, non-boolean replace refused). Browser: differing value shown with the separate replace choice; save without it keeps 000-111-2222; replaced only after the explicit choice.
2. Address preservation: the address picker is disabled and value() returns the saved codes until the national list is loaded and set; the save button is disabled while loading or after a failure; a failure shows "ข้อมูลที่อยู่เดิมยังอยู่ครบ" with "ลองโหลดอีกครั้ง". Browser: slow list (3 s) -> no PUT sent, saved 1206/120601 shown after load; failed list (503) -> error, save blocked, stored codes unchanged via API, retry recovers.
3. Migration recovery: 064 rollback refuses while SYS-02 data exists (ROLLBACK_WOULD_DELETE_DATA) unless findfix.rollback_confirm_data_loss='yes'; runbook docs/SYS02_DEPLOY_RECOVERY.md (write freeze: tunnel + app stopped for backup, migration and local smoke; recovery = restore of the verified pre-deployment backup into a separate database, never the down file on live data). sys02-recovery.test.js: production backup code (verified restore into a disposable database), migrate, new data, rollback refused, restore into a separate database equals the pre-deployment fingerprint, live data untouched.
Targeted regression: unit 40/40; integration shared 406/406 (sys02-settings 14/14, sys02-migration, sys02-recovery, rollback), isolated 38/38, commercial 14/14; browser-test, scheduling, M03, SYS-02 62/62.

### SYS-02 R1 deployment (2026-12-06) | dcee519 on app.findfix.net, Controlled Synthetic Beta
- Procedure: docs/SYS02_DEPLOY_RECOVERY.md. Release staged by exact SHA (tree clean). CWF/AEON snapshot taken before.
- Phase A (write freeze): health/backup timers, FindFix tunnel and application stopped (automation runs inside the application; no other writer); 0 connections to findfix_staging_beta. Pre-deployment backup 20261205T234038Z (findfix_staging_beta-2026-12-05T23-40-38-623Z.dump, sha256 c54e9ae4…, production backup verification ok). Restore rehearsal into a separate database findfix_restore_check_1796514048: 189 tables, restored = manifest = frozen live (no difference); rehearsal database dropped.
  A first attempt stopped at the rehearsal because of an operator-script error (owner connection variables leaked into the cleanup psql call); the trap restored the previous state automatically (release 72da3aa, app/tunnel/timers active, ready 200, external health ok) and the leftover rehearsal database was dropped. The script was fixed (pg_restore in a subshell) and phase A was re-run from the start with a new backup.
- Phase B (tunnel still stopped): release dcee519; migrations 063/064 applied to findfix_staging_beta only; grants re-applied; preflight: 64 migrations, findfix_app not superuser, no BYPASSRLS. geo_areas 77/928/7436. Data counts unchanged (users 22, tenants 8, memberships 16, sites 1, service_regions 0, finance_settings 0, tenant_branding 0, jobs 0, documents 0, providers 6). RLS policies of tenants/users/memberships/sites/service_regions/finance_settings/tenant_branding unchanged (md5 4086e50b…). findfix_app: geo_areas SELECT yes, INSERT no. Local smoke 16/16: headers (geolocation=(self) only), area master and province module served, new routes 401 without a session, release public-beta with sign-up closed, trial-shop-a and trial-shop-b sign in, each profile is its own business (time zone Asia/Bangkok), areas and history readable, isolation (different tenants, A's business list and history contain nothing of B); sessions signed out.
- Phase C: tunnel and timers started; app active, 0 restarts, 0 error log lines; sign-up still closed. External: /, /api/health, /geo/provinces.js, /portal.html, /marketplace.html 200; area master 77/928/7436; Permissions-Policy camera=(), microphone=(), geolocation=(self); new routes AUTH_REQUIRED; platform console still behind Cloudflare Access (302). CWF/AEON identical before/after (containers, health, restart counts, host services, CWF :8781/:8782).

## FF-AUTH-003-A Auth Motion V3 (2026-12-06) | candidate on base 639005a, NOT deployed (HQ acceptance pending)
- Sources used (motion.css rules, ribbon SVGs, preview.html/css layout, reference/ art direction): C:\Projects\FINDFIX_BUSINESS_AUTH_MOTION_V3\FINDFIX_BUSINESS_AUTH_MOTION_V3. The package's own evidence says runtime was NOT VERIFIED (browser blocked there); this run verifies it in Chromium.
- Adjustments from the package after looking at real renders: ribbon opacity raised (.48/.50/.50 -> .85/.90/.90 desktop; .42/.42/.50 -> .8/.85/.9 phone) and desktop ribbon offsets moved into view, to match the vivid reference art; glow .15 -> .32. Platform logo kept on the white card; Business logo not used on the shared sign-in. Text contrast on the navy canvas >= 5.4:1 even over the lightest ribbon tone.
- Added load: 3 decorative SVGs (771 + 483 + 719 bytes, async, low priority), about 4 KB CSS, about 2 KB JS; no library, no video, no font.
- browser-auth-motion-test 50/50: widths 320/375/390/768/1440 + 844x390 landscape (no horizontal overflow, button visible on the first screen >= 375x667, nothing covers the form, ribbons' computed transforms change over time, typing does not move the card, no console errors); pause button stops all animation, kept across tab switches and reload, resumes, same timeline keeps counting after a tab switch; prefers-reduced-motion = no animation and a disabled control that says so; soft-keyboard viewport 390x360 (focused field and button reachable); platform logo bytes equal the committed file (git diff of assets/findfix-logo.jpeg empty); sign-in with the existing account works and the layer is gone inside the app.
- Auth regression: unit 40/40; browser SYS-01 52/52 (sign-in, validation, chooser, switch, add business), Public Beta 40/40 (closed/open sign-up states), browser-test E2E, M03, SYS-02 62/62.
- Evidence: docs/evidence/auth-motion-v3 (8 screenshots, 2 motion videos: desktop 1440 and phone 390). NOT RUN: real device Safari/iOS (not available here), social login (part B), deployment.

### FF-AUTH-003-A deployment (2026-12-06) | 2400ff5 on app.findfix.net, frontend only
- Backup 20261206T144229Z before the switch; release staged by exact SHA; current dcee519 -> 2400ff5; one app restart, 0 restarts after, 0 error log lines; tunnel never stopped. No migration, no schema change, no DNS/Cloudflare change, sign-up still closed.
- Data: users 22, tenants 8, memberships 16, sites 1, providers 6, migrations 64 identical before/after; hash of the whole users table (e-mails and password hashes) identical; Founder/test accounts, passwords and data untouched.
- Server smoke 12/12: styles.css has the V3 rules, auth-screen.js has the motion layer and pause button, ribbon-blue/green/gold.svg served as image/svg+xml (771/719/483 bytes), service worker file served, "/" loads app.js + styles.css, release channel unchanged, trial-shop-a and trial-shop-b sign in with their current passwords and sessions work.
- Live check from outside through Cloudflare in Chromium (desktop 1440, phone 390): ribbons loaded and moving, pause stops the motion, platform logo on the card, no horizontal overflow, service worker registered. The only console/network error is Cloudflare's own Web Analytics beacon (static.cloudflareinsights.com), blocked by our CSP as already recorded; not our code.
- Cache finding: the Cloudflare edge rewrites Cache-Control of JS/CSS/SVG to public, max-age=14400 (4 hours) although the origin sends max-age=0; "/" (HTML) is never cached (DYNAMIC). The edge already serves the new files (EXPIRED/MISS then new content). A browser that loaded the old CSS/JS within the last 4 hours can show the previous look until its copy expires: open the site in a private tab or clear the site data for an immediate view. The service worker is network-first and does not cache SVG. A permanent fix (versioned file URLs or the Cloudflare browser-cache setting) is a separate decision and was not made.
- CWF/AEON identical before/after (containers, health, restart counts, host services, CWF :8781/:8782). Screenshots of the live site: docs/evidence/auth-motion-v3/live-*.png.

## Continuous Public Beta (2026-12-06) | live on app.findfix.net
- Change: ops only (no release, no Cloudflare change). signup.sh gained `open always` (no auto-close timer); previous script kept as signup.sh.before-always. FINDFIX_BETA_SIGNUP=synthetic in runtime.env and runtime.beta.env; app restarted once; restarted again to prove persistence: release API still signup_open=true, no auto-close timer.
- Data: users 22, tenants 8, memberships 16, sites 1, providers 6 unchanged; hash of the users table (e-mails and password hashes) byte-identical; sessions kept. Release 2400ff5, 0 app restarts counted, tunnel active. CWF/AEON identical before/after. Capacity: DB 23.7 MB of 2048 MB cap, disk 242 GB free, app memory about 50 MB of its 3 GB budget.
- External smoke (real Chromium through https://app.findfix.net, desktop and phone) 19/19: release API sign-up open and test-data only; the sign-in page offers "สร้างกิจการ" with no "closed" notice; the form shows the made-up-data / @example.test / no-charge line; a real-looking address (gmail) is refused with a plain Thai message; a stranger signs up and gets the account AND the business (owner) and is signed in; tenant isolation (own profile, no other customers); "เพิ่มกิจการใหม่" available; sign out and sign in again works; no page errors; portal and marketplace customer sign-up open with the notice. Two throw-away smoke accounts were created (smoke-desktop-…@example.test, smoke-phone-…@example.test with their shops); they stay as ordinary test data.
- Not re-tested here (existing, covered by test/isolated/m08-staging.test.js and test/beta-guard.test.js): per-IP sign-up budget and capacity cap.

## FINDFIX-UAT-02-FIX-R2 (2026-12-06) | candidate on base 167dc7b, NOT deployed (HQ acceptance pending)
- Before (reproduced from the code at 167dc7b, docs/evidence/sys02-r2/before): storefront "พื้นที่ให้บริการ: D1009, D1047, D1103, EAST-LEGACY"; mobile help box off the left edge covering the save button; no dashboard shortcut; first tab clipped with no scroll signal; one aggregated error line; history without values; toast only.
- After (docs/evidence/sys02-r2/after): "เขตพระโขนง กรุงเทพมหานคร, เขตบางนา กรุงเทพมหานคร, อำเภอบางพลี สมุทรปราการ, EAST-LEGACY" (closed area hidden); explanation in the form flow; shortcut for owner/admin; arrows on the tab bar; messages under each field; history "ช่วงเวลาเริ่มงานที่ให้เลือก (นาที): 30 → 60", "เวลาเดินทางหลังงาน (นาที): 30 → 45", "เปิดรับงานด่วน: เปิด → ปิด"; busy + "✓ บันทึกแล้ว".
- A bug introduced and caught while testing: with the help wrapper set to display: contents the "?" touch area anchored to a distant container and intercepted the save button on phones (Playwright "subtree intercepts pointer events"); the button now anchors itself. A cosmetic stretch of the left column while an explanation was open on desktop was fixed (grid aligned to the top).
- Tests: integration sys02-settings 16/16 (R2-01 storefront names via the real public page: Thai names, no D####, closed area absent, legacy zone kept; R2-06 old->new only for changed values, none for a no-op save, no back-fill). browser-sys02-r2-test 43/43 on 390 px and desktop (R2-01..R2-07 plus UAT-02-09/10: JSON downloaded through the UI parsed, own tenant id/profile/customer only, no password hashes; second business created with the same account, its export holds only its customer, switching back shows the first business and its data only). Regression: unit 40/40; integration shared 408/408, isolated 38/38, commercial 14/14; browser E2E, scheduling, M03, M06 (contrast audits), Public Beta 40/40, SYS-01 52/52, SYS-02 62/62, Auth Motion 50/50.
- Limits left: GPS "use my location" and a real iPhone/Safari check of the new popover and tab hint are for the Founder; Cloudflare keeps JS/CSS in browsers for up to 4 hours (asset versioning is in the backlog), so the Founder should use a private tab for the first look after the deployment.

## FINDFIX-UAT-02-FIX-R3

Synthetic Chromium captures and command logs use the isolated workspace under `C:/Projects/FindFix-Review-Evidence/UAT-02-R3`. Run `node scripts/browser-sys02-r3-test.js` against the test database harness for the onboarding, preset, batch area, GPS and storefront journey at 390px and 1440px. Unit tests passed 40/40, targeted integration tests passed 23/23, and R2 replay passed 43/43 against both the base and candidate. Booking, scheduling, M03 and M05 browser regressions passed locally. CI uploads R3 screenshots as part of the browser evidence artifact. Founder UAT on an actual iPhone and external rollout are pending.

## FINDFIX-SYS02-FINAL-PATCH

Isolated baseline reproductions and logs: `C:/Projects/FindFix-Review-Evidence/SYS02-Final-Patch`. Run `node scripts/test-files.js test/integration/sys02-final.test.js test/integration/sys02-settings.test.js` and `node scripts/browser-sys02-final-test.js` with the synthetic test database settings. The browser suite covers explicit tab precedence, invalid URL fallback, save and stale-version feedback, onboarding 6/6 then 5/6, and reviewed area merge/cancel/conflict at 390 and 1440 px. CI publishes the browser screenshots. The isolated API run passed 18/18; the browser run passed at both widths. The base reproduced 403 REAL_DATA_NOT_APPROVED on a genuine receipt, opened the remembered tab instead of an explicit tab, and reactivated a closed district without a status breakdown. Receipt values and session credentials are excluded from evidence.

## FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 (2026-12-07) | implementer: Claude Code | candidate on base fcd40a6, NOT deployed
Environment: local PostgreSQL 18 test cluster. Every run uses a disposable findfix_test_* database, synthetic data only, Chromium at 390/1440. Run on 89a48c8 (WP06) before the docs commit.
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 (incl. sys02-px-pages 4, sys02-px-areas 6) |
| `scripts/test-integration.js` | PASS shared 410, isolated 38, commercial 22 (incl. sys02-px 8: totals = finance summary, chart sums, refund, credit note, negative profit, cost incomplete, roles, Free withholding, isolation, periods) |
| `scripts/browser-sys02-px-test.js` | PASS 101/101: WP01 20, WP02 19+1, WP03 26, WP04 10, WP05 14, WP06 12 |
| CI browser suites | PASS: browser, scheduling, m02, m03, m04, m05, public-beta 40/40, sys01 52/52, sys02 62/62, auth-motion 50/50, sys02-r2 43/43, sys02-r3, sys02-closure, sys02-final |
| `browser-release-update-test.js` (from deployed R3 8d0c20e) | PASS |
| `browser-ui001-test.js` (not in CI) | FAIL at login contrast "แสดงรหัสผ่าน" 4.38:1, pre-existing and out of scope. All other steps PASS with only that audit skipped |
Tests adapted, no assertion removed:
- browser-test: the dashboard no longer shows the job value ฿650 as money; it now asserts the explained empty money state and that ฿650 is not shown.
- sys02-r2: syncs on the dashboard marker.
- closure: opens the setup step list through the card toggle.
- scheduling: follows the new title and opens "ตั้งค่าขั้นสูง".
- nav helper: opens the collapsed "higher plan" row.
Remote CI: see the push result in the HQ report.

## FINDFIX-SYS02-PX-CLOSURE (2026-12-07) | implementer: Claude Code | candidate on c16cd5f, NOT deployed
Same local environment. Synthetic data only; disposable databases.
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 |
| `scripts/test-integration.js` (on the closure backend changes) | PASS shared 410, isolated 38, commercial 24. sys02-px is 10/10 and adds FIX 01 (refund day -30000 in the series, cost incomplete) and FIX 06 (plan with analytics and without profitability: no cost/profit in analytics, dashboard, summary or export; job costs and job profit 402; rows kept; owner export unchanged; restored on upgrade) |
| `scripts/browser-sys02-px-test.js` | PASS 120/120. Adds FIX 01 negative bar, zero line, baht scale, table match, donut withheld with reason, week/month grouping without overlap. FIX 02 compact guide. FIX 03 slots / technician without published service / no free time (technician schedule) / closed every day / days never meet. FIX 04 pinned bar states, single editing place. FIX 05 collapsed groups, wording, stale-version stop. Founder add box with on-device location picks |
| CI browser suites (one clean run) | PASS: browser, scheduling, m02, m03, m04, m05, public-beta 40/40, sys01 52/52, sys02 62/62, auth-motion 50/50, sys02-r2 43/43, sys02-r3, sys02-closure, sys02-final |
| `browser-release-update-test.js` | 1 FAIL (service worker did not take control within the test's 8 s wait), then 2/2 PASS on immediate reruns. Timing; no code path changed there |
An earlier run was invalid: a stopped loop kept running and collided on the test port. All processes were stopped and the clean run above replaced it.
Test adaptations (no assertion removed):
- The guide step list is collapsed by default. Tests open it first (final, closure, r3), and the upgrade proof waits for the rows to be attached.
- Queue form checks moved to the scheduling page (r2, r3, sys02). The help count is kept by summing the booking tab and the queue form.
- The harness prefix is letters only (Beta guard false positive in ~3.15% of runs).
Evidence: docs/evidence/sys02-px/closure (changed screens only).

## FINDFIX-SYS02-PX-INDEPENDENT-CLOSURE (2026-12-07) | implementer: Claude Code (not independent)
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 |
| commercial `sys02-px.test.js` | PASS 10/10. The export assertions check, after downgrades to a plan without profitability and to Free: raw cost and compensation rows with reversals, row counts equal to the DB, own tenant only, no computed profit, accountant/dispatcher/technician 403, audit entry. They fail on e8d6e9d (no job_costs in the export) |
| `browser-sys02-px-test.js` | PASS 126/126. GPS checks: positions in คลองเตย / พระโขนง / ประเวศ under a Bangkok shop ask no permission and offer no district. A chosen สมุทรปราการ orders only its own districts. A point far from every district is not guessed. No province means no use of the position |
| `browser-sys02-test`, `-r3-test`, `-final-test` | PASS |

## FINDFIX-SYS02-PX-UAT-CLOSURE (2026-12-07) | implementer: Claude Code | LOCAL test environment (disposable DB, synthetic data, real backend)
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 (page metadata includes the after-sales retention part) |
| `scripts/test-integration.js` | PASS shared 410, isolated 38. Commercial PASS 25/25 after the fixture fix (see below) |
| `scripts/browser-sys02-px-test.js` | PASS 164/164, Fix A–D checks at 390/894/1440. A: Free / Business / customer after-sales, server still 402 on retention. B: leave asks once; stay keeps the draft; tab switch; failed save keeps the draft; beforeunload; discard; no prompt after a confirmed save; hours browsing vs edit; area picks vs immediate saves; business switch. C: no technician, technician without the service, shop closed, nobody works that day, really full; shortcut opens team; draft resumed and re-checked. D: 894 sidebar, phone bar <= 10% with 44px targets, booking status shortcut, single progress |
| Other CI browser suites | PASS: scheduling, m02, m03, m04, m05, public-beta 40/40, sys01 52/52, sys02 62/62, auth-motion 50/50, sys02-r2 43/43, sys02-r3, sys02-closure, sys02-final, browser-test; release-update from R3 PASS |
Found and fixed while testing:
- A slower availability answer could clear a newer pick. Only the newest search applies now, and the automatic re-search on resume was dropped (one tap re-checks).
- Choosing a logo file counted as a text draft.
- The fixture booked "today" and failed late in the day; it now falls back to tomorrow.
- A leftover findfix_test_* database from a stopped run failed the recovery test; it was dropped (environment).
Test adaptation: one earlier hours check now chooses "ออกจากหน้าโดยไม่บันทึก" after leaving an edited day, which is the new guarded behaviour.

## FINDFIX-SYS02-PX-UAT-CLOSURE-FINAL (2026-12-07) | implementer: Claude Code | LOCAL test environment
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 |
| `scripts/browser-sys02-px-test.js` | PASS 169/169. B1: cancelled password step, wrong password, failed switch request, failed sign-out all keep the draft guarded; a successful switch asks once. These fail on fa19c68, which cleared the marks at the question. C1: a cause is named only when proven (owner: no technician shown / none takes the service; tenant schedule closed with no overtime); Sunday and a really full day give the agreed neutral message |
| sys01 52/52, public-beta 40/40, auth-motion 50/50, browser-test, m02 | PASS |

## FINDFIX-SYS02-FOUNDER-PX-V2 (2026-12-08) | implementer: Claude Code | LOCAL, synthetic data
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 |
| `npm run test:integration` | PASS 421/0, 38/0, 25/0 (incl. new test/integration/sys02-document-identity.test.js 11/11, rollback 065→020) |
| `scripts/browser-sys02-px-test.js` | PASS 181/181 (390/1440) |
| other browser suites (browser, scheduling, m02–m05, public-beta, sys01, sys02, auth-motion, r2, r3, closure, final, release-update) | PASS |
| `scripts/sys02-px-v2-shots.js` | before (1c62b23) / after screenshots and PDFs in docs/evidence/sys02-px-v2 |
Test changes follow the V2 requirements (no assertion removed without its replacement): zero figures now shown from the backend; guide count is "n/6"; locked pages appear in Upgrade Discovery, not the menu groups; tax id and issuer name moved to "ข้อมูลเอกสาร"; removed areas fold under their count; a branding reset keeps the logo version printed on issued documents.
## FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE (2026-12-08) | implementer: Claude Code | LOCAL, synthetic data, synthetic signature
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 |
| `scripts/test-integration.js` | PASS 425/0, 38/0, 25/0 (sys02-document-identity 15/15: FIX 01 stale editors, 4 concurrent rounds, new-business version 0; FIX 02 consent set, DB trigger, issue-vs-revocation ordering both ways; FIX 04 guard independent of the deleting role's document visibility) |
| `scripts/migration-065-upgrade-test.js` (FF_064_RELEASE_DIR = 1c62b23) | PASS: only 065 applied; documents/events/issuer/logo/branding unchanged; legacy PDFs render; rollback refused after a 065 document; verified backup + restore |
| `scripts/browser-sys02-px-test.js` | PASS 187/187 (181 kept + FIX 01/02/03 checks, 390/1440) |
| browser, scheduling, m02–m05, public-beta, sys01 52/52, sys02 66/66, auth-motion 50/50, r2 45/45, r3, closure, final, release-update | PASS |
CI run 48041027246 (b56aedf): success (all steps, incl. 064→065 upgrade proof).
## FF-SYS02-CLAUDE-TAKEOVER-001 (2026-12-08) | Claude Code | LOCAL, synthetic data
| Command | Result |
|---|---|
| `npm test` | PASS 50/50 |
| `scripts/test-integration.js` | PASS 425/0, 38/0, 25/0; new forced-interleaving first-save regression FAILS on the previous finance PUT (2 failures) and PASSES on the fix; print PDF: other tenant 404, technician 403, audited |
| `scripts/migration-065-upgrade-test.js` | PASS incl. 1c62b23 code (fresh process) on the 065 schema |
| browser sys02-px 187/187, sys02 66/66, m03 | PASS |
## FF-SYS02-PRODUCTION-RELEASE (2026-12-08) | Claude Code | PRODUCTION app.findfix.net, synthetic Public Beta data only
| Gate | Result |
|---|---|
| CI release 27dda30 | run 48048517502 success 37/37 (application 24ae594: run 48045872391) |
| Preflight 5.1 (read-only session) | PASS P0–P7: cluster findfix_core, DB findfix_staging_beta, 64 migrations, no 065 row, 001–064 checksums = release files, 065 file sha256 = approved, release tree clean, live 1c62b23 |
| Freeze + backup + rehearsal | app/tunnel/timers stopped, 0 connections; backup sha256 = manifest, verified restore; separate-database rehearsal 190 tables, 0 mismatches |
| Migration | exactly "Applied 065_document_identity.sql"; recorded checksum = approved; asset_on_issued_document owner findfix_authz; 4 tenant_assets policies; trigger present; sign_documents all false |
| Integrity | counts unchanged (users 36, tenants 19, memberships 30, jobs 1, documents 2, payments 2, …); documents content hash unchanged; RLS policies of existing tables unchanged |
| Local smoke (tunnel stopped) | 27/27: build, assets, 401 on new routes, two synthetic owners (profile, signatory, finance version, preview PDF, isolation) |
| Reopen | units active, external build_sha 27dda30, /settings.js /finance.js 200, preview 401 unauthenticated, 0 app errors, 0 restarts; CWF/AEON unchanged |
