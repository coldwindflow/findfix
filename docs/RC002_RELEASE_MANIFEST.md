# FINDFIX-RC002 release manifest (private staging release candidate)

Written for: the Founder, HQ and the independent reviewer. It is not a production release. All production gates stay closed.

**Branch:** `release/rc-002` (worktree `C:\Projects\FindFix-RC2`). Commit: see `git log -1 release/rc-002`; the SHA is also recorded in TEST_EVIDENCE.md.
**Base:** M08 HEAD `8466f16`.
**Data:** synthetic only.

## 1. What is included (git ancestry)
Every full-product checkpoint is an ancestor of the base, so nothing had to be merged:
- M01–M07
- SEC-001 (`fix/independent-review-remediation`)
- UI-001, R3, R4, MP-001, MP-002, MP-003, UAT-001
- N0-CORE-001 (edge code only)
- ACCEPTANCE-001, RC-001 (`release/rc-001`), HQ-CONNECT-001 (`hq/handoff`)
- M08

## 2. What is excluded
| Branch | Why | Integration note for later |
|---|---|---|
| `feat/n0-hardening-001` → `feat/n0-final-remediation` → `feat/n0-trust-boundary` (5d78f5f) | Unresolved: the independent re-review is pending | It also edits `server/app.js`, `auth.js`, `network.js` and `platform.js` with its own Secure-cookie mechanism (`server/cookie-flags.js`), which overlaps M08's `sessionCookie()`. Keep one of the two when N0 is approved. It also edits `server/acquisition.js` and `server/waitlist-admin.js` (waitlist edge, Turnstile). It uses `n0-migrations/`, which is separate from core migrations, so it has no numbering conflict. |
| `feat/commercial-website`, `feat/master-ui-commercial` | Website (out of scope) | None |

N0 in this candidate is the N0-CORE-001 edge code (`server/n0*.js`). It runs only when started on purpose as a separate process, and the staging installation never starts it. `waitlist_collection_active` is false.

## 3. Migrations
Core migrations run 001–057 in a linear sequence, with rollback scripts for 020–057. 057 is new in M08. The rollback test (057 → 020 and re-apply) passed in M08. A restore drill on staging confirmed all 57 migrations.

## 4. Changes made in RC-002 (on top of M08)
| Change | Why | Evidence |
|---|---|---|
| `server/ops.js`: `/api/metrics` treats any request that carries a forwarding header as external | Behind the staging tunnel every visitor arrives from loopback, so metrics would have been readable by anyone past Cloudflare Access | `test/isolated/m08-staging.test.js` fails before the fix (proxied metrics 200) and passes after (404); a direct loopback scraper still gets 200 |
| `server/representative.js`: a corporate request booked for a chosen technician uses that technician's first free slot | Defect found by the staging seed: the first team-wide slot was booked for the chosen technician and returned 409 `CUSTOMER_SLOT_STALE` | `test/integration/rc2-corporate-technician.test.js` fails before (409) and passes after; `corporate-portal.test.js` passes |
| `scripts/staging.js` plus `npm run staging:*` | Reproducible private staging: a dedicated cluster, generated secrets, migrate, seed with gates closed, verified backup, restore into a new database, status, and a token-file tunnel | Installation, smoke test, backup and restore drill below |
| `scripts/uat-seed.js` also accepts `findfix_staging*` | Staging seed | Staging seed ran with no gaps |

## 5. Verification on this candidate
| Check | Result |
|---|---|
| Browser regressions not run in M08: scheduling, M02, M03, M04, M07, MP-001, MP-003, R3 (73 screens × 5 widths), UI-001, M01 E2E | **PASS 10/10** (evidence in `.local/rc2-evidence`, not committed) |
| Affected tests after the RC-002 server changes | see TEST_EVIDENCE.md, FINDFIX-RC002 |
| Already passed on M08 code and not repeated (no change since): unit 37, integration 366, isolated 29, browser acc001, M05, M06, M08 | PASS (M08 record) |
| Staging install on a dedicated cluster (127.0.0.1:55435): init, migrate, seed | PASS, no seed gaps |
| Staging smoke test (loopback request with the staging Host and forwarded headers) | health and ready 200; `Secure; HttpOnly; SameSite=Strict` cookie; noindex, HSTS and CSP set; robots disallows all; metrics through the proxy 404; foreign Host 403; http Origin 403; login 201, logout 201, then 401 |
| Verified backup | PASS: 189 tables, 0 mismatched, 0 signing-key rows in the dump, runtime role cannot read the key, 0 unscoped rows |
| Restore drill into a new database | PASS: tenants, jobs, documents and migrations equal (4/21/17/57); runtime role restricted; drill database dropped |

## 6. Gated services in staging (all CLOSED)
- Payments and billing: `real_billing_enabled=false`, no PSP.
- Waitlist and N0: collection off, edge not started.
- Founding applications, rewards, KYC, synthetic verification, CDP projection and review-text publication: off.
- Network and public directory, and the tenants' MARKETPLACE and JOB_EXCHANGE channels: **closed after seeding.** The UAT fixture opens them to build its records; `staging.js seed` closes them again. Marketplace and Flash Job scenarios therefore show their closed state in staging. They remain demonstrable in the local UAT previews (3285/3290 and 3306/3307). Opening them in staging needs a Founder decision.
- No external message delivery, no real OTP, no social sign-in.

## 7. Remaining blockers (exact)
**Infrastructure. Founder actions, free tier, no purchase:**
1. Confirm that the `findfix.net` zone is in the Founder's Cloudflare account. Create a **new** tunnel `findfix-staging`; do not use the CWF tunnel.
2. Create a Cloudflare Access application for `staging.findfix.net` and list the allowed e-mails.
3. Save the tunnel token to `.local/staging/tunnel-token`.

Staging runs on this computer only while it is on. An always-on host is option B in STAGING_READINESS (paid, not approved).

**Security reviews (independent, outstanding):**
- The staging mode, cookies and metrics guard.
- Migration 057 and the staff-recorded confirmation rule.
- CRM import concurrency.
- The corporate-slot fix.
- Still outstanding from before: SEC-001, the V3 login, MP-002/003, M01–M07.
- N0 trust boundary re-review (5d78f5f), which stays excluded.

**Founder decisions:**
- `COMPLETED_UNCONFIRMED` business rules (not implemented).
- Whether to open the Marketplace or network gates in staging.
- Off-host backup storage (`--copy-to` exists; same-disk copies are not off-host).

**Not run:** real devices, screen reader, remote CI, the real tunnel and Access (needs steps 1–3), a POSIX host.

## 8. Review remediation (after the CHANGES REQUIRED verdict on 78facde)
Reviewer: a fresh-context AI review, not a human or organisational approval.
| Finding | Fix | Regression (fails before, passes after) |
|---|---|---|
| F1 (P1): the app did not enforce Cloudflare Access | Restricted mode requires `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`, otherwise the app refuses to start. `server/access.js` verifies the RS256 Access token against the team keys, plus aud, iss, exp and nbf; it rejects `alg none` and fails closed when the keys are unavailable. `server/app.js` admits only verified requests, or requests made directly on the host with no forwarding header (operator probes). Metrics are never served through the proxy. The staging origin may not be an IP address. | `test/isolated/m08-staging.test.js`: 10 forged or invalid token kinds × pages, API and register → 403 ACCESS_REQUIRED; a valid token reaches the app; the config refuses a missing or wrong team or AUD |
| F2 (P2): the corporate booking held the calendar lock for 10–17 s | Before scanning, the chosen technician is checked once (active technician member, offers the service, inside the caller's branch scope). Only slots where that technician is a candidate are tried, within a 2 s budget, with one `createBooking` attempt. | `test/integration/rc2-corporate-technician.test.js`: other tenant, no service, random id and customer user → 409 TECHNICIAN_NOT_ELIGIBLE in under 1.5 s with nothing written; a concurrent owner booking → 201 |
| F3 (P2): branch scope was bypassed on a chosen-technician booking | `technicianInScope()` in `createBooking` and in the corporate booking follows the same rule as `/assign`. | Same test: a scoped dispatcher gets 403 BRANCH_SCOPE_FORBIDDEN through both `/api/jobs` and the corporate booking; own branch → 201; 0 overlapping allocations |
| P3 metrics headers | `Cf-Ray`, `Cdn-Loop`, `Via`, `X-Forwarded-Proto/Host` and `Cf-Access-Jwt-Assertion` also mark a request as forwarded | m08-staging test |

Regression on the remediation: unit 37/37, full integration 367/367, isolated 30/30, browser M03 and M05 PASS.
Workstation staging is cancelled (Founder decision 2026-12-03): its app and cluster are stopped and its files are kept. The deployment target is the Founder's server. Read-only inventory: `ops/server-inspect.sh`.

## 9. Targeted verification result, and closing the condition
Targeted verification of 8b9df93: **ACCEPTED for restricted private staging** (a fresh-context AI review, not a human or organisational approval). It came with one condition, N1: direct same-host requests bypassed Access for the whole application. Fixed in the next commit:
- Only direct same-host GET/HEAD requests to `/api/ready`, `/api/health` and `/api/metrics` are exempt. Every other request, local or not, needs a verified Access token.
- N2: Access key loading is shared and throttled to one attempt every 5 s.

Regression: `test/isolated/m08-staging.test.js` fails 2 assertions before the fix and passes 3/3 after it; unit 37/37 and isolated 30/30 pass. Integration is unaffected: the change only applies in restricted mode, and the integration suite runs in development mode.

Still not verified: the real Cloudflare Access and tunnel, the server topology, and browser suites on the final commit. The browser suites cover no UI change since 78facde.

## 10. Acceptance status (code at tag rc-002 = 96b94111f2748e9b1f4eeb517e475f9c4924f4ab)
Targeted verification of 96b9411: N1 CLOSED, N2 CLOSED, **ACCEPTED for restricted private staging**. This was a fresh-context AI review, not a human or organisational approval.
- Direct same-host requests are exempt only for GET/HEAD `/api/ready`, `/api/health` and `/api/metrics`. Path, case, encoding and method variants → 403.
- After a key-endpoint outage, access recovers about 5 s after the endpoint returns.

Acceptance still depends on deployment steps that have not run yet: the real Cloudflare Access application and tunnel on the Founder's server, and the real `CF_ACCESS_TEAM_DOMAIN`/`CF_ACCESS_AUD`.
