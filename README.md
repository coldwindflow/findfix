# FindFix — Local Milestone 01

Node.js 22 / Express / PostgreSQL modular application with tenant administration, customer booking/tracking, dispatcher calendar and technician field service. Local development only, synthetic data only. Founder authorization: DECISIONS.md M01-LOCAL. Independent review and remaining CWF parity reconciliation are not yet complete; no production readiness claim.

## Run on this Windows workspace

The local PostgreSQL 18 cluster is in ignored `.local/postgres`, bound to `127.0.0.1:55432`. Credentials and the context signing key are in ignored `.env`. Never commit or print them.

```powershell
# Existing setup: start the cluster only if stopped, then run the app.
& 'C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe' -D .local/postgres status
& 'C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe' -D .local/postgres -l .local/postgres.log start
& ./scripts/dev.ps1
```

Open `http://127.0.0.1:3210`. Create a synthetic tenant, configure services and technicians, and enable customer booking in Settings. Invite technician/customer accounts through Team; invitation links are displayed for local use, not emailed. Customers save their contact/site before booking. Travel is allowed on the scheduled date; customers acknowledge arrival and scope before technician check-in. Completion requires a photo and completed checklist, followed by explicit customer approval. Original FindFix artwork is used without modification.

Fresh local setup (PostgreSQL 18 binaries required): `npm ci`; `npm install --prefix .local/runtime --no-package-lock --no-save node@22`; `./scripts/local-db.ps1`. This setup script refuses to overwrite an existing cluster or `.env`. Then:

```powershell
$ffNode = '.\.local\runtime\node_modules\node\bin\node.exe'
& $ffNode --env-file=.env scripts/migrate.js
& $ffNode --env-file=.env scripts/grant-app.js
& $ffNode node_modules/playwright/cli.js install chromium
```

Migrations run explicitly, never at application boot. Apply grants after migrations. The app refuses production mode, non-loopback listeners/databases, and privileged DB roles. A different signing key must be provisioned through `grant-app.js` together with `.env`; signatures expire after 90 seconds and bind to a DB transaction.

## Verify

Stop the local web app before tests; the HTTP test listener also uses port 3210. PostgreSQL remains running.

```powershell
$ffNode = '.\.local\runtime\node_modules\node\bin\node.exe'
& $ffNode --test test/*.test.js
& $ffNode --env-file=.env scripts/test-integration.js
& $ffNode --env-file=.env scripts/browser-test.js
npm audit --omit=dev
```

Integration/browser runners create uniquely named synthetic databases and remove only their own databases afterwards. Restore tests use actual `pg_dump`/`pg_restore`; local dump artifacts remain in ignored `.local/backups`. Tests inject a domain clock to exercise future scheduled visits; production code uses actual time and offers no request/env time override. Browser tests use real API/DB persistence, including a deliberately lost HTTP response and replay after reload. Screenshots: `docs/evidence/m01/`. CI definition exists but has not run remotely.

## Implementation boundaries

- `server/auth.js`, `security-context.js`, migrations 005–008/011: authenticated memberships, signed transaction context, restricted identity writes, fixed-search-path security-definer helpers, tenant RLS and separate runtime/migration roles.
- `server/scheduling/`: pinned CWF pure functions plus tenant adapters. The shared-person exclusion constraint prevents overlapping OWN/MARKETPLACE/REFERRAL allocations across tenants; the cross-tenant helper returns only a busy bit.
- `server/jobs.js`: versioned/idempotent booking and job commands, snapshots, urgent offers, customer-approved rescheduling/extra quotes, evidence and completion. `worker.js` expires offers with a scoped system context.
- `public/`: shared responsive components/tokens and connected interfaces. CWF slot-normalization helpers are ported in `public/availability.js`; no unmerged CWF delta was copied.

No PSP, real charges, custody, customer-data import, production deployment or CWF modifications. External identity verification, support/payment workflows and all pilot/business/legal gates remain outside this local authorization. The 45-file CWF parity claim remains open; see TEST_EVIDENCE.md and TASKS.md. Existing Blueprint documents and `.claude/` material remain preserved.


V3.4 control kit reconciled into this live repository under DOC-002 (2026-11-27): planning documents only; live TASKS/HANDOFF/TEST_EVIDENCE and BASELINE_V2 preserved. FIRST_TASK.md is historical (discovery completed as FF-001).


M02 business operations is implemented on branch milestone/02-business-operations (local, synthetic data). See TASKS.md, HANDOFF.md and TEST_EVIDENCE.md.

V3.5 (DOC-003, 2026-11-29): Network first, SaaS powered, grow together. Planning documents only; live TASKS/HANDOFF/TEST_EVIDENCE/DECISIONS history and BASELINE_V2 preserved. Strategy, P0 mapping, N0-N2 gates and T36-T41 are in docs/BLUEPRINT/V3_OVERLAY/01-05 (V3.5 sections). No application code, migration, real data, waitlist collection, message, billing or deployment is part of this change.
