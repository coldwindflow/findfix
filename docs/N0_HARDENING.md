# N0 hardening (FINDFIX-N0-HARDENING-001) — operations and independent review handoff

Local, synthetic, not deployed. Collection stays OFF; no OTP provider, retention period or notice text is approved. Independent review is required; nothing here was reviewed independently.

## 1. Isolation (SEC-FINAL-001 P2-3)
* **Separate PostgreSQL cluster** (`npm run n0:cluster`, local: `.local/pg-n0`, 127.0.0.1:55433, database `findfix_n0`) with its own roles and passwords and its own `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY` and `N0_LEDGER_KEY` (all three must differ; config refuses otherwise). Secrets live in the ignored `.env.n0`. Production: a separate instance or managed database, never the Core one.
* **Provisioning** (`npm run n0:provision`, idempotent, never drops): core migrations + `n0-migrations/` (identity, operators, append-only admin audit, ledger anchor), then the runtime role `findfix_app` is reduced to 10 tables (`server/n0-privileges.js`: waitlist tables, notices/settings read-only, rate limits, identity, ledger anchor, audit insert) and 4 policy-helper functions; every other SECURITY DEFINER helper is revoked from PUBLIC; `PUBLIC` loses CONNECT; an identity row is written.
* **Fail closed at start** (`server/n0-main.js`): config (database name must start with `findfix_n0`, `N0_DATABASE_NAME`, `N0_IDENTITY_ID`, ledger dir absolute), connected role/database/identity, and the runtime role's privileges are re-checked; an over-privileged role, a wrong database or a wrong identity stops the process before it listens.
* **Probes** (`node scripts/n0-isolation-probe.js .env.n0 .env`, read-only): 20/20 PASS on this machine — different clusters and keys; N0 runtime/owner credentials rejected by the Core cluster (28P01) and Core credentials rejected by the N0 cluster; the N0 runtime role gets `permission denied` (42501) on tenants/users/customers/jobs/operators even with minted contexts (tests); no tenant data; PUBLIC cannot connect.

## 2. Restricted administration (no Platform Admin application on N0)
**Final remediation:** the CLI now connects as the restricted role `findfix_n0_admin` (`N0_ADMIN_DATABASE_URL`, migration `n0_002`, privileges `server/n0-privileges.js ADMIN`): no superuser, no BYPASSRLS, no ownership, no memberships, no SECURITY DEFINER functions, audit insert/read only (append-only trigger it cannot disable). The CLI refuses the owner/superuser, the runtime role, any other role and an admin role with any extra privilege. New commands: `erase (--ref R | --contact C) --reason "…"` (ADMIN; operator, reason and outcome audited; ledger records the reference only), `ledger-verify` (VIEWER), `ledger-rotate <KID> --confirm-key-rotation`, `audit-export --out <file> [--after SEQ]` (JSON lines + SHA-256 for write-once external storage). Export files are created exclusively (never overwritten), restricted to the owner (POSIX 0600 / Windows ACL current user + SYSTEM, inheritance removed) and verified; a file that cannot be restricted is deleted and the command fails. Original description, still valid apart from the credential:
`npm run n0:admin -- <command>` with `N0_ADMIN_TOKEN` (operator token; only its SHA-256 is stored; created once by `n0-provision.js operator <name> <ADMIN|VIEWER>`) **and** the restricted administration credential (formerly the N0 owner credential). Commands: `stats`, `readiness` (VIEWER or ADMIN); `export --out <file>` (file mode 0600, never printed), `notice-draft <PURPOSE> <file>`, `notice-activate <id>`, `collection off`, `collection on --confirm-founder-approval` (refused without an ACTIVE processing notice), `purge --days N --statuses …`, `maintenance`, `reconcile` (ADMIN). Wrong database, wrong identity, missing/unknown token and insufficient role are refused; every attempt is written to the append-only `n0_admin_audit` (operator, action, outcome, counts only). The business logic is the console's own (`server/waitlist-admin.js`, now shared by the platform routes and the CLI).

## 3. Privacy lifecycle
* Scheduler inside the N0 process (`server/n0-maintenance.js`, every `N0_MAINTENANCE_MINUTES`, default 60, first run at start): removes expired OTP challenges and expired rate-limit counters deterministically, **without incoming traffic**.
* Retention purge only when the owner sets **both** `N0_RETENTION_DAYS` (1–3650) and `N0_RETENTION_STATUSES`; there is no default period. Purge anonymises in place (no personal data left), keeps consent/event history, records the erasure in the ledger.
* OTP abuse: daily per-contact (5) and global caps kept; **new** per-contact cool-down (`N0_OTP_CONTACT_GAP_SECONDS`, default 30) and hourly global cap (`N0_OTP_HOURLY_CAP`, default 100) so a burst cannot exhaust a whole day. Residual: anyone who knows an e-mail can still use up that contact's daily sends (needs a CAPTCHA/Turnstile decision).

## 4. Deletion reconciliation after restore
**Final remediation (closes review P1 "lost ledger = fresh installation"):**
* Ledger v2: record 1 is an authenticated **genesis** bound to `N0_IDENTITY_ID`, written only by the explicit provisioning step `n0-provision.js ledger-init --confirm-new-ledger`, which also binds it to the database (`n0_state.ledger_genesis`). `ledger-init` refuses when a ledger, checkpoint, mirror or database binding already exists.
* Start-up, reconciliation, the CLI and readiness refuse: `LEDGER_MISSING`, `LEDGER_EMPTY`, `LEDGER_NO_GENESIS`, `LEDGER_IDENTITY_MISMATCH`, `LEDGER_TORN_WRITE`, `LEDGER_MALFORMED`, `LEDGER_TAMPERED`, `LEDGER_STALE` (shorter than / different from the **independent checkpoint** `N0_CHECKPOINT_DIR`, rewritten atomically after every append), `CHECKPOINT_MISSING|TAMPERED`, `LEDGER_MIRROR_MISSING|MISMATCH` (optional byte-identical mirror `N0_LEDGER_MIRROR_DIR`, required in production), `LEDGER_NOT_BOUND|LEDGER_BINDING_MISMATCH` (database bound to another ledger, e.g. one re-initialised after a loss), `LEDGER_TRUNCATED` (database anchor not present in the ledger at the same position and MAC), `LEDGER_ACL` (owner-only access cannot be applied/verified). A missing ledger is never a fresh installation.
* Keyring `N0_LEDGER_KEYS=KID=hex,…`; `rotate` records are signed by the previous key, history stays verifiable while retired keys are kept; checkpoint signed by the current key.
* All ledger reads and writes happen under the lock; the checkpoint replacement retries on Windows sharing violations; directory entries are fsynced on POSIX (NTFS journals metadata). The database anchor only moves forward under concurrent commits.
* Recovery after losing the ledger is **restoring the ledger from its own backup** (D14); re-initialising is refused by design.
Original description (v1, superseded where it conflicts):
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

## 9. D14 — external ledger storage and recovery (prepared, nothing provisioned or purchased)
* Three independent locations: ledger (`N0_LEDGER_DIR`, N0 host volume), checkpoint (`N0_CHECKPOINT_DIR`, a different volume/host), mirror (`N0_LEDGER_MIRROR_DIR`, append-only/WORM storage, e.g. an object-lock bucket mounted or synced by the operator). Config refuses identical locations; production refuses a missing mirror. Losing any one of them is detected; losing the ledger is recovered from the mirror or a ledger backup, never by re-initialising.
* Backups of the ledger and checkpoint are kept separately from database backups and with a longer retention; the audit preservation export (`audit-export`) goes to the same write-once storage.
* Key custody: `N0_LEDGER_KEYS` in a secret manager held by the Founder-designated custodian; rotation with `ledger-rotate`, old keys retained (verification only).
* Restore runbook: stop N0 → restore the database dump → restore ledger + checkpoint (+ mirror) from their own backups if they were lost → `npm run n0:provision` → `n0:admin -- ledger-verify` → start N0 (reconciles before listening). If the start refuses, do not bypass: investigate which artefact is stale.
* Windows: owner-only ACLs (current user + SYSTEM, inheritance removed) are applied and verified at start; production should run on a host where the service account is the only principal with access.

## 10. Independent review handoff (FINDFIX-N0-FINAL-REMEDIATION)
Author-tested only; **not independently reviewed**. Changed: `server/n0-ledger.js`, `fs-secure.js` (new), `n0-reconcile.js`, `n0-main.js`, `n0-config.js`, `n0-maintenance.js`, `n0-privileges.js`, `n0.js`, `edge-auth.js` (new), `turnstile.js` (new), `acquisition.js` (signed client address, human check before OTP), `waitlist-admin.js` (monotonic anchor), `scripts/n0-provision.js` (admin role, `ledger-init`), `scripts/n0-admin.js` (restricted role, erase/rotate/audit-export), `scripts/n0-local-cluster.js`, `n0-migrations/n0_002_admin_role.sql`. Threat assumptions: the N0 owner credential and the ledger keys are trusted roots (an owner can always rewrite the database); the edge key is shared only with the website edge; Turnstile siteverify is the authority for token validity; Windows hosts are single-tenant. Executable probes: `test/isolated/n0-final-remediation.test.js` (required regression + stale/identity/interrupted/repeated/rotation/admin/Turnstile/edge), `test/isolated/n0-hardening.test.js`, `test/review/n0-ledger-loss.test.js` (original P1 probe, now refused), `test/n0-config.test.js`. Questions: anchor-only DB binding vs. full ledger head in every transaction; replay window of the edge signature (60 s, no nonce); `/healthz` unauthenticated; owner-only ACL model on the target host.

## 11. Trust boundary (FINDFIX-N0-TRUST-BOUNDARY-001): answers to the independent review of 499b92a (REJECT)
The review report and its probes are preserved unchanged in `review/` (commit 5e181f5). Those probes target the 499b92a API (HMAC keys). The executable regressions for the nine failing probe IDs are in `test/isolated/n0-trust-boundary.test.js`, plus CFG14 in `test/n0-config.test.js`. Supersedes §2 and §4 where they conflict. Author-tested only; **not independently reviewed**.

**P1-1 (R9, R9b): the binding can no longer be rewritten.** Migration `n0_003`.
* The runtime and administration roles have **SELECT only** on `n0_state`.
* The anchor moves only through the SECURITY DEFINER `n0_advance_anchor(seq, prev, head, op, ref)`. It requires `seq = anchor+1` and `prev = anchor head`, so the anchor is a chain mirror of the ledger, one signed record at a time.
* A guard trigger forbids any change or delete of `ledger_genesis`, any non-advancing anchor, and `TRUNCATE`, even for the owner through SQL. The single exception is turning on a mirror requirement.
* `isolationProblems` fails on any write privilege on the binding.

**P1-2 (C2): an erasure is never written to a stale copy.** Every privacy operation goes through `n0-reconcile.js ledgeredAppend()`, in the same database transaction as the erasure. Under one advisory lock it:
1. verifies the ledger;
2. checks the binding;
3. applies any record the database has not applied yet (a ledger *ahead* after a rolled-back transaction);
4. appends to a ledger that must be **exactly** at the anchor (`LEDGER_TRUNCATED` if behind, `LEDGER_AHEAD` if ahead);
5. advances the anchor.

Further rules:
* The ledger itself refuses an append without this expectation.
* The mirror requirement is stored in the binding at `ledger-init` (`mirror: true` is mandatory with `NODE_ENV=production`). Any process without a mirror is refused with `LEDGER_MIRROR_REQUIRED`.
* `reconcile` takes the lock before reading the ledger (P3-1: no false `LEDGER_TRUNCATED`).

**P2-1 (X1): the database credential alone reaches nothing.**
* Operator sessions:
  * The CLI opens an operator session **in the database** with `n0_admin_login(token)`. The token hash is checked by the database, and a failed login is audited by the database.
  * The session secret lives only in that backend's own setting, so another connection or a reused process id cannot borrow it.
  * Every row policy of `findfix_n0_admin` requires that session. Personal data is visible to ADMIN only, so `stats` is now ADMIN-only.
* Erasure:
  * An erasure is accepted (trigger `n0_entries_guard`) only in the transaction that advanced the anchor with the matching `erase` record, for **every** role.
  * An erased entry is final, including no un-erase by the owner.
  * Entries cannot be deleted.
  * The administration role cannot edit personal data and can insert only `WITHDRAWN` consents.
* Notices and the switch:
  * Non-draft privacy notices are immutable (only `ACTIVE → RETIRED`).
  * The collection switch only changes through `n0_admin_set_collection(open, approval_reference)` (ADMIN session; opening needs an ACTIVE processing notice and a decision reference).
* Audit:
  * The database stamps every audit row with the session's operator (client-supplied names are overwritten), `db_user`, `db_pid` and `client_addr`.
  * The runtime may write only `system`/`scheduler`.
  * Every row the administration role changes is also audited by a trigger (`db_write`: table, operation, reference).
  * The role has no access to operator token hashes, sessions or rate-limit counters.
* CLI changes:
  * `collection on --confirm-founder-approval <decision reference>`.
  * `erase … --reason <CODE> [--case <ticket id>]`, with codes `SUBJECT_REQUEST_EMAIL|SUBJECT_REQUEST_PHONE|SUBJECT_REQUEST_WRITTEN|LEGAL_REQUIREMENT|DUPLICATE_ENTRY|TEST_DATA`. Free text is refused (P3-6).

**P2-2 (H3, H4, ACL1): Windows ACLs are rebuilt, not amended.**
* `fs-secure.js` runs `icacls /reset` (drops every explicit entry, foreign ones included), then inheritance removal and grants for the current user's **SID** and SYSTEM.
* `aclProblems` reads the SDDL (`icacls /save`) and accepts only those two SIDs. Directory DACLs must be protected. The check works regardless of account names or language.
* Export and key files are created empty, restricted and verified **before** data is written (P3-7).

**P2-3 (CFG14): no production control depends on the `NODE_ENV` label alone.**
* `development`/`test` is allowed only with a local `http://127.0.0.1` origin. Any other origin must run as production, with Turnstile, the edge key, the mirror and no OTP sandbox.
* `readiness` reports the service profile as a technical check.
* Trusted proxy entries are at most one /24 (IPv4) or /64 (IPv6) (P3-8).

**P2-4 (X2): ledger v3 uses asymmetric signatures.**
* Ed25519 keys:
  * `N0_LEDGER_VERIFY_KEYS` holds public keys, oldest first; the **last** is the active key. Every host needs it.
  * `N0_LEDGER_SIGNING_KEYS` holds private seeds, only on the N0 service and the ADMIN host (two entries only while rotating).
  * VIEWER commands load no private key. The v2 HMAC variables are refused.
* The genesis carries a random 256-bit nonce that exists only in the ledger and its mirror. The binding stores the identity, the genesis signature and the mirror flag (no time), so a lost genesis cannot be rebuilt, even by a signing-key holder.
* Checkpoints must be signed by the active key. A ledger whose chain ends with another key (a copy from before a rotation) is refused with `LEDGER_KEY_NOT_ACTIVE`.
* Records have one canonical encoding: blank lines, CR and extra fields are refused (P3-5). Checkpoint shape is validated before its signature.

**Key generation and rotation:**
* `node scripts/n0-provision.js ledger-keygen <KID> --out <file>` writes the private seed only to a new owner-only file and prints the public key.
* To rotate:
  1. Append the new public key to `N0_LEDGER_VERIFY_KEYS`.
  2. Put the old and new seeds into `N0_LEDGER_SIGNING_KEYS` on the ADMIN host.
  3. Run `n0:admin -- ledger-rotate <NEWKID> --confirm-key-rotation`.
  4. Update the service environment and restart. A process still on the old configuration stops with `LEDGER_KEY_NOT_ACTIVE`.
  5. Remove the old private seed everywhere and keep its public key.

**Local database:** the synthetic local `findfix_n0` (0 entries) was moved to v3. Its v2 binding was removed with an audit row `ledger_v2_retired`, and the v2 ledger, checkpoint and `.env.n0` copy were kept in `.local/n0-ledger-v2-retired-2026-12-02` (owner-only). It was then re-provisioned and `ledger-init` was run. The admin role's connection limit is back to the provisioned 4, and tests no longer change cluster-wide role attributes (P3-9).

**Not changed (open, documented):**
* P3-2: the edge signature has no nonce and no body digest. That would change the website contract and needs coordination.
* P3-3: the lock uses mtime eviction and a synchronous wait.
* P3-4: there is no repair tool for a torn line or mirror divergence; both stay fail-closed and need manual repair from the backup.

**Residual risks (Founder):**
* R-1: a coherent rollback of database + ledger + checkpoint + mirror is undetectable without WORM storage (D14).
* R-2: custody of the signing keys (D14).
* R-3: OTP capacity can be exhausted with farmed Turnstile tokens.
* R-4: the Turnstile notice wording.
* R-5: the host is assumed single-tenant.
* R-6: a mirror outage stops erasures.
* Also: the database owner (superuser) remains a root of trust, because it can disable triggers.

## 12. Verified privacy operations (FF-N0-SEC-FIX-001)

Migration `n0_004_verified_privacy.sql` is forward-only. `n0_003` was applied in the existing local N0 environment. N0 database owner, verifier, runtime and admin use separate credentials. The verifier runs under its own service account and has only public ledger keys, read-only access to the ledger/checkpoint/mirror and the `findfix_n0_verifier` DB credential. Use separate storage access controls so runtime/admin cannot replace the verifier's mirror view or read its credential. The local fixture shares the host and uses a synthetic mirror.

- Provision the verifier role with `N0_VERIFIER_DATABASE_URL` in the owner provisioning environment. Supply that URL, `N0_VERIFIER_PORT`, `N0_DATABASE_NAME`, `N0_IDENTITY_ID`, `N0_LEDGER_VERIFY_KEYS` and ledger/checkpoint/mirror paths to `npm run n0:verifier` under the verifier service account. Use the read-only views of durable storage. The verifier requires a mirror outside synthetic tests. Runtime and CLI receive only an endpoint such as `N0_VERIFIER_URL=http://127.0.0.1:3301/verify` plus their existing role-specific configuration.
- The verifier reads the complete signed chain and signed checkpoint using public keys. It confirms the mirror and database binding, then makes immutable evidence available to that database. The caller-supplied ledger attributes are matched to that evidence inside the privacy transaction. The anchor requires the immediately previous head and sequence. A deferred database check couples committed erasures and withdrawals with their verified evidence. Independent records already published can be reused after a SQL rollback, subject to the same chain and transaction checks.
- The ADMIN operation is `withdraw-marketing --ref REFCODE`. A processing withdrawal uses the existing erasure path. Subject management and retention use the same guards. Recovery replays withdrawals and erasures before startup and refuses consent-dependent reads while a durable operation is pending. It never reconstructs a missing marketing grant from the ledger alone. Retry replays the existing record, and a completed withdrawal is a no-op.
- For rotation, prepare the new public key in the verifier and writer first, quiesce writers and reconcile pending operations before rotating. During the staged key change a mismatch fails closed. For crash recovery after both ledger copies have a complete signed append, restart/reconcile with the durable files. An older signed checkpoint must still match the exact prefix. If a file or checkpoint was only partly written, restore the matching artefacts and reconcile before reopening. A coherent rollback of all artefacts still requires the independent WORM and custody controls in D14.
- For an old pre-remediation N0 backup, apply the forward migration while the service is stopped. Any legacy withdrawal that never reached the ledger requires audit reconciliation before a real rollout. The migration cannot reconstruct such an event from an earlier dump. Exercise the actual WORM and service-account separation on the approved target before launch.

For the local development cluster, provision with `node --env-file=.env.n0 --env-file=.env.n0-verifier scripts/n0-provision.js`, initialize the ledger only on a new database, and launch `node --env-file=.env.n0-verifier server/n0-verifier.js` in its own process before `npm run n0:start:local`. For disposable test clusters, `N0_TEST_ENV_FILE` selects a separate fixture containing the four synthetic database URLs. Do not share the combined provisioning file with the runtime.

## 8. Founder decisions still required
* Retention period and statuses.
* OTP provider and budget.
* Privacy notice texts and legal review.
* CAPTCHA/Turnstile for residual OTP abuse.
* Where the ledger, its mirror and backups are stored, and who holds the Ed25519 signing keys (`N0_LEDGER_SIGNING_KEYS`).
* Production database instance and hosting.
* When to open collection.
