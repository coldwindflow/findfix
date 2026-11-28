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
