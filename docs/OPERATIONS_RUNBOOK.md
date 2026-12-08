# Operations and continuity runbook (local / pre-production)

Scope: procedures for the local environment and for rehearsal before any approved pilot. Nothing here authorizes production deployment, real data or real charges. Commands are run from the repository root with `.env` loaded (`npm run <name>` does this).

## Daily / before any start
1. `npm run preflight` — read-only. Must print only PASS: environment, owner connection, migrations applied, checksums unchanged, rollback scripts present, signing key present, append-only grants, runtime role restricted (not superuser, no BYPASSRLS), pg_dump/pg_restore available. A FAIL blocks the start.
2. `curl http://127.0.0.1:<port>/api/health` (liveness) and `/api/ready` (database + background worker; 503 when either is down or the worker missed 3 intervals).
3. `/api/metrics` (loopback only) for request counts/latency by route pattern, DB pool, worker ticks/errors. Logs are JSON lines on stdout; request bodies, query strings, cookies, tokens, emails and phones are never logged (routes are logged by pattern). Set `LOG_REQUESTS=1` to log every request.

## Backup and restore verification
- `npm run backup` (optionally `-- --out=<dir> --keep=7`): custom-format dump without the signing key, restored into a disposable `findfix_test_*` database, re-keyed, fingerprinted table by table (row count + content hash), checked for tenant isolation and safe definer ownership, then dropped. A manifest with SHA-256 is written next to the dump. A failed verification deletes nothing and exits non-zero. `--keep=N` keeps the newest N dumps of that database.
- Schedule (not installed by default; needs the operator): Windows Task Scheduler / cron running `npm run backup -- --keep=14` daily, and review the exit code.
- Real restore: stop the app and worker; create an empty `findfix_*` database; `pg_restore --exit-on-error`; run `node scripts/grant-app.js` (re-provisions runtime grants and the signing key from the environment, never from the backup); `npm run preflight`; start; verify `/api/ready`. Existing sessions are invalid after a re-key by design.
- Rehearsal: `npm run rehearse` = preflight + verified backup/restore + migration rollback test. Record the result in TEST_EVIDENCE.md.

## Worker restart and interrupted work
- The worker runs inside the app process (`WORKER_INTERVAL_MS`, default 60 s). Restart = restart the app (SIGTERM stops it cleanly). Every task takes a transaction-level advisory lock per tenant/task, so a crash releases locks automatically and two processes cannot double-process.
- After a restart the next tick resumes: expired offers and transfers are closed, alerts are created once (unique per source record), subscription and network lifecycles advance, queued notifications are delivered.
- Check `GET /api/platform/worker` (platform console, "งานเบื้องหลัง") for the last run per task and errors in the last hour; `/api/ready` reports a stale worker.
- Notifications: queued messages survive a restart and retry with backoff up to the attempt limit; permanently failed ones appear in the tenant's "งานอัตโนมัติ" page and can be replayed (creates a new queued record; the original is never edited). Quiet hours defer, they do not count as attempts.
- Interrupted booking/payment/stock commands: every command carries an idempotency key; a client that lost the response repeats the same request and receives the recorded result (verified by the load test: 20 concurrent identical payments create one record).

## Migration recovery
- Migrations are forward-only SQL with a recorded SHA-256; an edited applied migration is refused ("checksum mismatch"). Each migration from 020 has `migrations/rollback/NNN_name.down.sql`, tested by `test/integration/rollback.test.js` (rollback to 020 and re-apply). Rollback scripts that drop tables destroy that data: take a backup first.
- A failed migration rolls back its own transaction; fix the SQL in a NEW migration only if the failed one was already applied elsewhere.
- Disposable development databases can be reset; shared or restored databases must not be.

## CWF-pilot import recovery (synthetic fixtures only until a real migration is approved)
- `POST /api/migration/preview` → `/dry-run` → `/import` (needs the previewed checksum). The dry-run executes against the real constraints and is rolled back. Import is idempotent per source key and reconciles from the database; a mismatch aborts the whole transaction.
- `POST /api/migration/batches/:id/rollback {reason}` removes only what that batch created, and refuses (409 ROLLBACK_BLOCKED, nothing changed) once jobs, documents or a later batch depend on it.
- Not migrated by design: service catalog and booking durations, prepaid balances, open jobs, consent. Mapping v0 is unverified against a real CWF export.

## What is NOT covered
Remote CI, multi-machine/HA topology, point-in-time recovery (WAL archiving), off-host backup copies, alerting integration, TLS termination and secret management for production, and any production capacity claim.

## M07 additions (local readiness; nothing below was provisioned or verified against real infrastructure)
- **Secret rotation:** CONTEXT_SIGNING_KEY: `npm run rotate-key` (existing sessions become invalid by design; re-run `grant-app`, `preflight`). Application database password: change the role password, update DATABASE_URL, run `node scripts/grant-app.js`, restart. TRACKING_LINK_KEY: rotating it invalidates existing tracking links and the keyed hashes used for waitlist deduplication, manage codes and identifiers: schedule it, announce it, and expect duplicates to re-register. Webhook secrets are environment variables referenced by name: add the new variable, use "หมุนเวียนความลับ" on the integrations page, retire the previous one after the provider cuts over. Variable names: `ops/env.example`.
- **TLS:** the application binds loopback only and refuses a public listener by configuration (M01 authorization). Terminate TLS in a reverse proxy (`ops/tls-reverse-proxy.example.conf`); keep `/api/metrics` unreachable from outside. A change of topology needs separate approval.
- **Alerting:** `ops/alerts.example.yml` maps to the metrics served at `/api/metrics`. Not connected to any alerting system.
- **Backups:** `npm run backup -- --keep=14 --copy-to=<dir>` writes the verified dump, then copies it and re-verifies the SHA-256. A directory on the same machine is NOT off-host. **Off-host storage and PITR are NOT verified**: they need a real target and a timed recovery drill (`ops/postgresql-pitr.example.conf`).
- **Database recovery drill:** restore into a new database, `node scripts/grant-app.js`, `npm run preflight`, compare fingerprints (the `restore-resume` test automates the logic; the real drill needs the real storage).
- **N0 activation (all four needed together):** (1) independent security/privacy review of the waitlist surface; (2) Founder-approved notice texts activated in the console by a WAITLIST_ADMIN; (3) the owner sets `waitlist_collection_active` in the approved environment; (4) retention period chosen and the purge procedure scheduled. Kill switch: set the flag back to false, the form closes immediately (tested).

## Interrupted signing-key rotation

Stop active rotation commands and protect both the installed configuration and its sibling `.rotating` file with the same filesystem permissions. Run `npm run rotate-key -- --inspect` with the same environment and owner database. If it reports `installed`, the original file matches the database. Remove the abandoned staged file after confirming the rotation process has exited. If it reports `staged`, atomically replace the installed file with that sibling on the same volume and restart the application and worker. Verify an authenticated request after restart. An ambiguous result requires retaining both files and identifying the correct owner database and configuration before another rotation.

Provision webhook aliases under `FF_WEBHOOK_<TENANT_UUID_WITHOUT_HYPHENS_UPPERCASE>_<ALIAS>` with at least 32 bytes of independently generated secret material. Provision a replacement alias, switch the endpoint, verify delivery and retire the previous alias. The disabled integration needs separate provider approval before external use.

Notification gateways use their operator-provisioned per-channel default. A custom tenant alias resolves only under `FF_NOTIFY_<TENANT_UUID_WITHOUT_HYPHENS_UPPERCASE>_<CHANNEL>_<ALIAS>`. Until the operator provisions that alias the channel reports unconfigured.

## Real-data activation gate (FF-PUBLIC-TRUST-001)

No deployable mode holds real data today: `server/config.js` refuses every mode except local development/test and synthetic staging, and every staging
deployment is reported to the public as **test data** (`server/public-trust.js`) whether or not `FINDFIX_PUBLIC_BETA` is set. Turning the Beta flag off
therefore never turns a synthetic database into a real one, and fixture providers can never come back as "verified" or as real providers.

A future real-production mode (separate, Founder-authorized change) must call `checkRealDataGate()` (`server/real-data-gate.js`) at start-up and refuse to
start unless it passes. Mandatory conditions, all checked by `node --env-file=.env scripts/real-data-gate.js check` (read-only, owner credentials, loopback
`findfix_*` database; exit 0 only on PASS):

| Id | Condition | Why |
|---|---|---|
| G1 | `platform_settings.data_environment` = `"REAL"` (written only by `scripts/real-data-gate.js mark-real`, which first requires G2–G5) | a missing marker means synthetic or unknown |
| G2 | no user with an `@example.test` address | the Beta guard and staging admit only such addresses, so any of them proves synthetic data (this also catches Beta fixture providers verified with `MANUAL_REVIEW` by synthetic admins, which carry no marker of their own) |
| G3 | no provider verification or qualification review with method `SYNTHETIC_FIXTURE` | synthetic verification |
| G4 | `synthetic_verification_allowed` = false | the eligibility rule accepts synthetic verification only while this is true |
| G5 | neither `FINDFIX_PUBLIC_BETA=true` nor `FINDFIX_STAGING_SYNTHETIC_ONLY=true` in the process environment | environment flags |

A database that fails G2 is **never cleaned in place**: real data starts in a new empty database (N0 plan A1). The gate is necessary, not sufficient: privacy
notice, OTP provider, anti-abuse keys, Cloudflare route and the real-data approval remain separate Founder gates (SYS-03).

`bookable` on public provider items is a display of `public.provider_eligible` (ACTIVE, VERIFIED, and manual review or allowed synthetic verification),
recomputed on every request. Every booking and quotation entry point (`marketplace_booking_target`, `marketplace_request_target`) re-checks it, so the field
opens nothing and bypasses no gate.
