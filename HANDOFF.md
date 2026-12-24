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

UAT-001 (2026-12-01): run `npm run uat:setup` (creates findfix_uat next to findfix_ui, never drops anything), `npm run uat:seed` (once; refuses a non-empty database; writes acceptance/accounts.json), then `npm run uat:start` (application http://127.0.0.1:3285 on findfix_uat and the center http://127.0.0.1:3290). `npm run uat:flash` creates a fresh urgent job (offers last 5 minutes). `npm run uat:gallery` rebuilds acceptance/gallery.json from docs/evidence/ui-001/r4 (reads files, takes no screenshots). Authentication is the real login with the synthetic password documented on the center. The preview on 3280 (database findfix_ui, MP-003 demo data) is unchanged and still runs. Completed demo jobs are booked on future days, taken through the real lifecycle on the harness domain clock, then moved into the past with owner-role SQL (the API refuses past dates; fixture precedent). Reset only the acceptance database: drop findfix_uat manually, then setup and seed again.

N0-CORE-001 (2026-12-01): work is on branch feat/n0-core-001 (worktree FindFix-UI). Run the edge with `npm run n0:start` (env in docs/N0_PREREGISTRATION.md section 2); the full application stays internal. Local synthetic run: NODE_ENV=development N0_PUBLIC_ORIGIN=http://127.0.0.1:<port> N0_LISTEN_PORT=<port> FINDFIX_OTP_SANDBOX_FILE=.local/otp.jsonl (codes go to the file; refused in production). `npm run n0:readiness` reports technical PASS/FAIL and lists approval items. Migration 056 was applied to findfix_ui and findfix_uat (additive). The 3280 and 3285/3290 servers still run the previous code until restarted. Test files: test/isolated/n0-edge.test.js (own database, run by scripts/test-integration.js after the shared suite: it activates notices and opens the collection switch, which would pollute the shared database) and test/n0-config.test.js. ACCEPTANCE-001 is paused: .local/uat-crawl.js is the exploratory crawl to resume with (needs the acceptance app on 3285).

ACCEPTANCE-001 (2026-12-01): UI only (public/finance.js, crm.js, inventory.js, network.js, claims.js, growth.js, kit.js, b2b.js, thai.js, styles.css). New journey: scripts/browser-acc001-test.js (writes screenshots to FF_EVIDENCE_DIR, committed under docs/evidence/ui-001/acc001). The 3280 preview and the 3285 acceptance app serve public/ from this worktree, so they show the new screens without a restart (their server code is older; restart them to pick up N0 and 056 server changes). Exploratory helpers (not committed): .local/uat-crawl.js (slow: run per role in the background), probe-small.js, plat-probe.js.

RC-001 (2026-12-02): review the tag rc-001 (git checkout rc-001), read docs/RC001_REVIEW_HANDOFF.md first. Restart previews with: node --env-file=.env server/main.js (PORT=3280 APP_ORIGIN=http://127.0.0.1:3280) and node --env-file=.env scripts/uat-start.js (3285 + 3290). Back up before any restart: node --env-file=.env scripts/backup.js --out=.local/backups/<name> (stop the servers first, otherwise the worker changes the source during the backup and the script refuses).

HQ-CONNECT-001: read docs/HQ_INDEX.md first. Publication is waiting for (1) the Founder creating the empty PRIVATE repo coldwindflow/findfix (or authorizing a CLI login), (2) confirmation of the push scope and commit-author e-mail in docs/STAGING_READINESS.md §A. The existing cloudflared tunnel on this computer belongs to CWF: do not reuse it for FindFix staging.

M08 (2026-12-02): read docs/M08_COMPLETION.md first. Resume in C:\Projects\FindFix-M08 (.env = findfix_m08, PORT 3300). New files:
- server: config.js staging mode and sessionCookie; jobs.js record_arrival and record_acceptance, customer_app_account; cdp.js import; costs.js payees and 404; warranty.js 404.
- public/history.js; migrations 057 (+ rollback).
- tests: test/integration/m08-*.test.js, test/isolated/m08-staging.test.js, scripts/browser-m08-test.js.
- uat-setup, uat-seed and uat-start accept UAT_DB_NAME=findfix_uat_* (the default stays findfix_uat).
Reviewer focus: staging config and cookies, the staff-recorded confirmation rule (owner/admin/dispatcher only, customers without an app account only, evidence note enforced by the DB), and CRM import concurrency.

RC-002 (2026-12-03): read docs/RC002_RELEASE_MANIFEST.md, then docs/STAGING_INSTALL.md. Staging lives in C:\Projects\FindFix-RC2. Secrets are in .env.staging and .local/staging (owner-only, ignored by git, never print them). Restart after a reboot: npm run staging:pg-start, then npm run staging:start, then npm run staging:tunnel (once the token file exists). Development stopped at the RC; the next step is the Founder's Cloudflare setup, then UAT.

SERVER-DEPLOYMENT-001 (2026-12-05): FindFix runs on the Founder's server (Hyper-V VM findfix-server, Tailscale 100.108.136.27) as Public Beta (browse-only) at https://app.findfix.net, release 5c0db53.
- SSH: `findfixops@100.108.136.27` with the deploy key, strict host key checking (fingerprint verified on the Hyper-V console). Never touch CWF (/opt/cwf-*), AEON, the server manager (findfixmgr) or the existing `cloudflared.service`.
- Layout: code `/opt/findfix-core-uat/releases/<sha>` + `current`; Node `/opt/findfix-core-uat/runtime/node`; config/secrets `/etc/findfix-core-uat` (root only; runtime.env readable by findfix-core; never print); PostgreSQL 18 cluster `findfix_core` 127.0.0.1:5440 (DBs `findfix_staging_beta` live, `findfix_staging` = previous UAT); app 127.0.0.1:3400; backups `/backup/findfix-core-uat`.
- Units (slice `findfix-core-uat.slice`, 6 GiB): findfix-core-uat (app+worker, 3G), postgresql@18-findfix_core (2G), findfix-core-uat-tunnel (Cloudflare tunnel findfix-core-uat, 128M), -backup.timer (03:30), -health.timer (2 min). Accounts: findfix-core (runtime, no sudo/docker), findfix-backup, findfix-deploy (exact sudo commands only).
- Mode switch / rollback: `sudo /opt/findfix-core-uat/bin/mode.sh uat|beta` (copies *.uat.env / *.beta.env, restarts the app); code rollback: point `current` at the previous release and restart. Cloudflare rollback (Founder's browser agent): Access application "FindFix Core UAT" back to the whole hostname.
- Credentials: `/etc/findfix-core-uat/beta-credentials.txt` (platform admin, approver, two trial businesses) and `uat-credentials.txt` (UAT accounts), root 600.
- Run remote scripts as files (scp, then `sudo bash file </dev/null`); `bash -s` lets apt/pg tools swallow the script. Never run two local test suites at once (same port).
- Next: real-data approval package (see RELEASE_GATES.md "Public Beta"), then open sign-up.

FULL-BETA-001 (2026-12-05): release 6d79770 live; Founder-led UAT has started. Do not develop further unless the Founder reports a defect; fix one system at a time, each as an HQ-accepted candidate. Test sign-up window: `sudo /opt/findfix-core-uat/bin/signup.sh open 2|close|status` (auto-closes). Credentials: `/etc/findfix-core-uat/beta-credentials.txt` (root 600).

## SYS-01 closed / SYS-02 next (2026-12-06)
Live: app.findfix.net = 72da3aa (Public Beta, findfix_staging_beta; UAT DB findfix_staging kept for rollback). SYS-01 CLOSED by Founder acceptance (R3). Deferred backlog in TASKS.md stays deferred (FF-003/004/005, promotion display on plan cards, profile/account settings items). Do not add SYS-01 features or UI changes without a real defect.
Next: SYS-02 Business Settings. The inventory of existing screens/functions was sent to the Founder; do NOT develop until the Founder reports UAT results.

## FINDFIX-UAT-02-FIX-R3

Candidate branch `fix/founder-uat-02-r3` from `0bbb6d8`. Runtime logic remains on the existing booking and scheduling paths. Area saves add merge semantics while preserving the previous replacement contract and zone references. GPS stays on-device because the area master has centroids and no approved boundary dataset or storage authorization. The closed storefront uses the existing settings interface and explains how to open it. A private renderer and expanded storefront profile (cover, profile image, services, portfolio, reviews and customer-facing preview) remain in the backlog. No schema migration.

## FINDFIX-SYS02-FINAL-PATCH

Base `5dd3b22`. Standard CI and isolated Public Synthetic Beta tests cover the three fixes and onboarding steps 4–6. The Beta Guard exception is exact route, POST, top-level string and lowercase SHA-256 format. Scheduling still rejects mismatched receipt, policy/version and unauthorized roles. The area review sends expected row versions, or null for absent rows, to the existing merge API. Its calendar lock rejects any stale selected row before writes. No migration. Do not deploy without separate authorization. After deployment, Browser AI needs only the A/B/C public smoke checks. Founder acceptance stays focused on the real iPhone experience.

## FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 (2026-12-07)
Worktree C:/Projects/FindFix-SYS02PX, branch feat/sys02-product-experience (base fcd40a6), six WP commits plus docs. Not deployed; live stays 0bbb6d8. No migration.
New:
- server/dashboard.js (GET /api/dashboard/money);
- server/service-area-groups.js (GET /api/service-areas/plan);
- PAGE_FEATURES in /api/entitlements;
- public/command-center.js, public/plan-access.js and a rewritten public/business-setup.js.
Changed contract: /api/finance/summary and /export return income only without "profitability" (profit_locked: true).
Fixtures: scripts/lib/px-fixtures.js. Suites: test/commercial/sys02-px.test.js, test/sys02-px-pages.test.js, test/sys02-px-areas.test.js and scripts/browser-sys02-px-test.js (added to CI).
Evidence: docs/evidence/sys02-px/{before,after,flows}; regenerate with scripts/sys02-px-shots.js.
Before deploying (after HQ acceptance):
- the usual no-migration release runbook;
- a private tab for checks (Cloudflare asset cache).

## FINDFIX-SYS02-PX-CLOSURE (2026-12-07)
Same worktree and branch, on top of c16cd5f; not deployed.
- Contract change: /api/analytics without "profitability" returns money.profit_locked and no profit, expense, stock value or per-branch profit.
- New client helpers in public/areas.js: nearestDistricts and areaLocator (on-device only, nothing saved).
- Booking readiness in public/business-setup.js probes /api/availability for at most 7 days, only from the dashboard, cached 60 s.
- Settings no longer embeds the queue form (queueForm lives on the scheduling page only).

## FINDFIX-SYS02-PX-UAT-CLOSURE (2026-12-07)
Worktree C:/Projects/FindFix-SYS02-UAT, branch fix/sys02-px-uat-closure, from 8e7cd21. No migration.
- New module: public/unsaved.js.
  - Pages opt in with [data-guard-unsaved].
  - Sections are [data-dirty-scope], a form or a .card.
  - Controls that save at once or only browse carry [data-no-dirty].
  - A confirmed save dispatches "ff:saved" from inside its section.
- New helpers in plan-access.js: lockedPart and paidPart.
Evidence: docs/evidence/sys02-px-uat (LOCAL environment); regenerate with scripts/sys02-px-uat-shots.js.

## FINDFIX-SYS02-FOUNDER-PX-V2 (2026-12-08) — Claude Code
- Branch feat/sys02-founder-px-v2 from 1c62b23. Candidate only; nothing deployed; production DB untouched.
- Schema: migrations/065_document_identity.sql (+ rollback). Additive: finance_settings signatory columns; tenant_assets kinds SIGNATURE/SEAL with revoked_at; RLS restrictive policies (signature/seal: owner, or readers of a document that references that exact version; owner-only writes; no delete; printed logo versions kept); trigger: only the owner changes signatory columns and pointers name live versions only. Needs HQ approval before production.
- API: PUT /api/finance-settings and PUT /api/business-profile are field-owned partial updates (missing field = stored value; optional version → 409). New: PUT /api/business-profile/signatory, POST|GET|DELETE /api/business-profile/images/:kind (owner), GET /api/document-preview (finance roles, read-only).
- Behaviour change: new documents no longer fall back to the public storefront phone/address/display name for the issuer (legal name → business name). Old documents unchanged. Documents issued before 065 keep the old PDF rule (current logo, no signatory box).
- Remaining: Founder visual acceptance; HQ decision on 065 and the admin signatory permission (owner-only now).
### PX-V2-CLOSURE (2026-12-08)
- HQ: signature authority Owner only (no admin, no delegation). Founder visual set remains docs/evidence/sys02-px-v2 (466fb19).
- 065 edited before any production apply (checksum changed): asset_on_issued_document() definer function (findfix_authz, tenant-bound) for the printed-asset delete guard; trigger refuses keeping sign_documents across a change of name/title/signature/seal. A database that ran the earlier 065 text (local dev only) needs a forward fix of those objects plus the checksum update, never the rollback.
- Rollback 065: refused without override once any document carries logo/signature/seal snapshot keys. Recovery after release = forward fix; restoring the pre-deployment backup only before any 065 document exists.
- API: PUT /api/business-profile requires the tenant version and checks finance_version when sent (the UI always sends it). Signatory/image routes require "version" (finance version); permission is a separate PUT {version, sign_documents:true}. Missing issuer row = version 0.
- Issue vs image change: pg_advisory_xact_lock(hashtextextended('document-identity:'||tenant)), shared at issue, exclusive for signature/seal/logo changes.
- Print: /api/documents/:id/pdf?view=print (inline, same authorization, audited purpose=print).
### FF-SYS02-CLAUDE-TAKEOVER-001 (2026-12-08)
- Claude Code is the sole SYS02 owner (no other agent on this worktree). All commits 1c62b23..HEAD on this branch are Claude Code's.
- Fixed: PUT /api/finance-settings used SELECT ... FOR UPDATE on a possibly missing row, so a first save was neither locked nor version-checked and its upsert could erase a concurrent first save. finance.lockFinance() (moved from business-settings, shared by business profile, finance settings, signatory/images) creates/locks the row and returns the version screens saw (missing row = 0).
- Recovery for 065: docs/SYS02_DEPLOY_RECOVERY.md section 5 (pre-check no 065 row, expected checksum, smoke, restore before any 065 document, otherwise forward fix or verified code-only rollback to 1c62b23).
### FF-SYS02-PRODUCTION-RELEASE (2026-12-08) — deployed
- app.findfix.net = 27dda3060c6df798cde9cfaa0014bdcae72f8575 (application 24ae594 + runbook docs). DB findfix_staging_beta: 65 migrations, 065 checksum fec64f295c665fff9664175f5d35b8567d5fcadb06637639a4e402e0e2b6eaec, 001–064 unchanged.
- Pre-deployment backup: /backup/findfix-core-uat/db/findfix_staging_beta-2026-12-08T12-33-56-107Z.dump (sha256 0c09aca930e3e1ed…, verified restore, rehearsal identical on a separate database). No document has been issued under 065 at deployment time: Recovery A remains possible only until the first one; afterwards forward fix (runbook 5.3).
- Rollback release 1c62b23 kept in /opt/findfix-core-uat/releases (code-only rollback limitations: runbook 5.3C).

## FF-SYS03-INIT-001 (2026-12-08) — Claude Code — plan only, awaiting approval
- Do not implement before the Founder/HQ approve the SYS-03 scope. Production stays 27dda30 (Public Beta, test data only).
- Pre-registration must not use the Public Beta database: beta-guard refuses real contacts on every write, and real personal data must not mix with synthetic data. Reuse the N0 edge + dedicated database from feat/n0-trust-boundary (5d78f5f); same API contract as /join.html (3 routes).
- Founder decisions needed for SYS-03: privacy notice text (WAITLIST_PROCESSING, optional WAITLIST_MARKETING), e-mail OTP provider and cost, Turnstile keys, public host/route via Cloudflare (Founder's step), real-data approval for the N0 database only, whether the pre-registration page shows the provider directory.
- Production settings to correct before any real launch (ops change, needs approval): synthetic_verification_allowed=true (test providers shown as verified on /join.html), founding_applications_open=true while /api/public/founding reports closed.

## FF-HQ-EXECUTION-CONTROL-V4 (2026-12-08)
- Roles and cycle: AGENTS.md "Execution Protocol V4". Founder gets only a UAT ticket (URL, SHA, changes, checklist) after tests, CI, health and smoke pass.
- Current task: FF-PUBLIC-TRUST-001 (scope from HQ pending). Candidate scope proposed: public pages must not present test data as real or verified (/join.html directory, verified badge, founding state), copy consistency; no change to real-data, billing or Marketplace gates.
- UAT environment for HQ-ordered deploys is not yet designated by the Founder (app.findfix.net is Public Beta, test data only; its migrations were treated as production and Founder-authorized).

## FF-PUBLIC-TRUST-001 (2026-12-08)
- No migration. Public JSON gained two additive fields on provider cards/detail/compare rows: bookable (database eligibility, equals the old verified) and test_data. In a test-data deployment (FINDFIX_PUBLIC_BETA) verified is always false; UI gates booking on bookable, never on verified.
- Production Beta data is unchanged: the 4 fixture providers stay MANUAL_REVIEW in the database (needed for sandbox marketplace tests); only what the public is told changed. A real launch deployment (no FINDFIX_PUBLIC_BETA) shows real verification as before.
- Working tree: the main checkout C:ProjectsFindFix (milestone/01-local) has uncommitted local files and was not touched; development continues in C:ProjectsFindFix-SYS02-UAT.
- Known, not caused by this change: scripts/browser-m06-test.js (not a CI gate) already fails its accessibility audit on 1c62b23 (star glyph / locked label contrast on the founding screen).
- Final correction (HQ verdict on 7527b68): see TASKS.md. Real production cannot start today (config.js); a future real mode must call checkRealDataGate() (G1-G5). The Beta database fails it by design (example.test accounts), so it can never become the real database; start real data in a new empty database.
- Independent review request (Codex, read-only): diff range 548639a..HEAD on branch fix/public-trust-001, files server/public-trust.js, public-profiles.js, marketplace.js, acquisition.js, real-data-gate.js, public/join.js, marketplace.js. Questions: (1) any public unauthenticated route still emitting a verified claim or provider data for a synthetic deployment; (2) can bookable be forged or used to bypass provider_eligible; (3) can the real-data gate be satisfied by a synthetic database (G1-G5); (4) XSS in the new DOM code. The Claude security-review subagent found nothing at confidence >= 8 on 7527b68; that is not the Codex review and no Codex result exists yet.
N0-HARDENING-001: start with docs/N0_HARDENING.md. Local N0 cluster: .local/pg-n0 on 127.0.0.1:55433 (start: pg_ctl -D .local/pg-n0 -l .local/pg-n0.log start), secrets in ignored .env.n0, ledger in .local/n0-ledger. Commands: npm run n0:cluster (once), n0:provision, n0:admin -- <cmd> (N0_ADMIN_TOKEN required), n0:start:local; probes: node scripts/n0-isolation-probe.js .env.n0 .env. Legacy waitlist/N0-edge/M06 scenarios set N0_OTP_CONTACT_GAP_SECONDS=0 because they re-send to one contact within seconds; the cool-down itself is tested in test/isolated/n0-hardening.test.js.
N0-FINAL-REMEDIATION: docs/N0_HARDENING.md §2/§4/§9/§10 and docs/N0_PREREGISTRATION.md §12 (edge/Turnstile contract). Local: .env.n0 now has N0_ADMIN_DATABASE_URL, N0_CHECKPOINT_DIR, N0_LEDGER_KEYS; local findfix_n0 re-provisioned and ledger v2 initialised (v1 marker removed, 0 entries). New provisioning step `node --env-file=.env.n0 scripts/n0-provision.js ledger-init --confirm-new-ledger` (once; never to replace a lost ledger). N0 suites now run on the dedicated N0 cluster (test/isolated/n0-support.js) and need .env.n0.
N0-TRUST-BOUNDARY-001: docs/N0_HARDENING.md §11 first. Review report and original probes: review/ (they target the 499b92a v2 API; executable regressions: test/isolated/n0-trust-boundary.test.js + CFG14 in test/n0-config.test.js). Ledger keys are now Ed25519: .env.n0 has N0_LEDGER_SIGNING_KEYS + N0_LEDGER_VERIFY_KEYS (v2 N0_LEDGER_KEY(S) removed; old .env.n0, ledger and checkpoint kept in .local/n0-ledger-v2-retired-2026-12-02, owner-only). Local findfix_n0 (0 entries): migration n0_003 applied, re-provisioned (admin connection limit back to 4), ledger v3 initialised. CLI changes: stats is ADMIN-only; `collection on --confirm-founder-approval <decision ref>`; `erase --reason <CODE> [--case <ticket>]`; `ledger-rotate <KID>` rotates to the last key of N0_LEDGER_VERIFY_KEYS. New: `node scripts/n0-provision.js ledger-keygen <KID> --out <file>` (private seed only into the new owner-only file).

## FF-SYS03-IMPLEMENT-001 (2026-12-09) — Claude Code
- Worktree C:\Projects\FindFix-SYS03, branch feat/sys03-integration-001 (base a996d04 + merge of N0 1fcee99). Do not merge to main, do not deploy without HQ. Main checkout C:\Projects\FindFix untouched.
- N0 review notes (FF-N0-SEC-REVIEW-002, non-blocking): N-1 test gap (now closed by test/isolated/n0-db-probes.test.js); N-2 verifier request coalescing (server/n0-verifier.js `pending ||=`) can return a result older than a just-written record: fails closed and recovers, only with the 10 s caller timeout; N-3 holder of the ledger signing key can sign mk_grant (custody/WORM D14); N-4 pending privacy records make public config/signup answer 503 until `reconcile`.
- Local N0 test cluster: use a disposable PostgreSQL 18 (initdb in a scratch dir) and N0_TEST_ENV_FILE with the four synthetic URLs (owner superuser, findfix_app, findfix_n0_admin, findfix_n0_verifier) — same as CI. Browser journey: node scripts/browser-prereg-test.js (needs that env + CONTEXT_SIGNING_KEY/TRACKING_LINK_KEY).
- Runbook: docs/N0_TARGET_RUNBOOK.md; templates ops/n0/. Nothing installed anywhere.

## FF-V2-B12 (2026-12-09) — Claude Code
- Worktree C:\Projects\FindFix-V2, branch feat/v2-b12-ui-motion from fd1fa11 (SYS-03 line). Not deployed. Re-import assets with `node scripts/import-visual-assets.js [library dir]` (library: C:\Projects\FINDFIX_APP_VISUAL_ASSETS_V2, immutable).
- Campaigns appear only when the platform owner sets platform_settings.customer_home_campaigns (array of {placement, asset BN-xxx|PROMO-xxx, category taxonomy key, copy{eyebrow,headline,highlight,description,cta}}) and the business offers that category. Empty by default: the Home then shows the B03 hero with the business's own copy and no secondary banner.
- Performance (scripts/perf-customer-home.js, same synthetic data, cold cache, median of 3, 390px): baseline fd1fa11 65 requests / 1203 KB / images 213 KB / LCP 408 ms / CLS 0; V2 91 requests / 1301 KB / images 207 KB / LCP 520 ms / CLS 0. Extra requests are small inline SVG icons; the registry module adds ~62 KB uncompressed.

## Execution Control V5 — FF-V5-01 deployed (2026-12-09)
app.findfix.net = 814d8ee (branch feat/v5-01-public-entry, worktree C:ProjectsFindFix-V2); rollback release 9a2d305 (and e499bfb) kept in /opt/findfix-core-uat/releases (symlink + restart, no schema change). Code-only deploys use the B12 procedure (identical migrations, backup, switch, /api/ready, counts). Next: Founder UAT of FF-V5-01, then FF-V5-02. Parallel: FF-MOBILE-01 (branch feat/mobile-01-capacitor, worktree C:ProjectsFindFix-Mobile). The N0 UAT host stays installed and stopped.
app.findfix.net = 5f29457 (FF-MOBILE-01 web part on top of FF-V5-01; rollback 814d8ee). Mobile builds: Actions "Mobile Android build" (auto on feat/mobile-** pushes, manual for one app/white-label/Play) and "Mobile iOS build" (manual). Founder secrets list: mobile/README.md.
app.findfix.net = cc8df47 (FF-V5-02; schema 066). Rollback: releases 1f5727d / 5f29457 (code-only, 066 additive); database restore point findfix_staging_beta-2026-12-09T13-11-22-553Z.dump. Migration deploys: freeze → verified backup → restore rehearsal → migrate with tunnel stopped → smoke → reopen (stage releases with umask 022). Next: Founder UAT of FF-V5-02, then FF-V5-03 (store-confirmed booking, incl. the remaining automatic OWN customer-app confirmation).

## FF-V5-03 (2026-12-10)
Branch feat/v5-03-booking (worktree C:\Projects\FindFix-V503) on ab4810a (live cc8df47 + docs); PX stays separate on feat/px-001-customer-home until the Founder approves it, then it is integrated on top of the latest release. Open: FF-V5-03-R (multi-day/multi-visit/recurring on the request path) with acceptance criteria in TASKS.md.
## FF-V2-PX-001 / FF-V5-03 (2026-12-09)
- PX candidate on feat/px-001-customer-home (worktree C:\Projects\FindFix-PX), base cc8df47 (live). Not deployed: waits for the Founder's product-experience approval, then code-only deploy.
- FF-V5-03 checkpoint 9a0dcba on feat/v5-03-booking (worktree C:\Projects\FindFix-V503): migration 067 + request workflow, holds, owner overlap override, dispatch mode, basic branding split, self-publish; tests NOT RUN; resume there (rebase onto the PX commit when PX is accepted).

## FF-V2-PX-001 R3 (2026-12-09)
- Founder UAT R2: changes required. Fixed as one batch (see TEST_EVIDENCE): motion per B03/B04/B05/B09 (FX-008 mask no longer painted white over photographs; inline geometry reveal, photo/copy entrance, 400 ms crossfade, 6 s rotation with pause rules); stray "null" in the sign-in box; guest sign-in explained; provider profile in White Premium with service photos; Marketplace job wording.
- (Retired 2026-12-10, Founder: Live Server UAT replaces the Local Preview; scripts/preview removed in FF-V2-PX-001-R4.)
- FF-V5-03 checkpoint now f207a1e.

## FF-V2-PX-001-R4 (2026-12-10)
- Founder changed PX acceptance to Live Server UAT (direct deploy authorised). Root cause of the "old Marketplace" on the live server: release c29af29 did not contain PX (held for the earlier approval); HTML was no-store and build assets hashed, so no cache fault. PX is now merged into the V5 line (branch feat/px-001-r4 = V5-03 line + PX R3 + R4).
- Customer-only Marketplace: no shop/technician/partner/platform entries. Business entries remain, separately: shop/staff/technician sign-in /?login, shop and partner registration /join.html, partner portal /portal.html, platform /platform.html; shop customers use their shop's link or storefront.
- Open V5 work (FF-V5-03-R): Marketplace status sync on customer withdraw/expiry, multi-day, multi-visit and recurring bookings (criteria in TASKS.md).
- Release line now: feat/px-001-r4 (985bcc2) = live. FF-V5-03-R is the next task from checkpoint 985bcc2 (it needs a migration for Marketplace status sync when a customer withdraws/declines or a request expires, because the customer's tenant session cannot write the network engagement).

## FF-V5-03-R-SERIES-RELEASE-001 (2026-12-11)

Live `app.findfix.net` is `5345fb7143559c05a05c8f3bd8fd132d7abc4f4f` (CI 48781754412). Previous release `542025d2fa2ec82136e3d562c207cb6db25c90e2` is retained. Schema 070 is active. The verified pre-cutover backup is `findfix_staging_beta-2026-12-11T13-00-01-243Z.dump`. Self-service signup remains closed. An isolated operator-provisioned synthetic tenant verified per-visit services, prices and team assignments, recurring holds, and merchant confirmation on the public URL. Its test appointments were cancelled after verification. See TEST_EVIDENCE.md for checksums and results.

The scoped release covers OWN and signed-in Storefront. Marketplace Batch Booking and Single-price Multi-day Project Billing remain open. Migration 070 protects series history against schema downgrade once a series exists. After traffic reopening, follow the existing incident-backup and forward-recovery procedure.

## FF-V5-03-R-MP-SERIES-RELEASE-001 (2026-12-12 ICT)

Live `app.findfix.net` is `42b51b40243636cde9b2443eb1bce84de65f272e` (CI 48797123948), with Schema 071. Previous release `5345fb7143559c05a05c8f3bd8fd132d7abc4f4f` is retained. The verified frozen-write backup is `findfix_staging_beta-2026-12-11T18-03-46-458Z.dump`. Signup remains closed and Beta is synthetic-only. Marketplace Batch Booking is live; the public smoke released its synthetic appointments and withdrew the test listing. Single-price Multi-day Project Billing remains open pending Founder approval. After any Marketplace series exists, preserve history and recover forward with an incident backup. See TEST_EVIDENCE.md.

## FF-V5-05-BUSINESS-PX-RELEASE-001 (2026-12-12 ICT)

Live `app.findfix.net` is `19b46f82ab87b73aeffe70e0f5a00efbc0f22236` (CI 48900811516). Schema 071 is unchanged, and `42b51b40243636cde9b2443eb1bce84de65f272e` is retained for code-only recovery. The frozen-write backup is `findfix_staging_beta-2026-12-12T00-36-49-198Z.dump`, verified on a disposable restore. Public smoke passed with operator-provisioned synthetic accounts and released all test appointments. Founder UAT is next within the synthetic-only Beta. Signup stays closed. See TEST_EVIDENCE.md and RELEASE_GATES.md.

## FF-V5-04-DISPATCH-001

Branch `feat/v5-04-partner-dispatch` starts at `48303932c0c6b6c07be684b587d52f5b5f307f2f`. Forward migration 072 is for the FindFix platform-controlled award flow. The down migration refuses after a partner has been invited or a new offer has been recorded. Obtain the focused independent security and calendar review and apply release gates before delivery to the live Beta. Live stays on `19b46f8` during Founder UAT.

`FF-V5-04-DISPATCH-001-FIX` continues on this branch from `8d90f48`. When replacement search expires, Platform Console lists transferred jobs awaiting an admin decision. Closing a job ends the appointment and records the reason, preserving responsibility history. The expiry worker releases unscheduled awards once the appointment time has passed. Migration 072 was amended before its first deployment. See TEST_EVIDENCE.md for the isolated migration rehearsal and persistent-profile release check.

## FF-V5-04-DISPATCH-RELEASE-001 (2026-12-12 ICT)

Dispatch shipped as `7d9e49e232ca232352e5144d44c634a9ab7f5992` on Schema 072. The verified frozen-write backup is `findfix_staging_beta-2026-12-12T15-45-51-950Z.dump`. The previous release `19b46f8` was retained for reference and recovery planning. Controlled Synthetic Beta and closed signup remain active. Product UAT remains open. On 2026-12-13 ICT, FF-V5-04-DISPATCH-LIVE-CLOSE-001 verified partner completion, closing a transferred origin after replacement exhaustion, and worker release after a missed appointment. Synthetic access was closed and the test history retained. See TEST_EVIDENCE.md and RELEASE_GATES.md.

## FF-V5-04-CREDIT-001

Branch `feat/v5-04-merchant-credit` starts at `b9ff849`. Migration 073 starts with no merchant enrolled. Platform Admin can issue synthetic grants, correct a grant by appending a reversal, select one test funding bucket per merchant and reconcile both balances. Tenant owners and admins can read their own history. The Marketplace confirmation transaction reserves and debits the effective fee from the agreed policy snapshot once per engagement. Booking requests predating enrolment are exempt. Switching the selected bucket during enrolment preserves the original enrolment date.

HQ accepted the candidate in CI 49281608692. Real top-up, credit transfer, withdrawal, automatic bucket priority, expiration and fee refunds are closed. A used ledger blocks destructive rollback.

FF-V5-04-CREDIT-001-FIX was included in 073 before release. Synthetic writes default off. A test process or synthetic-only staging instance must opt in with `FINDFIX_SYNTHETIC_CREDIT=true`. The database owner must also attest the specific synthetic tenant in `authz.synthetic_credit_tenants` with a reason. Platform Admin cannot authorize a tenant. Revocation blocks credit writes. Admin can still stop the pilot and reconcile history. The policy window is checked at the original agreement so later plan changes and successor activations preserve its fee version.

## FF-V5-04-CREDIT-RELEASE-001

Live `app.findfix.net` runs `55b5e031e1fa6820750364a9643b7ce0089a35c3` on Schema 073. The synthetic pilot is off, both tenant authorizations are revoked and all three test tenants are closed. Preserve the ledger and recover forward. Use the verified 073 backup and check revocations before resuming service. TEST_EVIDENCE.md records the restore, credit reconciliation and a pre-existing single-booking Beta Guard rejection of a valid quote hash. The release left the guard unchanged.

## FF-V5-04-BETA-GUARD-FIX-001

Candidate `a17752a38777f4e0c0c135ec37d8df867521300a` on `fix/v5-04-beta-guard-single` from `11406e1` passed CI 49369423366 and independent review. Only canonical POST /api/consumer/instant/book gains the top-level quote scan exception. The booking handler verifies the unmodified quote under the shared calendar lock. No migration, flag change or deployment. Live still exhibits the original limitation until an approved release.

## FF-V5-05

FF-V5-05-TOOLKIT-RELEASE-001 shipped `ce30a9b39b5d1947915b12ffc840b230510a4dfd` to app.findfix.net with the guard fix and dashboard calculator. Schema 073, synthetic only, pilot and signup closed. Both test businesses are closed. See TEST_EVIDENCE.md for recovery and public verification. Next work follows the V5 queue under the Founder completion directive. Keep future candidates separate from this approval.

### FF-V5-05 / FF-V5-06 — 2026-12-16 ICT

**Live** — https://app.findfix.net runs `bb02922bb67c9d408ca1b0f9b817db0e6a6d0b68` on Schema 076. The 05:37 ICT 1033 incident is resolved. Dedicated FindFix tunnel uses HTTP/2. Do not redeploy or repeat CI.

CI 49661752750 and scoped reviews passed. The server rehearsal and frozen restore passed. Keep the original 073 recovery point and use forward recovery for new 076 history. See TEST_EVIDENCE.md.

**Partial Live acceptance** — Journeys 1 and 5 passed with synthetic accounts. The second visit in the full project was moved to the same day with buyer consent. Journey 4 passed for Free upgrade request and cancellation, Team payroll, stock, profit, CRM, warranty and cycle creation. The upgrade did not activate a paid plan. No change to billing or signup.

**Update 23 December** — The Access-dependent checks and closure are recorded below. Use the latest UAT section for outstanding prerequisites. Preserve the single-checkout exception until the approved fix passes on Live.

**เส้นทางตรวจรับบน app.findfix.net หลังปล่อยรุ่นนี้** ใช้กิจการและบัญชีสมมติที่ได้รับอนุญาตเท่านั้น

1. ร้าน Free ตั้งค่าบริการและทีม ให้ลูกค้าขอนัด ร้านยืนยัน ช่างทำงานและขออนุมัติงานเพิ่ม ลูกค้ารับงาน ตรวจใบแจ้งหนี้ ใบเสร็จ ประกัน โควตา และค่าธรรมเนียม OWN เป็นศูนย์
2. ลูกค้าค้นหาร้านใน Marketplace จองนัดเดียวและหลายครั้ง ตรวจยอดรายนัด ให้ร้านยืนยันและส่งช่าง ตรวจเอกสารและการรีวิวหลังปิดงาน
3. ร้านที่รับงานต่อไม่ได้ส่งคำขอถึง FindFix ตรวจผู้รับช่วง ปฏิทินและผู้รับผิดชอบหลังส่งมอบงาน
4. เปรียบเทียบ Free กับ Business ลองใช้สิทธิ์ทดสอบ ตรวจรายรับ ต้นทุน ค่าแรงและกำไรขั้นต้น เปิดเอกสาร ประกันและรอบบริการจากประวัติลูกค้า เมื่อลดแพ็กเกจ การเตือนแบบเสียเงินต้องหยุด
5. ให้ลูกค้าตอบรับใบเสนอราคา เจ้าของเลือกงานเดียวหลายวัน จัดสองวันแล้วตรวจว่าก่อนรับงานครบยังออกบิลไม่ได้ หลังรับครบมียอดเดียว ลองยกเลิกบางวันในโครงการอีกชุดและตกลงยอดใหม่ก่อนออกบิล

### FF-V5-06-TAKEOVER — Claude Code (2026-12-17 ICT)

**Live** — unchanged `bb02922bb67c9d408ca1b0f9b817db0e6a6d0b68`, Schema 076. Synthetic dispatch, subscription and Marketplace API evidence in TEST_EVIDENCE.md. See the 23 December handoff below for the browser exception and actual closure. Kept older 6–11 December test data, AI Browser and Founder accounts outside this release cleanup.

**Platform Admin access** — `cloudflared access login https://app.findfix.net/platform.html` opens the Founder's Access sign-in; then the documented synthetic Platform Admin. Platform login is limited to 10 per 15 minutes; batch admin operations into one session.

**23 Dec** — `cb688c1` followed by `ca52f0b` deployed on 076. Engineering handoff complete for FF-V5-06. Founder Product UAT is open.

### FF-V5-06 — ตรวจรับตามบทบาทบน [app.findfix.net](https://app.findfix.net) · 23 ธันวาคม 2569

ตรวจรุ่น `ca52f0b` ที่เมนูบัญชี ใช้ข้อมูลสมมติเท่านั้น บนเครื่องทดสอบที่ได้รับสิทธิ์ เปิด `.local/ff506-final/Founder-UAT.cmd` ใน worktree FindFix-V504-Credit แล้วเลือกบทบาทและร้าน เปิดอีกหน้าต่างเพื่อทดสอบข้ามบทบาท ออกจากระบบหลังทดสอบ บัญชี Platform ใช้ Cloudflare Access และการเข้าสู่ระบบเดิม

- เลือก 1 ร้าน Free `ff-uat-tapqhjba` หรือ 3 ร้าน Team ต้นทาง `ff-uat-tqtmxrlf` เพื่อลองงานภายในและการส่งต่อ
- เลือก 2 ร้าน Team [แอร์ทดสอบ FindFix](https://app.findfix.net/marketplace.html#/p/ff-uat-pztbtvgm) เพื่อรับงาน ใช้บทบาท 7 เป็นผู้ซื้อและ 8 เป็นช่างอิสระ นัดทดสอบวันที่ 25 ธ.ค. เวลา 09:00 น. ราคา 600 บาท ร้านยืนยันแล้ว
- สิทธิ์ทดสอบชุดนี้มีรอบถึง 30 ธ.ค. 2569 เวลา 22:02 น. โดยประมาณ ให้ปิดร้านผ่านขั้นตอนเดิมหลังตรวจงานคงค้าง เก็บประวัติไว้

| บทบาทและทางเข้า | สิ่งที่ตรวจ | ผลที่ควรเห็น |
|---|---|---|
| เจ้าของร้าน [ร้านค้า](https://app.findfix.net/?login) | เปิดบริการ สาขา เวลาและทีมของร้าน Free เทียบกับร้าน Team | รายการที่บันทึกยังอยู่เมื่อโหลดใหม่ ข้อมูลแยกกันตามร้าน |
| ผู้ดูแลร้านและผู้จัดคิว [ร้านค้า](https://app.findfix.net/?login) | ยืนยันคำขอของลูกค้า มอบหมายช่าง แล้วลองเวลาซ้ำ | เห็นคิวตรงกัน เปลี่ยนเวลาตามสิทธิ์ เห็นเฉพาะสาขาที่รับผิดชอบ |
| ช่างและลูกค้าประจำร้าน [เข้าตามบทบาท](https://app.findfix.net/?login) | ลูกค้าขอนัด ช่างรับงาน แจ้งเดินทาง ขออนุมัติงานเพิ่ม เก็บหลักฐาน ลูกค้าตรวจรับ | ช่างอนุมัติแทนไม่ได้ ลูกค้าเปิดเอกสารและประกันได้ งาน OWN ไม่มีค่าธรรมเนียม Marketplace |
| เจ้าของและบัญชี [ร้านค้า](https://app.findfix.net/?login) | เปรียบเทียบ Free กับสิทธิ์ Business ทดสอบ ตรวจต้นทุน ค่าแรง กำไรขั้นต้น เอกสารและรอบบริการ แล้วลดกลับ Free | คำขออย่างเดียวไม่ปลดสิทธิ์ หลังลดแพ็กเกจรายงานตามสิทธิ์ถูกล็อกและหยุดการเตือนแบบเสียเงิน |
| เจ้าของและลูกค้าโครงการ | อนุมัติใบเสนอราคาเดียวของร้าน จัดสองนัด รับงานครบ แล้วลองอีกชุดที่ยกเลิกบางส่วน | บิลเดียวหลังรับครบ กรณียกเลิกบางส่วนต้องตกลงยอดใหม่ก่อนออกบิล |
| ผู้ซื้อ [Marketplace](https://app.findfix.net/marketplace.html) และเจ้าของร้านพันธมิตร | หลังเปิดรายการทดสอบโดยเจ้าของร้าน ให้ลองจองนัดเดียวและสองนัด ตรวจราคารายนัด ยืนยันงาน ออกเอกสารและรีวิว | ผู้ซื้อเลือกช่างเองไม่ได้ เจ้าของร้านต้องยืนยัน รีวิวซ้ำไม่ได้ ข้อความทดสอบไม่แสดงต่อสาธารณะ |
| พันธมิตร [ช่างอิสระ](https://app.findfix.net/portal.html) หรือร้านพันธมิตร [ร้านค้า](https://app.findfix.net/?login) | หลังเปิดสิทธิ์ทดสอบตามขั้นตอน ให้ร้านต้นทางขอส่งต่อโดยมีความยินยอม พันธมิตรตอบข้อเสนอ จัดคิว ทำงาน แล้วปิดงาน | FindFix มอบหมายงาน คิวไม่ซ้อน ประวัติผู้รับผิดชอบครบ |
| [Platform Admin](https://app.findfix.net/platform.html) ผู้อนุมัติและผู้ตรวจรีวิว | ผ่าน Cloudflare Access ด้วยบัญชีที่กำหนด ตรวจร้าน อนุมัติสิทธิ์แบบ GRANT เฉพาะการทดสอบ มอบหมายงานและตรวจรีวิว | มีประวัติการตัดสินใจ ไม่มีการเรียกเงินจริง |

**เริ่มตรวจรับ** เลือก 7 จองบริการที่ร้านทดสอบ เปิดอีกหน้าต่างเลือก 1 แล้วเลือกร้าน 2 เพื่อยืนยันคำขอ กลับไปโหลดหน้าลูกค้าใหม่ สถานะต้องเปลี่ยนจาก “รอร้านยืนยัน” เป็น “ผู้ให้บริการนัดหมายแล้ว” จากนั้นตรวจตามบทบาทในตาราง

**ข้อบกพร่องที่ทราบแล้ว UAT-01** นัดเดี่ยววันที่ 26 ธ.ค. เวลา 09:00 น. ถูกยกเลิกและคืนคิวแล้ว แต่ฝั่งลูกค้ายังขึ้นว่านัดอยู่ อย่าใช้รายการนี้ทดสอบงานต่อ นัดวันที่ 25 ธ.ค. เป็นคนละรายการ

**รวมข้อเสนอแนะรอบเดียว** แจ้งบทบาท ร้านทดสอบ หน้าจอ สิ่งที่ทำ ผลที่เห็น และผลที่คาดหวัง พร้อมภาพที่ไม่มีข้อมูลจริงหรือรหัสผ่าน บันทึกเพิ่มเติมใต้ FF-PRODUCT-ALIGNMENT-CLOSURE-001 ใน TASKS.md

ผลตรวจทางเทคนิคอยู่ใน TEST_EVIDENCE.md ส่วนชุดตัดสินใจก่อนเปิดบริการอยู่ใน RELEASE_GATES.md การตรวจรับของ Founder ยังรอดำเนินการ

### FF-ASTRA-FULL-PRODUCT-UPGRADE-001 · 24 ธันวาคม 2569

รุ่นตรวจรับ `astra/full-product-upgrade` ที่ `0f666904d1f777af66201fc22331d515e1b0702c` ยังไม่ติดตั้งบน [Live](https://app.findfix.net) ใช้บัญชีสมมติและขั้นตอนตามตารางด้านบน การตรวจของ Founder ยังเปิดอยู่

FF-ASTRA-RELEASE-FIX-001 แทนที่รุ่น `3ccac4b` ที่ยังแสดงสถานะผิดหลังยกเลิกระหว่างค้นหาช่าง หน้าเว็บคงเดิม หลังอนุมัติและติดตั้งให้ตรวจนัดสมมติที่ส่งหาช่างแล้ว ทั้งแบบนัดเดียวและแบบชุด ตรวจว่านัดที่ยกเลิกคืนคิว ปิดข้อเสนอ และผู้ซื้อเห็นสถานะตรงกัน ส่วนนัดอื่นในชุดต้องคงเดิม

- เปิด `.local/astra-upgrade/FindFix-UAT.html` จากเครื่องทดสอบเพื่อเลือกบทบาทและขนาดหน้าจอ ภาพ UAT-01 ทั้งรายการและรายละเอียดใช้ข้อมูลนัดเดียวกันก่อนและหลังอัปเกรดในฐานแยก
- เจ้าของและผู้ดูแลร้านตรวจการตั้งค่า ลูกค้าที่บันทึกใหม่ ตารางนัด และผลประกอบการตามแพ็กเกจ ผู้จัดคิว ฝ่ายบัญชี ช่าง และลูกค้าตรวจเมนู ข้อมูลและการทำงานที่ได้รับสิทธิ์ พันธมิตรและผู้ดูแลแพลตฟอร์มตรวจการสลับหน้าและปุ่มลองอีกครั้ง
- หลังผ่าน Gate และได้รับอนุมัติเท่านั้น ให้เทียบนัดสมมติเดิมที่ร้านยกเลิกกับรายการจองและรายละเอียดในบัญชีผู้ซื้อ จากนั้นใช้คำขอสมมติใหม่เพื่อตรวจการยืนยัน ยกเลิก คืนคิว และประวัติ ห้ามยกเลิกนัดอื่นที่ใช้ตรวจรับอยู่
