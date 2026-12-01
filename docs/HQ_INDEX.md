# FindFix Engineering HQ index

Navigation only: it points to files, it does not replace them. Status as of 2026-12-02. **Nothing is deployed, no release gate is open, Founder acceptance is PENDING, independent review has NOT happened** (see §11).

## 1. Branches and commits (local repository; not pushed anywhere yet, see `docs/STAGING_READINESS.md` §A)
| Branch / tag | SHA | Meaning |
|---|---|---|
| `release/rc-001` (tag `rc-001`, commit) | `0712afb` | Local Release Candidate (Core): all milestones + SEC-001 + Marketplace + UI + N0 + ACCEPTANCE-001. Tested code `dd2e82b`, full regression green |
| `hq/handoff` | this branch (from `0712afb`) | rc-001 + this index, UI evidence, review artifacts, staging plan (documentation/evidence only) |
| `feat/acceptance-001` / `feat/n0-core-001` / `feat/master-ui-transformation` | `ec0c7d1` / `9ab462f` / `344530a` | Slices that lead to rc-001 (ancestors) |
| `milestone/01-local` … `07-release-hardening` | `f9478f4` `078d34a` `94c1779` `0e63851` `7c1063c` `fbc722a` `fa02f05` | Original milestones (ancestors of rc-001) |
| `fix/independent-review-remediation` | `6148741` | SEC-001 remediation (ancestor of rc-001) |
| `feat/commercial-website` | `3b7950f` (moving: website agent) | **Latest authorized website branch** (informational site + pre-registration client). Separate from Core; not merged; do not edit from Core |
| `feat/master-ui-commercial` | `d97d094` | Earlier website checkpoint (superseded by the branch above) |
Both website branches fork from an early Core commit (`12c0af0`); Core and website stay separate branches. CWF is a different repository and is not part of this one (CWF-derived scheduling modules with provenance: `server/scheduling/cwf/PROVENANCE.md`).

## 2. Read first
`AGENTS.md` (engineering rules) · `README.md` · `ARCHITECTURE.md` · `DECISIONS.md` · `RELEASE_GATES.md` · `TASKS.md` · `HANDOFF.md` · `TEST_EVIDENCE.md` · `docs/BLUEPRINT/README.md` (planning overlays) · `docs/CWF_REUSE_ASSESSMENT.md` · `docs/DESIGN.md`.

## 3. Application routes (static SPAs + one JSON API)
| Entry | File | Who |
|---|---|---|
| `/` business, partner (technician) and customer app (role decides the views) | `public/index.html`, `public/app.js` | tenant users |
| `/marketplace.html` | `public/marketplace.js`, `marketplace-ext.js` | consumers (network session) |
| `/portal.html` | `public/portal.js` | independent providers / consumers |
| `/platform.html` | `public/platform*.js` | platform admins |
| `/track.html#t=` | `public/track.js` | public (token link) |
| `/s/:slug` | `server/storefront.js` (server-rendered) | public |
| `/join.html` | `public/join.js` | earlier in-app landing (website owns the real one) |
| N0 public edge (3 routes only) | `server/n0.js`, `docs/N0_PREREGISTRATION.md` | public pre-registration |

## 4. API modules (`server/`, one `route(method, url, allowedRoles, handler)` per endpoint, defined in `app.js:40`)
`auth.js` login/sessions/invitations · `business.js` tenant, services, technicians · `jobs.js` booking, dispatch, offers, lifecycle · `scheduling/` shared calendar and policies (CWF-derived core) · `finance.js` quotations/invoices/payments · `costs.js` job costs, compensation, profit · `inventory.js` · `warranty.js` · `claims.js` · `agreements.js` corporate contracts/SLA · `representative.js` · `tracking.js` · `storefront.js` · `network.js` provider network, requests, awards · `marketplace.js` MP-002/003, consumer bridge · `exchange.js` job exchange · `public-profiles.js` · `growth.js`, `cdp.js` (CRM import, projection), `retention.js`, `automation.js` · `notify/` notification pipeline + adapters · `subscription.js`, `platform.js`, `network-platform.js`, `monetization.js` platform administration · `acquisition.js` waitlist + privacy notices · `n0*.js`, `otp-email.js` N0 edge · `ops.js` health/metrics · `migration.js` CWF-shape import (no UI, mapping unverified).

## 5. Database
`migrations/NNN_*.sql` (56, latest `056_n0_applicant_types.sql`), rollback in `migrations/rollback/`, runner `scripts/migrate.js`, grants `scripts/grant-app.js`. PostgreSQL 18 with row-level security on every tenant table; runtime role `findfix_app` (not superuser, no BYPASSRLS); definer helpers owned by `findfix_authz`.

## 6. Authentication, tenant selection, RBAC
Sessions and CSRF: `server/auth.js`; signed request context (HMAC, 90 s, per transaction) → `server/security-context.js` + migrations 007/018/053; tenant resolved from the authenticated membership, never from input. Roles: owner, admin, dispatcher, accountant, technician, customer, representative (+ platform admin scopes). Role gate per route in `route(..., allowed)`; plan entitlements in `server/subscription.js`. SEC-001: `docs/SEC001_REMEDIATION.md`.

## 7. Business workflows
Booking/dispatch/lifecycle `server/jobs.js` + `server/scheduling/*` · money (integer satang, idempotency, reversals) `finance.js`, `costs.js` · OWN commission exemption: job `source`, `attribution` in `cdp.js` · Marketplace award → engagement `network.js`, `marketplace.js` · Exchange `exchange.js` · warranty issued on job acceptance `warranty.js`. Regression map for CWF parity: `docs/FF004_REGRESSION_MAP.md`.

## 8. UI components
`public/ui.js` (elements, forms, modals, toast), `kit.js` (tabs, list-detail, agenda, chips), `m04kit.js` (dialogs/confirm), `thai.js` (Thai wording of API strings, regions, job states), `styles.css` (design tokens), `docs/DESIGN.md`. Screen inventory: `docs/UI_SCREEN_INVENTORY.md` (17 COMPLETE, 43 PARTIAL, 13 DESIGN SYSTEM ONLY).

## 9. Tests and commands (Node 22, local PostgreSQL; see `README.md`)
`npm test` (unit) · `npm run test:integration` (shared suite then `test/isolated/*`) · browser journeys `scripts/browser-*.js` (`npm run test:browser*`, m02–m07, mp001, mp003, r3, ui001, acc001) · `npm run load`, `npm run load:m07` · `npm run preflight` · `node scripts/backup.js` (verified restore) · `npm audit --omit=dev` · N0: `npm run n0:start`, `npm run n0:readiness` · Acceptance: `npm run uat:setup|seed|start|flash|gallery`, `node scripts/hq-capture.js`.

## 10. Release gates and known limitations
`RELEASE_GATES.md` (all closed). Limitations: `acceptance/status.json`, `docs/UI_SCREEN_INVENTORY.md`, `docs/RC001_REVIEW_HANDOFF.md` §5. Open Founder decisions: `DECISIONS.md` (PENDING FOUNDER), `docs/N0_PREREGISTRATION.md` §9.

## 11. Current security findings (SEC-FINAL-001, by the author's own agent — NOT independent)
Report, reproducible probes and a minimal remediation patch: `docs/review/sec-final-001/`. No P0/P1 confirmed. **P2:** (1) CRM import server-side validation, de-duplication and idempotency missing (`server/cdp.js:220`); (2) session cookie lacks `Secure` (`server/auth.js:37`); (3) N0 edge shares DB role and signing key with the full app (blast radius; use a dedicated database for N0). **P3:** accountant cannot list technicians for compensation; foreign ids return 200-empty instead of 404 on two reads; OTP lock-out/cap exhaustion by design; `auth_limits` without RLS. Large parts remain unverified (see report). Severities are as reported; none was downgraded.

## 12. Evidence
UI: `docs/UI_EVIDENCE_INDEX.md` → `docs/evidence/hq/` (populated, captured from the RC), `docs/evidence/ui-001/**` · tests: `TEST_EVIDENCE.md`, `docs/evidence/m0*/` · RC handoff: `docs/RC001_REVIEW_HANDOFF.md` · N0: `docs/N0_PREREGISTRATION.md` · staging: `docs/STAGING_READINESS.md` · repository publication plan, secret scan and push scope: `docs/STAGING_READINESS.md` §A (nothing pushed).
