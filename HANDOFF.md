# Handoff
Current: FF-002 done. Baseline = CWF main @ ab78cae (booking/dispatch engine identical to production/home-server). Pending upstream delta: fix/customer-app-booking-completion @ 5bc96d9 (unmerged).
Reference clone C:\Projects\cwf-reference-readonly (read-only, push disabled). Run copy C:\Projects\cwf-baseline-run (node_modules installed; LF checkout; no remote). Throwaway PG cluster removed. To rerun: start a fresh cluster on 5433 and follow TEST_EVIDENCE.md.
Escalate: CWF anonymous job assign/status/dispatch/delete (CONFIRMED locally; see docs/CWF_REUSE_ASSESSMENT.md Risk 1).
2026-11-26: Founder authorized Local Milestone 01 phases A–G in the Codex conversation (DECISIONS.md M01-LOCAL). FF-001/FF-002 accepted in their recorded scope, no repeat audit. Local implementation now authorized; business validation remains pending; deployment remains prohibited.
Current implementation: local application, signed identity/tenant RLS, shared-person calendar, business modules, connected admin/customer/technician UI and verification implemented on milestone/01-local. Earlier commits: ffbdfd8 authorization, 12c0af0 foundation/core. See latest Git checkpoint for subsequent implementation. No pre-existing application or Git repository was present; pre-existing untracked `.claude/` remains untouched.

Runtime: `.local/runtime/node_modules/node/bin/node.exe` = 22.23.5. FindFix-only PostgreSQL 18.3 cluster `.local/postgres` on 127.0.0.1:55432; `.env` has local credentials/signing key (do not print). `scripts/dev.ps1` starts the app at 127.0.0.1:3210. Tests require this HTTP port free and create/drop only their own uniquely named synthetic databases; cluster stays running. Apply migrations then `scripts/grant-app.js`; never use migration credentials for the web app.

Current local checkpoint after 95f7b29 (latest milestone/01-local commit). Unit 5/5, integration 20/20 and both browser journeys PASS on real synthetic PostgreSQL, including alternative-time approval, draft recovery and lost-response replay. Applied migrations through 014 and runtime grants to findfix_local. Source and results are in TEST_EVIDENCE.md. The six desktop/mobile screenshots are in docs/evidence/m01.

FF-004 manifest recovered from the original Claude runner result. docs/FF004_REGRESSION_MAP.md maps all 45 files and 652 historical passes to local coverage or a difference. The 2026-11-27 delivery adds synthetic pin resolution, split-day windows and editable technician eligibility. Device GPS capture, short-code tracking and complete case-for-case CWF UI equivalence remain outside the verified result. No repeat CWF run.

Acceptance still needs an independent security, isolation, calendar and migration review of the latest commit. Founder designated Claude Code to conduct that independent review later on 2026-11-27. Remote CI NOT RUN. Local engineering authorization and the Founder decision about alternative times are in DECISIONS.md. G0/G1 business validation remains unverified.

Delivery 2026-11-27 on milestone/01-local. Review the latest branch commit and its parent 57eca8b together with the earlier implementation checkpoints. Local implementation and verification complete for handoff. Latest tests are 5/5 unit, 22/22 integration and both Chromium journeys PASS. Test evidence records the precise scope. Migrations 001?016 applied to findfix_local. The local server started in a foreground terminal on loopback port 3210 and returned health ok. Stop that listener before running the test harness on this machine.

Claude Code review requested later by the Founder. Inspect authenticated context and lock order, definer search paths, tenant and identity grants, urgent proposal races, global person exclusion, geographic region RLS and safe day edits. Use the manifest to assess source-specific recovery/UI differences. No FF-001/002 audit rerun needed.


## M01-R1 Phase A handoff (Claude Code → Codex independent review), 2026-11-27
Ownership of Phase A transferred from Codex to Claude Code. Codex's uncommitted work was preserved verbatim as 5dac0fb before any change. Claude Code commits: e8647f3 (interval-based `fits()` + batched `prepare()`), e1d9401 (UI fixes, policy API/integration tests, browser workflow), followed by the docs checkpoint. Migration 017 has not been applied to `findfix_local`. Compatibility was verified on a disposable restore of it; apply with `scripts/migrate.js` + `scripts/grant-app.js` before running the dev server. The dev server on 3210 was stopped when the Codex process tree was terminated on 2026-11-27; restart it with `scripts/dev.ps1`.
Review focus for Codex: `server/scheduling/policy.js` semantics (hard date rules vs overnight spill, technician fallback, OT conditions, approval-days), `core.prepare()` batching vs the previous per-slot queries (ignoreJob, ±2-day busy window, ranking + fee order), `settings.js` preview/receipt/save race with bookings, migration 017 RLS, and `hours.js` UX. Claude Code has not independently verified its own implementation.


## DOC-002 V3.4 reconciliation (2026-11-27)
- Starting point: `milestone/01-local` at 0bd8cd7, a checkpoint that closed M01-R1 phase 3 before any doc change.
- DOC-002 had never been performed in this repo. The V3.4 kit was inspected in a scratch folder outside the repo; nothing was extracted over the live tree.
- Planning files took the V3.4 versions; live status files received deltas only. See TASKS.md (DOC-002, DOC-002-F1).
- Open conflict: implementation source REFERRAL vs the canonical JOB_EXCHANGE/FINDFIX_MANAGED (DOC-002-F1).
- Next: resume the M01-R1 remediation phases. V3.4 features are not authorized for build by this update.


## M01-R1 remediation handoff (Claude Code → Codex independent review), 2026-11-27
- **State:** `milestone/01-local`. Codex was idle when work resumed (CPU 0, no writes) and the tree was clean.
- **Local runtime:** findfix_local was backed up and verified, then migrated to 019 with grants applied. The app runs on 127.0.0.1:3210, started from this session (`.local/app-3210.log`). Stop it before running the test harness, which binds the same port from `.env`.
- **Review in separate commits:**

| Commit | What to check |
|---|---|
| d5f80f0 | Throttle and heavy gate placement vs pool exhaustion |
| ee0f438 | Migration 018 definer functions, the grace window, rotation ordering and backup key exclusion. **Security-sensitive.** |
| 280282a | Deactivation lock and race |
| c834db5 + ea21c06 | Quote validation and fee arithmetic; the workflow test was restructured, not weakened |
| 0bd8cd7 | Responsive CSS |
| fef5920 | Browser test configuration |
| 224c212 | DOC-002 (docs only) |

- **Plus:** Phase A (e8647f3, e1d9401) and DOC-002-F1 (REFERRAL vs the canonical intake channels).
- **Tests to rerun:** `npm test`, `node --env-file=.env scripts/test-integration.js`, `scripts/browser-test.js` and `scripts/browser-scheduling-test.js` with FF_EVIDENCE_DIR/FF_FAILURE_DIR set, and `C:\Projects\FindFix-Review-Evidence\probes\review-probe.js`.


## M02 handoff (Claude Code, 2026-11-28)
- **State:** branch milestone/02-business-operations (worktree C:\Projects\FindFix-M02). milestone/01-local is untouched at f9478f4 for REVIEW-002. A clean CI worktree C:\Projects\FindFix-M02-ci runs regressions on port 3221 (ci.sh / ci-full.sh are local helpers, not committed).
- **Local runtime:** dev database findfix_m02 (own signing and tracking keys in the ignored .env, port 3220). The M01 app on 3210 is unrelated.
- **Resume:** run npm run test:integration, npm test, npm run test:browser, test:browser:scheduling and test:browser:m02 (set FF_EVIDENCE_DIR/FF_FAILURE_DIR). scripts/test-files.js runs selected integration files on a disposable database.
- **Review these commits independently (highest risk first):** 022 (token model, definer projection), 023 and 024 (money, immutability, concurrency), 021 (RLS, worker scope in authenticated_tenant), 020 (migration and channel gate), 025/026 (RLS, schedule guard flag), notify/index.js planner inside audit().
- **If REVIEW-002 reports defects affecting these areas,** merge the verified fixes before dependent acceptance.
- **Next recommended milestone:** M03 - external channel adapter behind the existing boundary (needs provider/legal approval), server-side PDF, credit notes and VAT-exclusive option after accounting review, production-like deployment rehearsal and remote CI.

## M03 handoff (Claude Code, 2026-11-28)
- **State:** branch milestone/03-commercial-saas (worktree C:\Projects\FindFix-M03, dev database findfix_m03, port per .env). M01 f9478f4 (REVIEW-002 pending Codex) and M02 078d34a (review mandatory) are untouched. CI worktree C:\Projects\FindFix-M02-ci (port 3221) runs clean-checkout regressions; ci.sh/ci-full.sh are local helpers, not committed.
- **Resume:** npm test; npm run test:integration; npm run test:browser, test:browser:scheduling, test:browser:m02, test:browser:m03 (set FF_EVIDENCE_DIR/FF_FAILURE_DIR). scripts/test-files.js runs selected integration files on a disposable database.
- **Platform admin bootstrap (local only):** insert a registered user into platform_admins (see test/integration/subscription-platform.test.js); sign in at /platform.html. There is no default platform account.
- **Review commits independently (highest risk first):** the list in TASKS.md (028, 031, 029, 027/023, 030).
- **Known application-level (not RLS-hard) invariants:** app.schedule_event (M02); app.stock_fn (stock writes only through stock_apply; direct writes are rejected by triggers and revokes, but a superuser session can set the flag).
- **Next eligible milestone:** after independent review of M02 and M03 and the Founder decisions in DECISIONS.md: external channel adapters (provider/PDPA approval), tax-document go-live review, custom domains, remote CI and deployment rehearsal.

## M04 handoff (Claude Code, 2026-11-29)
- **State:** branch milestone/04-service-network (worktree C:\Projects\FindFix-M04, dev database findfix_m04, port 3240). M01/M02/M03 checkpoints untouched. node_modules in the worktree is a junction to FindFix-M03.
- **Resume:** npm test; npm run test:integration; npm run test:browser, test:browser:scheduling, test:browser:m02, test:browser:m03, test:browser:m04 (set FF_EVIDENCE_DIR/FF_FAILURE_DIR). scripts/test-files.js runs selected integration files on a disposable database.
- **Switches (owner only, never via API):** UPDATE platform_settings SET value='true' WHERE key='network_active' (and synthetic_verification_allowed for synthetic verification in tests). Tenant channels are enabled only by inserting into tenant_channels as the migration owner. Production must leave synthetic_verification_allowed false.
- **Surfaces:** /portal.html (independent providers and consumers, network session, no tenant), /platform.html (new tabs: plan requests, providers, managed, network claims, privacy), tenant app menus: b2b, workforce, claims, network.
- **Trust boundary:** protected writes (stock, schedule events, network tables) require a signed context event (server/security-context.js withEvent); plain GUC flags no longer authorise anything.
- **Next eligible milestone:** after independent review of M02, M03 and M04 and the Founder decisions in DECISIONS.md: external channel adapters, real verification process, representative portal, expiry worker, tax-document go-live review, remote CI and deployment rehearsal.

DOC-003 (2026-11-29): V3.5 reconciled in documentation only on milestone/05-product-completion; see TASKS.md. Resume point: M05 phases A-G are committed (61c5983, 2802608, 0b153f1, d5d6d69, 4e2df94, 5d94e9d; migrations 043-046 with rollback scripts); next is M05 H (CWF-pilot import tooling: synthetic CWF-shaped fixtures only, preview/mapping/validation/duplicate detection/dry-run/reconciliation/idempotent import/rollback, tenant export; service catalog and booking-duration rules are not imported; no prepaid balances; open CWF jobs are not imported), then I (readiness, backup/restore and rollback rehearsal, local load tests) and J (final regression, 15 workflows, evidence). Local dev DB findfix_m05 on 127.0.0.1:55432, port 3250 for M05 tests; scripts/browser-m05-test.js writes screenshots to docs/evidence/m05. Missing input: the V3.5 control-kit archive; diff it against the overlay V3.5 sections when supplied. Do not start M06 without Founder authorization.

M05 FINAL CHECKPOINT (2026-11-29): milestone/05-product-completion complete locally. Resume = independent review of migrations 043-047 and the M05 areas in DECISIONS.md, then Founder decisions there. Local DB findfix_m05 (127.0.0.1:55432) has migrations through 047 applied; port 3250 for tests. Commands: npm run preflight | backup | rehearse | load | test:browser:m05; scripts/test-files.js <file> runs one integration file on a disposable DB; scripts/test-integration.js runs all serially on one shared DB (assertions must be tenant-scoped: other tests leave due notifications). Runbook: docs/OPERATIONS_RUNBOOK.md. Do not start M06 or any V3.5 build slice without Founder authorization (see DOC-003 next eligible work in TASKS.md).

M06 FINAL CHECKPOINT (2026-11-29): milestone/06-network-acquisition complete locally. DB findfix_m06 on 127.0.0.1:55432 (migrations through 051), port 3260. New commands: npm run test:browser:m06; scripts run on node 22 at .local/runtime. Owner-only switches (SQL by the database owner only, never an API): waitlist_collection_active, founding_applications_open, public_directory_active, policy_governance_active, real_billing_enabled (all false by default). Scopes (platform_admin_scopes): WAITLIST_ADMIN, FOUNDING_ADMIN, VERIFICATION_ADMIN (reserved), MODERATION_ADMIN, MONETIZATION_EDIT/APPROVE/ACTIVATE, ADMIN_SCOPES. First scope grants are inserted by the database owner. Public pages: /join.html (landing, waitlist, directory); /sw.js + /manifest.webmanifest. Resume = independent review of migrations 048-051 and the areas in DECISIONS.md, Founder decisions, then diff the V3.5 kit when supplied. Do not enable any switch outside an approved environment.

M07 FINAL CHECKPOINT (2026-11-29): milestone/07-release-hardening complete locally. Worktree C:\Projects\FindFix-M07, DB findfix_m07 on 127.0.0.1:55432 (migrations through 052). New commands: npm run test:browser:m07 | load:m07; scripts/lib/browser-audit.js is the shared structural + WCAG contrast audit. Owner-only switches unchanged (waitlist_collection_active, founding_applications_open, public_directory_active, policy_governance_active, real_billing_enabled; all false). N0 activation (NOT performed): see RELEASE_GATES.md. Do not run two verification matrices at once (shared test port 3270 and shared database; stale findfix_test_* databases make recovery.test.js fail). Resume = independent review of the areas in DECISIONS.md (M07), then Founder decisions.

## FINDFIX-SEC-001 takeover checkpoint

Local remediation began at fa02f05 on fix/independent-review-remediation. Migration 053 and application changes span N0, privileged operations, identity erasure, key rotation, tracking, webhook trust, policy approval and static shell caching. Acceptance requires another reviewer. Evidence is under C:/Projects/FindFix-Review-Evidence/SEC-001. All external gates remain closed.

## FINDFIX-SEC-001 reviewer handoff, 2026-11-30

Final implementation `5e366e5`. Code and test checkpoint `bc0fd66`. Migration 053 includes a rollback for schema rehearsal. Legacy credential revocations, erasure cleanup and withdrawal of unsupported verification claims intentionally survive rollback. Restore old backups into isolation, apply the repaired schema and recheck revoked links before serving requests. Reapplication of pre-053 authorization functions requires the environment to remain isolated.

Source and runtime evidence, original finding IDs and distinct release gates are in [the SEC-001 report](docs/SEC001_REMEDIATION.md). Preserve the REVIEW-002 originals. The next approval belongs to the designated separate reviewer. No external gate was activated. Historic entries about missing V3.5 kit or absent dispatch load measurements describe their checkpoint date.

UI-001 (2026-11-30): design system v2 is the single visual layer (public/styles.css, bottom block). Resume: worktree C:\Projects\FindFix-UI, branch feat/master-ui-transformation; .env uses DB findfix_ui, port 3280 (tests: set PORT=3281 APP_ORIGIN=http://127.0.0.1:3281, FF_EVIDENCE_DIR=.local/ev). Remaining screens and statuses: docs/UI_SCREEN_INVENTORY.md (DS rows are the next work, one product at a time: Business lists/calendar/CRM/catalog/team/inventory/settings, Flash Job Exchange, join.html, auth onboarding). Run npm run test:browser:ui001 for the acceptance journey. Synthetic accounts for local viewing are created by the .local seed scripts (not committed); create your own with POST /api/register. Founder visual acceptance PENDING.

UI-001 follow-up (2026-12-01): mobile shell = top bar + bottom tab bar for all roles (public/app.js `pinnedKeys`, `moreSheet`, `accountSheet`; CSS block "DESIGN SYSTEM v3"). Tests navigate through scripts/lib/nav.js `go()` (handles the "เพิ่มเติม" sheet). Login: server/auth.js /api/login, business code optional; test/integration/login-email-only.test.js. Social sign-in is not implemented (see TASKS.md). Authentication change needs independent review before any release. Dev server restarted on 3280 (DB findfix_ui). New screenshots: docs/evidence/ui-001/v3/ and refreshed product folders.

UI-001-R3 (2026-12-01): shared kit public/kit.js (chips, tabs with remembered selection, list-detail, agenda card, regroup = progressive disclosure over existing cards). Calendar in public/scheduler.js (dispatchBoard shared with dashboard), customer workspace in public/crm.js. Tests navigate through scripts/lib/nav.js `go()` and open tabs explicitly (tab names are real UI labels). New journey scripts/browser-r3-test.js (npm run test:browser:r3; 27 screens, audit + 5 widths each; evidence docs/evidence/ui-001/r3/). Remaining: page-level redesign of the DESIGN SYSTEM ONLY rows in docs/UI_SCREEN_INVENTORY.md, website beyond checkpoint, social sign-in (needs approval), real-device and screen-reader testing, independent review of authentication changes.

UI-001-R4 (2026-12-01): Marketplace lives in public/customerhome.js (home, provider profile, bookingCard shared with the customer jobs list in jobs.js); the date strip in booking.js step 2 drives the existing date field. Evidence: docs/evidence/ui-001/r4/ (28 journey screens run against the final code, plus Marketplace, public and partner shots). Tests changed only to follow moved markup (.mk-hero, .mk-service, .bk-list, tab clicks). Remaining: rows marked PARTIAL, DESIGN SYSTEM ONLY or UNTOUCHED in docs/UI_SCREEN_INVENTORY.md; service photos, provider search, ratings and favourites need backend features first.

MP-001 (2026-12-01): new files public/marketplace.html, public/marketplace.js, public/category-art.js, scripts/lib/mp-fixture.js (synthetic fixture: opens the network and directory switches on a TEST database only, like test/integration/public-profiles.test.js), scripts/browser-mp001-test.js (npm run test:browser:mp001). The local dev database findfix_ui was seeded with the synthetic marketplace (5 fictional providers, one unpublished draft) via .local/seed-mp-dev.js: preview at http://127.0.0.1:3280/marketplace.html. Never run the fixture against a real database. Remaining work needs backend decisions: structured request fields, cross-provider availability, targeted requests, favourites.

MP-002 (2026-12-01): backend in server/marketplace.js and migrations/054_marketplace_services.sql (rollback in migrations/rollback). Tests: test/isolated/marketplace-instant.test.js (publication, gates, price/duration integrity, sequential and concurrent collisions, idempotency, attribution, isolation, customer lifecycle, favourites) and scripts/browser-mp001-test.js (UI journey). Fixture: scripts/lib/mp-fixture.js (synthetic; opens switches on a TEST database only). Set MP_DEBUG=1 to log server-side errors of the instant booking path. To preview locally: apply migration 054 to the dev database, restart the server, run .local/seed-mp-dev.js, publish a service in the Business app (Marketplace tab) and open the provider's MARKETPLACE channel as the owner of the synthetic database. Review scope: see UI_SCREEN_INVENTORY.md MP-002.

MP-003 (2026-12-01): backend in server/marketplace.js (configuration, comparison, reviews, bridge), server/network.js (structured requests), migrations/055_marketplace_completion.sql (+rollback), UI in public/marketplace-ext.js (+ marketplace.js, workspace.js, network.js). Tests: test/isolated/marketplace-lifecycle.test.js and marketplace-instant.test.js (each on its own database; scripts/test-integration.js runs the shared suite first, then test/isolated), scripts/browser-mp003-test.js. Fixture option second:true adds a second business provider. Local preview: node --env-file=.env .local/seed-mp3-dev.js against the dev server on 3280 (dev database findfix_ui only; hides the earlier demo profiles, does not delete). To show published review text locally the owner switch review_text_public_active must be set to true on that database. Comparison groups are created with the owner role (INSERT INTO service_comparison_groups).
