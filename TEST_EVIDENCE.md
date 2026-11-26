# Evidence
Record task, commit, environment, command, result, evidence and reviewer.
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
