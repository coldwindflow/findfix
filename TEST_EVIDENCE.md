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
