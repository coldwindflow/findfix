# Evidence
Record task, commit, environment, command, result, evidence and reviewer.
Founder accepted FF-001/FF-002 within the recorded scope in the 2026-11-26 handoff instruction; their historical commands/results below are retained, not rerun.

## M01 / FF-003–006 local checkpoint — 2026-11-26 | independent reviewer: pending
Environment: Node 22.23.5 (workspace-local runtime), PostgreSQL 18.3 isolated loopback cluster 55432, synthetic fixtures; application uses non-superuser/non-bypassrls `findfix_app`. Local `.env` and cluster excluded from Git. No CWF writes or external integrations.
- `node --env-file=.env scripts/migrate.js` + `scripts/grant-app.js`: PASS, migrations 001–003; explicit migration checksums and least-privilege runtime grants.
- `node --test test/*.test.js`: PASS 5/5 (config; CWF-derived duration/interval/cap/ranking behaviors).
- `node --env-file=.env --test --test-concurrency=1 test/integration/*.test.js`: PASS 7/7 including subtests. Actual PostgreSQL/API: sessions, CSRF/origin, role spoofing, membership revocation, session expiry, tenant/customer boundaries, RLS denial, immutable audit; rollback; concurrent idempotency; OWN/MARKETPLACE/REFERRAL collision and exclusion constraint; capacity/locked days; snapshots; assigned-tech lifecycle/photo evidence; explicit customer quote/completion approval; urgent duplicate/accept/cancel races, partial/all decline, expiry/fallback; tenant export.
- Initial workflow run: FAIL because exclusion-constraint test inserted an existing allocation primary key (23505 before 23P01). Corrected test to move the existing allocation into an occupied interval; same exclusion assertion now PASS. No production behavior or assertion weakened.
- Local DB bootstrap initially waited for the Windows process tree instead of launcher; fixed to wait on launcher only. Stopped only the new FindFix cluster and preserved initial empty cluster in ignored `.local/postgres-initial`; successful cluster recreated. No existing database touched.
- `npm install` dependency audit: 0 reported vulnerabilities at install. Browser, restore and independent review still pending. This is a ported behavior subset, NOT a claim that all 45 CWF files/652 cases have been ported or that full CWF parity is achieved.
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
