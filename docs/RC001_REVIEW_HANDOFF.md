# FINDFIX-RC-001 — Release Candidate and independent review handoff

**Local release candidate for Founder acceptance and independent security review. It is NOT approved, NOT deployed, and was NOT reviewed independently.** All release gates (production deployment, real customer data, real payments, real OTP/external messages, public Marketplace activation, N0 collection switch) remain closed.

## 1. Identity
* Branch `release/rc-001` (worktree `C:\Projects\FindFix-UI`), created from `ec0c7d1`. Immutable reference for review: the tag `rc-001` (created on the final evidence commit; the tested **application code** is identical to it: `git diff <tested> rc-001 -- server public migrations scripts test package.json` is empty except where `TEST_EVIDENCE.md` says otherwise).
* Lineage (all ancestors, verified with `git merge-base --is-ancestor`): milestones 01–07, `fix/independent-review-remediation` (SEC-001), Marketplace MP-001/002/003, UI-001 → UI-FINAL, UAT-001, N0-CORE-001 (`9ab462f`), ACCEPTANCE-001 (`ec0c7d1`). Not merged: `feat/commercial-website`, `feat/master-ui-commercial` (website agent).
* Versions: Node 22.23.5, PostgreSQL 18.3, Playwright 1.65.1, Express 4.22.3, pg 8.23.1 (exact pins in `package-lock.json`), **56 migrations, latest `056_n0_applicant_types.sql`** (rollback files for each in `migrations/rollback/`).

## 2. Environment (local only)
| Port | Process | Database | Purpose |
|---|---|---|---|
| 3280 | `server/main.js` | `findfix_ui` | development preview (synthetic Marketplace data) |
| 3285 + 3290 | `scripts/uat-start.js` | `findfix_uat` | acceptance application + Acceptance Center (`acceptance/`) |
| 3281 | test runs | disposable `findfix_test_*` | all regression suites |
Both synthetic databases were backed up with `scripts/backup.js` before restart (verified restore into a disposable database, 189 tables, zero mismatches, no signing-key rows in the backup): `.local/backups/rc001/findfix_ui-2026-12-01T16-40-36-229Z.dump` (sha256 `9f33810f2482d81b…`), `findfix_uat-2026-12-01T16-40-45-693Z.dump` (sha256 `42fd30c980008b11…`). Migration state of both = 056 = repository. The N0 edge (`npm run n0:start`) is not part of the preview; it is exercised by tests.

## 3. Reproduce
`npm ci`; `npm test`; `npm run test:integration`; browser journeys `npm run test:browser*` (+ `scripts/browser-{m02..m07,mp001,mp003,acc001}-test.js`); `npm run load`, `npm run load:m07`; `npm run preflight`; `node scripts/backup.js`; `npm audit --omit=dev`. Acceptance data: `npm run uat:setup`, `uat:seed`, `uat:start`, `uat:flash` (accounts on the Acceptance Center, one synthetic password).

## 4. Independent review scope (nobody has reviewed these independently; the author's own checks are in `TEST_EVIDENCE.md`)
| Area | Where | Existing evidence |
|---|---|---|
| SEC-001 remediation | `docs/SEC001_REMEDIATION.md`, `server/security-context.js`, migration 053 | `test/integration/security*.test.js`, `hardening-m04`, `release-hardening` |
| Authentication, tenant selection, sessions | `server/auth.js`, `/api/login`, invitations | `login-email-only`, `security`, `recovery`, `membership` tests |
| MP-002 / MP-003 (Marketplace) | `server/marketplace.js`, `network.js`, `public-profiles.js`, migrations 054–055 (RLS functions, targeted-request guards) | `test/isolated/marketplace-*.test.js`, `network.test.js` |
| Consumer bridge authorization | `POST /api/consumer/bridge` in `server/marketplace.js` (mints a scoped CUSTOMER session from a network session for an existing membership; rate limited) | `marketplace-lifecycle.test.js` (no membership, other tenant, independent provider, unauthenticated → refused) |
| Documents and warranty authorization | `server/finance.js`, `warranty.js`, customer views | `finance*.test.js`, `warranty.test.js`, `corporate-portal.test.js` |
| Tracking token security | `server/tracking.js` (HMAC, hash-only storage, fragment transport) | `tracking.test.js`, load test |
| N0 public process isolation | `server/n0.js`, `n0-config.js`, `n0-main.js` (only three routes exist) | `test/isolated/n0-edge.test.js`, `test/n0-config.test.js`, `docs/N0_PREREGISTRATION.md` |
| OTP and rate limiting | `server/otp-email.js`, `server/acquisition.js`, `server/auth.js` `rateLimit` (adds `retryAfter`), `clientKey` (IPv6 /64) | same tests; provider is a local stub only |
| Privacy and consent | `server/acquisition.js`, `cdp.js`, `retention.js`, migration 048/056 | `waitlist`, `cdp`, `retention` tests; no notice text shipped |
| **Recent UI-only additions to review** | `public/crm.js` customer import (calls existing `POST /api/crm/import`), `public/finance.js` compensation tab (existing `/api/compensation-records`), inventory return, independent-provider availability/withdraw | `scripts/browser-acc001-test.js` |

### Author's observations for the reviewer (not fixes; no server change was made in this milestone)
1. `POST /api/crm/import` (server/cdp.js) validates only that the name is text; it does **not** de-duplicate, validate e-mail format or normalise phone numbers server-side and is not idempotent. The browser de-duplicates and validates before sending, so a direct API call can still create duplicates. Role is owner/admin; rows ≤ 500; tenant-scoped; imported customers get no marketing basis.
2. `GET /api/technicians` is not readable by the accountant role, so only owner/admin can pick a technician when recording compensation (the screen says so).
3. The N0 edge reuses the `findfix_app` role of the main application (RLS-protected); a dedicated least-privilege role for the edge is a possible hardening step.
4. Test-assertion changes since the SEC-001 baseline (`6148741`) were reviewed line by line: 25 deleted lines in existing tests, all replacements of navigation helpers/selectors/label wording for restructured UI, and the cache-version bump in `test/sw.test.js`; no assertion was removed. One loosening: `browser-m05-test.js` compares the business menu as a **set** (sorted) instead of exact order.

## 5. Known limitations and blockers
Technical: none known that block local acceptance. Approvals (not code): Founder visual acceptance (pending for every screen), independent review, Founder decisions (comparison-group governance, review-text policy, fees/payments, N0 notices/provider/retention, SMS verification, CWF import mapping verification), real-device UAT (`docs/MOBILE_UAT.md`), production hosting/DNS/TLS/backup off-host. Limitations: see `acceptance/status.json` and `docs/UI_SCREEN_INVENTORY.md` (17 COMPLETE, 43 PARTIAL, 13 DESIGN SYSTEM ONLY; P2 items listed there).
