# N0 hardening (FINDFIX-N0-HARDENING-001) — operations and independent review handoff

Local, synthetic, not deployed. Collection stays OFF; no OTP provider, retention period or notice text is approved. Independent review is required; nothing here was reviewed independently.

## 1. Isolation (SEC-FINAL-001 P2-3)
* **Separate PostgreSQL cluster** (`npm run n0:cluster`, local: `.local/pg-n0`, 127.0.0.1:55433, database `findfix_n0`) with its own roles and passwords and its own `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY` and `N0_LEDGER_KEY` (all three must differ; config refuses otherwise). Secrets live in the ignored `.env.n0`. Production: a separate instance or managed database, never the Core one.
* **Provisioning** (`npm run n0:provision`, idempotent, never drops): core migrations + `n0-migrations/` (identity, operators, append-only admin audit, ledger anchor), then the runtime role `findfix_app` is reduced to 10 tables (`server/n0-privileges.js`: waitlist tables, notices/settings read-only, rate limits, identity, ledger anchor, audit insert) and 4 policy-helper functions; every other SECURITY DEFINER helper is revoked from PUBLIC; `PUBLIC` loses CONNECT; an identity row is written.
* **Fail closed at start** (`server/n0-main.js`): config (database name must start with `findfix_n0`, `N0_DATABASE_NAME`, `N0_IDENTITY_ID`, ledger dir absolute), connected role/database/identity, and the runtime role's privileges are re-checked; an over-privileged role, a wrong database or a wrong identity stops the process before it listens.
* **Probes** (`node scripts/n0-isolation-probe.js .env.n0 .env`, read-only): 20/20 PASS on this machine — different clusters and keys; N0 runtime/owner credentials rejected by the Core cluster (28P01) and Core credentials rejected by the N0 cluster; the N0 runtime role gets `permission denied` (42501) on tenants/users/customers/jobs/operators even with minted contexts (tests); no tenant data; PUBLIC cannot connect.

## 2. Restricted administration (no Platform Admin application on N0)
`npm run n0:admin -- <command>` with `N0_ADMIN_TOKEN` (operator token; only its SHA-256 is stored; created once by `n0-provision.js operator <name> <ADMIN|VIEWER>`) **and** the N0 owner credential. Commands: `stats`, `readiness` (VIEWER or ADMIN); `export --out <file>` (file mode 0600, never printed), `notice-draft <PURPOSE> <file>`, `notice-activate <id>`, `collection off`, `collection on --confirm-founder-approval` (refused without an ACTIVE processing notice), `purge --days N --statuses …`, `maintenance`, `reconcile` (ADMIN). Wrong database, wrong identity, missing/unknown token and insufficient role are refused; every attempt is written to the append-only `n0_admin_audit` (operator, action, outcome, counts only). The business logic is the console's own (`server/waitlist-admin.js`, now shared by the platform routes and the CLI).

## 3. Privacy lifecycle
* Scheduler inside the N0 process (`server/n0-maintenance.js`, every `N0_MAINTENANCE_MINUTES`, default 60, first run at start): removes expired OTP challenges and expired rate-limit counters deterministically, **without incoming traffic**.
* Retention purge only when the owner sets **both** `N0_RETENTION_DAYS` (1–3650) and `N0_RETENTION_STATUSES`; there is no default period. Purge anonymises in place (no personal data left), keeps consent/event history, records the erasure in the ledger.
* OTP abuse: daily per-contact (5) and global caps kept; **new** per-contact cool-down (`N0_OTP_CONTACT_GAP_SECONDS`, default 30) and hourly global cap (`N0_OTP_HOURLY_CAP`, default 100) so a burst cannot exhaust a whole day. Residual: anyone who knows an e-mail can still use up that contact's daily sends (needs a CAPTCHA/Turnstile decision).

## 4. Deletion reconciliation after restore
* `server/n0-ledger.js`: append-only file outside the database (`N0_LEDGER_DIR`), one line per completed erasure / marketing withdrawal / grant: `{seq,t,op,ref,how,prev,mac}` — only the random 8-character `ref_code`, no contact data. HMAC-SHA256 chain with `N0_LEDGER_KEY` (not stored in the database); lock file + fsync; directory 0700/file 0600 (Windows: rely on the NTFS ACL of the directory). Written **before** the database commit; a ledger failure aborts the deletion (the ledger may be ahead of the database, never behind).
* `server/n0-reconcile.js`: verifies the chain and the database anchor (detects tampering, torn writes and a ledger shorter than the database), re-erases every referenced entry that is not erased and re-applies marketing withdrawals; idempotent; records the reconciled head.
* **Service activation is blocked** until reconciliation succeeds: `n0-main` reconciles before it listens and exits on failure; `/healthz` reports not-ready.
* Restore procedure: stop N0 → restore the dump → (re-key/grant if the dump excluded the key) → `npm run n0:provision` (restores the restricted privileges) → start N0 (reconciles automatically) or `n0:admin -- reconcile`. Short backup retention alone does not solve resurrection; the ledger must be kept (and backed up) separately from the database backups.

## 5. Other SEC-FINAL-001 items
* Secure cookies (P2-2, full application): `Secure` is added to the tenant, network and platform session cookies whenever the configured origin is https (per app instance); local http unchanged. N0 itself uses no cookies.
* Trusted proxy: unchanged explicit list (no `true`/`*`/wide ranges), still required in production.
* Not in this task: CRM import server validation (P2-1), accountant payee list (P3-1).

## 6. Evidence
`test/isolated/n0-hardening.test.js` (11 subtests on disposable databases + Secure-cookie test), `test/n0-config.test.js`, `scripts/n0-isolation-probe.js` output, a real start on the dedicated cluster (reconciled, listening, maintenance tick, Core route 404). See `TEST_EVIDENCE.md`.

## 7. Independent review scope
`server/n0-ledger.js`, `n0-reconcile.js`, `n0-maintenance.js`, `n0-privileges.js`, `n0-main.js`, `n0-config.js`, `n0.js` (readiness gate), `waitlist-admin.js` and the refactor of `acquisition.js` (shared admin logic, ledger hooks, OTP limits), `cookie-flags.js` + `auth.js`/`network.js`/`platform.js`/`app.js` cookie changes, `scripts/n0-provision.js`, `n0-admin.js`, `n0-local-cluster.js`, `n0-isolation-probe.js`, `n0-migrations/n0_001_admin.sql`. Questions for the reviewer: ledger key custody and rotation; whether ref_code-only records are sufficiently minimal; whether a separate least-privilege admin role should replace the owner credential for the CLI; Windows file-permission model for the ledger.

## 8. Founder decisions still required
Retention period and statuses; OTP provider and budget; privacy notice texts and legal review; CAPTCHA/Turnstile for residual OTP abuse; where the ledger and its backups are stored and who holds `N0_LEDGER_KEY`; production database instance and hosting; when to open collection.
