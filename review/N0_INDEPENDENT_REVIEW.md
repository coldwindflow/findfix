# N0 final remediation: independent security and privacy review

**TASK:** independent review of FINDFIX-N0-FINAL-REMEDIATION
**Reviewer:** Claude Code. Independent; did not take part in the build.
**Date:** 2026-12-02
**Status:** REVIEW COMPLETE. Recommendation: **REJECT** the remediation scope as delivered. Two P1 findings defeat stated remediation requirements. Targeted re-review after the fixes listed below.
**This is a review recommendation only. No gate, approval or acceptance is granted by this document.**

## 1. Scope and method

| Item | Value |
|---|---|
| Implementation repo | `C:\Projects\FindFix-N0H`, branch `feat/n0-final-remediation` |
| Reviewed commit | `499b92a`. Range `60227ec..499b92a` (27 files, +953/-167) plus the N0 code it relies on (`acquisition.js`, `waitlist-admin.js`, `n0.js`, `auth.js` rateLimit, migrations `048`, `056`, `n0_001`) |
| Review worktree | `C:\Projects\FindFix-N0R`, detached at `499b92a`. `node_modules` is a junction to the implementation repo; `.env`/`.env.n0` are copied (git-ignored, never displayed) |
| Runtime | Node **22.23.5** (`C:/Projects/FindFix/.local/runtime/node_modules/node/bin/node.exe`), PostgreSQL 18, dedicated N0 cluster `127.0.0.1:55433`. Windows 11 host |
| Data | Synthetic only. Disposable `findfix_n0_t_*` databases and temp ledger dirs, all dropped/removed (section 9) |
| Criteria | `TASKS.md`/`HANDOFF.md`/`DECISIONS.md` N0 entries, `docs/N0_HARDENING.md` §2/§4/§9/§10, `docs/N0_PREREGISTRATION.md` §12, `RELEASE_GATES.md` N0 rows, skills `quality-review` and `release-gate` |

**Method.**
- Read every file in the range critically.
- Wrote four independent probes under `review/`. They exercise the real `server/n0-main.js` start-up (spawned), the real HTTP edge (`createN0App`, signed requests), the real CLI (`scripts/n0-admin.js run`), real provisioning (`ledgerInit`) and direct SQL as each role, with `pg_dump`/`pg_restore` backups.
- Ran the existing N0 suites as a cross-check.
- Author reports, `TEST_EVIDENCE.md` and the docs were treated as claims.

Probe files (all in `C:\Projects\FindFix-N0R\review\`), each with a `*.result.json`:

| Probe | Covers |
|---|---|
| `probe-ledger.js` (+ `probe-ledger-worker.js`) | Filesystem ledger attacks, rotation, multi-process concurrency, lock, Windows ACL |
| `probe-db.js` | Required regression, every rollback combination, real start-up, admin/runtime role SQL, CLI erase, reconcile races, start-up ACL |
| `probe-edge.js` | Production config, signed ingress, rate-limit buckets, Turnstile (local synthetic siteverify only) |
| `probe-extra.js` | Unledgered admin erase, genesis reconstruction by a ledger-key holder |
| `check-leftovers.js` | Cleanup verification |

## 2. Summary

**Reproduced and holding:**
- The **required regression** holds. Delete a registration, lose the ledger, restore an older `pg_dump`: the real `n0-main` exits 1 with `LEDGER_MISSING` and never listens. Re-initialisation through provisioning is refused.
- Ledger tamper, torn, stale, identity, rotation and concurrency detection all work.
- Turnstile is server-side, fails closed, and no OTP is produced on any failure.
- Signed ingress holds. Forged headers are ignored. Buckets are per signed address.

**Not holding:**
- **P1-1:** the database binding that is supposed to make a lost ledger unrecoverable-by-reinit is an ordinary writable row. The restricted admin role, and even the public runtime role, can rewrite it. With the ledger keys, which every CLI environment holds, the deleted person is served again after an older restore. No owner credential, operator token or audit row is involved.
- **P1-2:** an erasure made through the CLI against a stale ledger copy is committed in the DB but never reaches the bound ledger. The anchor update silently ignores the regression. Nothing ever detects it, and a later older restore resurrects the person.
- **P2:**
  - The admin "token + credential" model is enforced only in CLI code.
  - Windows ACL hardening does not remove existing foreign ACEs and does not detect them.
  - All production controls hinge on the `NODE_ENV` label alone.
  - HMAC key custody makes verification capability equal to forging capability.

## 3. Remediation requirements, one by one

Probe IDs refer to the `*.result.json` files.

### Ledger

| Requirement | What I did | Observed | Verdict |
|---|---|---|---|
| Genesis bound to N0 identity | A15 swapped genesis id; D1/R6 ledger of another identity (FS and real start) | `LEDGER_TAMPERED`; `LEDGER_IDENTITY_MISMATCH`, start exit 1 | PASS |
| Missing / empty / mismatched / truncated / corrupted rejected | A1, A6–A16, A19–A23 (FS); R1, R1b, R2, R3, R7, R7b, R7c (real start) | All refused, never listened. R7c (checkpoint `{}`) is refused with the wrong code `LEDGER_KEY_UNAVAILABLE` (P3-5) | PASS |
| Only explicit initialisation by an authorised operator | R1c: provisioning `ledgerInit` on a restored bound DB. R5: library `init()` in fresh dirs. **R9/R9b:** binding rewritten by the admin and runtime roles. **X2:** genesis rebuilt by a key holder | R1c `LEDGER_BINDING_MISMATCH`, no file created; R5 refused. **R9: start listened, deleted person present. R9b: runtime `UPDATE` OK. X2: genesis recovered in 171 HMACs, start listened, deleted person present** | **FAIL** (P1-1, P2-4) |
| DB and ledger identity both checked | `preflight` (n0_identity) + ledger identity + binding: R6, R5 | Refused | PASS for honest artefacts; binding integrity: see P1-1 |
| Independent durable checkpoint detects stale ledgers | A23, R2 (older ledger + current checkpoint); D2 (foreign checkpoint) | `LEDGER_STALE` | PASS |
| Older ledger **and** older checkpoint | R3 (current DB) → `LEDGER_TRUNCATED`. R4 (older DB, no mirror) → **listens, deleted person present**. C1 (current mirror) → `LEDGER_MIRROR_MISMATCH`. C2 (all three artefacts older) → accepted | Detected via DB anchor or mirror only | PASS for the design; residual R-1 |
| Key rotation preserves history; removing old key fails safely | E1–E9; existing suite | History verifies; missing old or new key → `LEDGER_KEY_UNAVAILABLE`; retired key cannot sign post-rotation records (E6) but **can** sign checkpoints (E7) | PASS (P2-4 note) |
| Durability | Code: `fsync` on append and checkpoint tmp, atomic rename with retry, no directory fsync on Windows. F1: 4 processes × 40 appends + verifier | Chain of 161, unique refs. Crash windows: C3/C4 (P3-4); lock eviction G1 (P3-3). POSIX path NOT RUN | PASS (Windows) / NOT VERIFIABLE LOCALLY (POSIX) |
| ACLs enforced | H1/H2 fresh dirs; **H3/H4/ACL1** restored dir with explicit foreign ACEs; live dirs inspected read-only | Fresh: owner + SYSTEM only. **Explicit LOCAL SERVICE / NETWORK SERVICE / Everyone ACEs survive `secureDir`/`secureFile`; `aclProblems` misses all but "Everyone"; start-up accepts.** Live `.local\n0-ledger` and `.local\n0-checkpoint`: SYSTEM + ADMIN only | **FAIL** (P2-2) |
| External append-only storage prepared | Code/config: mirror dir, byte-identical compare, required when `NODE_ENV=production` | Mirror detects divergence (C1, C3, C5). No WORM semantics in code (object storage cannot append); CLI never requires it (P1-2) | PARTIAL / NOT VERIFIABLE LOCALLY |

### Administration

| Requirement | What I did | Observed | Verdict |
|---|---|---|---|
| Erase is an authorised command with reason and operator | C1: no token / VIEWER / no reason / blank reason / wrong token | `DENIED`, `DENIED`, `REASON_REQUIRED`, `REASON_REQUIRED`, `DENIED`; ledger and audit written for OK | PASS (CLI only). **X1:** the same credential erases by direct SQL with no ledger record and no audit (P2-1) |
| Admin role restricted, not superuser | A2–A4 and the A1 matrix | No super, BYPASSRLS, membership, CREATE, SECURITY DEFINER, file read/COPY or SET ROLE. Core tables denied. **But:** reads all PII, modifies PII, un-erases rows, rewrites the ACTIVE privacy notice body, flips the collection switch, writes the ledger binding | PARTIAL (P1-1, P2-1) |
| Audit trail protected | A1: update / delete / truncate / disable trigger / `session_replication_role` | All `42501`. **A forged row `operator='founder'` is accepted and indistinguishable (A1b)** | PARTIAL (P2-1) |
| Windows ACLs on exports and ledger verified | Code: `writePrivate`; H3/H4 | Same ACL weakness as the ledger; export content written before restriction (P3-7) | **FAIL** (P2-2) |

### Turnstile

| Requirement | What I did | Observed | Verdict |
|---|---|---|---|
| Server-side verification before any OTP | T1–T19 against the real `createN0App` with a local synthetic siteverify; counted adapter sends and `waitlist_challenges` rows | Only T12 (valid) produced 1 OTP + 1 challenge; every failure 0/0 | PASS |
| Hostname and action checked | T4, T5, T10 | `HUMAN_CHECK_FAILED` | PASS |
| Invalid / expired / replayed rejected | T3, T6, T7, T8, T11, T13 | FAILED / EXPIRED / REPLAYED | PASS |
| Fails closed | T14 (500), T15 (HTML), T16 (>5 s), T17 (refused) | 503 `HUMAN_CHECK_UNAVAILABLE`, no OTP | PASS |
| Rate limits kept | Code: IP limit before the check; contact gap / daily / hourly / global after it. E18 | Kept | PASS |
| Production refuses misconfiguration | CFG1, CFG2, CFG3, CFG11 | Refused. **CFG14: same public https origin with `NODE_ENV=development` runs with no Turnstile** | PASS with `NODE_ENV=production` only (P2-3) |
| Synthetic verification only in isolated tests | CFG2, CFG12 | Refused in production; loopback-only otherwise | PASS |

### Trusted ingress / client IP

| Requirement | What I did | Observed | Verdict |
|---|---|---|---|
| Edge contract authenticated | E1–E15 | All forged/expired/±61 s/other path/query/address/key/duplicate-header cases 401. Valid 200 | PASS |
| Direct-origin requests blocked | E1, E2; config forces loopback listen | 401 before any route; `/healthz` open (status only) | PASS |
| Spoofed X-Forwarded-For / CF-Connecting-IP ignored | E2, E18 (A's requests with B's headers stay in A's bucket), T18 (remoteip = signed IP) | Ignored | PASS |
| No broad trust-proxy | CFG10 `0.0.0.0/0` refused; CFG13 `/8` accepted; trust proxy still mandatory in production though unused | Minor (P3-8) | PASS |
| Independent per-client buckets | E18, E19 (IPv6 /64 variants merge, next /64 independent) | As designed | PASS |
| Replay inside 60 s | E17: one captured header set reused with 3 different bodies | Accepted (no nonce; body, Host and Origin unbound). Exposure limited to parties that see edge→origin headers | P3-2 |

## 4. Required regression and critical scenarios

All rows use a real spawned `n0-main` unless marked FS (filesystem only).

| # | Scenario | Result | Verdict |
|---|---|---|---|
| R0 | Subject deletes via the signed public `/manage` request; ledger seq 2 = DB anchor | 200 deleted; unsigned 401 | PASS |
| **R1** | **Delete → lose ledger (checkpoint kept) → restore older pg_dump → start** | **exit 1 `LEDGER_MISSING`, never listened, restored DB untouched** | **PASS** |
| R1b | Ledger dir and checkpoint both lost | exit 1, never listened | PASS |
| R1c | `ledger-init` after total loss on the restored DB | `LEDGER_BINDING_MISMATCH`, no file created | PASS |
| R2 | Older ledger + current checkpoint + older DB | `LEDGER_STALE` | PASS |
| R3 | Older ledger + older checkpoint + current DB | `LEDGER_TRUNCATED` (anchor) | PASS |
| R4 | Older ledger + older checkpoint + older DB, no mirror | Listens; deleted person present | Residual R-1 (design) |
| C1 (FS) | Older ledger + older checkpoint, current mirror | `LEDGER_MIRROR_MISMATCH` | PASS |
| C2 (FS) | All three artefacts older | Accepted | Residual R-1 |
| R5 | Fresh re-initialised ledger (same identity and key) | `LEDGER_BINDING_MISMATCH` | PASS |
| R6 | Ledger of another identity | `LEDGER_IDENTITY_MISMATCH` | PASS |
| R7, R7b, R7c | Torn line / bit flip / checkpoint `{}` | `TORN_WRITE` / `TAMPERED` / `KEY_UNAVAILABLE` (wrong code) | PASS (P3-5) |
| A7–A16 (FS) | Torn, empty, bit flips, reorder, duplicate, garbage, forged/removed genesis | All refused | PASS |
| R8 | Recovery: restore the current ledger backup + older DB | Reconciled before serving; person erased | PASS |
| **R9** | **Lost ledger + older restore; admin DB role (no token) rewrites `n0_state.ledger_genesis` to a fresh ledger** | **Listens, serves config, deleted person present; no audit row** | **FAIL (P1-1)** |
| **R9b** | **Runtime role `UPDATE n0_state … ledger_genesis` without signed context** | **OK:1** | **FAIL (P1-1)** |
| **X2** | **Key holder rebuilds the lost genesis from `ledger_genesis.at` (read-only DB) and starts on an older backup without anchor** | **171 HMACs; listens; deleted person present** | **FAIL (P2-4)** |
| E1–E9 (FS) | Rotation; old/new key removed; forged post-rotation record | Verified / `KEY_UNAVAILABLE` / `TAMPERED` | PASS |
| F1 (FS) | 4 processes × 40 concurrent appends + verifier | 161 records, chain intact | PASS |
| K1 | 6 erasures racing 4 reconciliations (system + admin) | All erased, final reconcile idempotent; **4/4 reconciles reported spurious `LEDGER_TRUNCATED`** | PASS (P3-1) |
| Existing | Repeated/concurrent reconciliation (`n0-final-remediation`, `n0-hardening`) | Pass | PASS |
| **C2-CLI** | **CLI erase with `N0_LEDGER_DIR`/`N0_CHECKPOINT_DIR` pointing at a stale copy** | **Erase accepted; real ledger lacks the record; real start on current DB OK; after restoring a pre-erase dump the server listens with the person's PII** | **FAIL (P1-2)** |

## 5. Findings by severity

### P1-1: The ledger binding and anchor are writable by the admin and runtime roles; the lost-ledger control can be bypassed

**Where:**
- `n0-migrations/n0_001_admin.sql:8` creates `n0_state` with no RLS, guard trigger or key restriction.
- `server/n0-privileges.js:5` (RUNTIME) and `:10` (ADMIN) grant `n0_state: SELECT,INSERT,UPDATE`.
- `server/n0-reconcile.js:12-18` trusts whatever `ledger_genesis` and `ledger_anchor` say.

**Scenario:**
1. The ledger (and checkpoint) is lost, and an older backup is restored.
2. Start-up correctly refuses.
3. An operator holding only `N0_ADMIN_DATABASE_URL` and `N0_LEDGER_KEYS` (both mandatory in every CLI environment) creates a fresh ledger with the library and runs `UPDATE n0_state SET value=… WHERE key='ledger_genesis'`.
4. Start-up accepts. Deleted registrations from the older backup are served again.

This needs no owner credential and no operator token, and leaves no audit row. The public-facing runtime role (`findfix_app`) can perform the same write.

**Evidence:** `probe-db.js` R9 (listened, config 200, `VICTIM01` PII present) and R9b (`OK:1`).

**Mitigation present:** in production a surviving WORM mirror would still produce `LEDGER_MIRROR_MISMATCH`. Outside production, or if the mirror is lost too, there is no barrier.

**Remediation:**
- Revoke INSERT/UPDATE on `n0_state` from both roles.
- Make `ledger_genesis` writable only by the owner during `ledger-init`: a trigger rejecting UPDATE/DELETE of that key for any other `current_user`.
- Move the anchor to owner-owned SECURITY DEFINER functions (`n0_advance_anchor(seq, head)` that raises on a non-advancing seq), or to an append-only anchor table.
- Extend `isolationProblems` to fail on any write privilege on the binding.
- Add R9/R9b as regression tests.

### P1-2: CLI erasures can bypass the bound ledger silently and permanently

**Where:**
- `scripts/n0-admin.js:106-123` (`erase`) and `:130-142` (`purge`, `maintenance`) append to whatever ledger the CLI environment names, without `checkBinding`.
- `server/waitlist-admin.js:14`: the anchor upsert's `WHERE seq < EXCLUDED.seq` silently affects 0 rows when the appended seq does not advance.
- `server/n0-config.js:32` (`ledgerFromEnv`) never requires a mirror, so the CLI never enforces the production mirror.

**Scenario:**
1. The CLI runs with `N0_LEDGER_DIR`/`N0_CHECKPOINT_DIR` pointing at an older copy, for example on an operator host or a synced folder.
2. `erase --ref X --reason …` succeeds and the DB row is erased.
3. The record lands in the copy. The anchor is not moved.
4. The real ledger never learns of the erasure, and every later start-up passes.
5. Restoring any backup taken before the erase resurrects X.

A CLI environment without `N0_LEDGER_MIRROR_DIR` behaves similarly against a production mirror: it appends to the ledger only, which diverges the mirror and stops all erasures and the next start-up (code inspection; fail-closed but an outage).

**Evidence:** `probe-db.js` C2: erase ACCEPTED; real ledger has record = false; real start on the current DB listened; after restoring the pre-erase dump the server listened with VICTIM03 PII present.

**Remediation:**
- Inside the erasure transaction, lock the anchor row (`SELECT … FOR UPDATE`) before appending.
- Verify that the ledger being appended to contains the anchor at its position (`checkBinding`).
- After appending, require that the anchor update advanced; raise otherwise.
- The CLI must refuse to write unless the binding verifies.
- The mirror requirement must come from persistent state (for example a `mirror_required` flag in `n0_identity`/`n0_state`), not from per-process environment.

### P2-1: The operator token and audit are enforced only in CLI code; the admin DB credential alone gives unaudited access

**Where:**
- `scripts/n0-admin.js:32-35, 56-59`: the token is checked client-side.
- `n0-migrations/n0_002_admin_role.sql:9-13`: `FOR ALL … USING(true) WITH CHECK(true)` policies.
- `server/n0-privileges.js:9`: `privacy_notices: SELECT,INSERT,UPDATE`, `waitlist_entries: SELECT,UPDATE`.
- `n0_001_admin.sql:6`: free-text `operator` column.

**Evidence:** `probe-db.js` A1 matrix and A1b; `probe-extra.js` X1. Using `psql`/`pg` directly as `findfix_n0_admin` with no token:

| Action | Result |
|---|---|
| Read all PII | OK |
| Modify PII | OK |
| Un-erase a row (fabricated data) | OK |
| Erase without a ledger record or audit (X1) | OK |
| Rewrite the body of the ACTIVE privacy notice (no immutability trigger, A6) | OK |
| Open collection without `--confirm-founder-approval` | OK (switch history records only `session_user`) |
| Insert a forged audit row `operator='founder'` | OK, indistinguishable |
| UPDATE/DELETE/TRUNCATE the audit, disable its trigger, `session_replication_role` | Refused (`42501`) |

The docs claim (§2) "requires both an operator token and the credential" and "every attempt is written to the append-only audit". At the database level both are contradicted.

**Remediation:**
- Expose admin operations only through owner-owned SECURITY DEFINER functions that take the token, verify its hash and write the audit row themselves. Grant the role EXECUTE only, with no direct DML.
- At minimum:
  - an immutability trigger on non-DRAFT `privacy_notices`
  - a trigger forbidding un-erase and partial PII changes
  - an audit trigger stamping `session_user`, backend pid and `inet_client_addr()`

### P2-2: Windows owner-only ACLs are not enforced or verified as claimed

**Where:**
- `server/fs-secure.js:9`: `icacls /inheritance:r /grant:r` replaces ACEs only for the two named principals; other explicit ACEs remain.
- `server/fs-secure.js:17-24`: `aclProblems` is a deny-list of four English group names; any other principal passes (and localised group names would always pass).
- Used by `n0-main.js` `ledgerAclProblems` at start and by `n0-admin.js:67-73` for exports.

**Scenario:** a ledger or checkpoint restored from backup, or a directory pre-created by an installer, carries an explicit ACE for another account or service. Start-up re-applies the "protection", reports `[]` and serves.

**Evidence:**
- `probe-ledger.js` H3/H4: LOCAL SERVICE, NETWORK SERVICE and Everyone ACEs remain after `secureDir`/`secureFile`; `aclProblems` reports only "Everyone".
- `probe-db.js` ACL1: `ledgerAclProblems(enforce)` returns `[]` while NETWORK SERVICE keeps read access.
- Live `.local` dirs are currently owner + SYSTEM only (read-only inspection).

**Remediation:**
- Build a fresh DACL (PowerShell `Set-Acl` with `SetAccessRuleProtection($true,$false)` and only the owner SID + SYSTEM, or `icacls /reset` followed by `/inheritance:r /grant:r` and an explicit `/remove` of every other SID).
- Verify with an allow-list of SIDs (`Get-Acl` / `icacls /save`), not names.

### P2-3: Production safety depends solely on `NODE_ENV`

**Where:** `server/n0-config.js:56` (`production = mode === "production"`). Every mandatory control is gated on it (`:42`, `:85`, `:88`, `:102`).

**Scenario:** a deployment with a real `https://` domain origin and `NODE_ENV=development` (typo, copied env, debug session) starts with:
- no Turnstile
- no edge authentication (forwarding headers via the explicit proxy list instead)
- no mirror
- the OTP sandbox file allowed, so OTP codes are written to disk
- no trusted-proxy requirement

**Evidence:** `probe-edge.js` CFG14 ACCEPTED (`edgeKey=null, turnstile=null, mirror=null`).

**Remediation:** treat any non-loopback or https domain origin as production (refuse `development`/`test` unless the origin is `http://127.0.0.1`). Report the mode and absent controls as FAIL in `readiness`.

### P2-4: Ledger key custody; HMAC verification equals forging

**Where:**
- `server/n0-config.js:32-38`: every CLI command, including VIEWER `ledger-verify`/`readiness`, needs `N0_LEDGER_KEYS`.
- `server/n0-ledger.js:35, 57`: the checkpoint MAC is accepted with any keyring key, including retired ones (E7).
- `n0-reconcile.js:54`: `ledger_genesis.at` is stored next to the genesis MAC, and the genesis contains no secret nonce.

**Scenario:** after ledger and checkpoint loss and an older backup taken before the first privacy operation (no anchor), any key holder with read access rebuilds a genesis byte-identical to the lost one, plus a checkpoint, and the service starts with deleted people present.

**Evidence:** `probe-extra.js` X2: genesis recovered in 171 HMACs, original `t` matched, start listened, deleted person present. The threat model lists the keys as a trusted root, but the CLI design spreads that root to every operator.

**Remediation:**
- Use asymmetric signatures (Ed25519): the private key only in the N0 service or HSM, the public key for verifiers. The CLI writes through a signer.
- Add a random nonce to the genesis.
- Do not store the binding time at millisecond precision.
- Require the checkpoint to be signed by the chain's current kid.

### P3 findings

| ID | Finding | Evidence | Remediation |
|---|---|---|---|
| P3-1 | `reconcile` verifies the ledger outside the DB transaction (`server/n0-reconcile.js:20` vs `:25-26`). A concurrent erasure moves the anchor in between, giving a spurious `LEDGER_TRUNCATED` for CLI `reconcile`/`ledger-verify`/readiness on a live system, or a start-up during a CLI erase. Fail-closed, but invites an operator "fix" (see P1-1) | K1: 4/4 | Take the anchor lock first, then verify the ledger inside the transaction |
| P3-2 | Edge signature (`server/edge-auth.js:11-17`): no nonce, body/Host/Origin unbound, ±60 s window | E17 | Add a nonce plus a short replay cache, and a body digest |
| P3-3 | Lock (`server/n0-ledger.js:86-99`): mtime-based 15 s eviction with no heartbeat; `Atomics.wait` blocks the event loop up to 15 s; the whole ledger is re-verified on every append (O(n) on the event loop) | G1 | Heartbeat or OS lock; async I/O; incremental verify |
| P3-4 | Ledger → mirror → checkpoint writes are not atomic (`server/n0-ledger.js:103-109`). A crash or mirror I/O error between them blocks all erasures and start-up until manual repair; no repair tool or runbook for torn line or mirror divergence | C3/C4 | Documented, verified repair procedure |
| P3-5 | Wrong diagnostic: checkpoint `{}` → `LEDGER_KEY_UNAVAILABLE`, which points operators at keys instead of the checkpoint. Non-canonical ledgers (blank lines, CRLF) verify | R7c, A17/A18 | Validate checkpoint shape before MAC; reject non-canonical lines |
| P3-6 | Free-text `--reason` (may contain personal data) is stored in the append-only, un-erasable `n0_admin_audit` and in `waitlist_events` (`scripts/n0-admin.js:118, 121`) | C3: an e-mail persisted | Reason codes, or a hash of the text |
| P3-7 | Export TOCTOU (`scripts/n0-admin.js:69-70`): PII is written before the ACL is restricted, so the file briefly carries the inherited ACL and an opened handle keeps access | Code inspection | Create empty, restrict, then write |
| P3-8 | `proxyEntry` accepts IPv4 `/8` despite "very wide ranges are refused" (`server/n0-config.js:19`). The trusted-proxy list is still mandatory in production although the signed address replaces `req.ip` | CFG13 | Drop the requirement when the edge key is set, or tighten to ≥/24 |
| P3-9 | Test hygiene. `test/isolated/n0-support.js:37` alters the **cluster-wide** role `findfix_n0_admin` (`CONNECTION LIMIT 8` vs provisioned 4; the live N0 cluster now shows 8). The existing N0 suites leak 4 temp ledger dirs per run (16 pre-existing remain in `%TEMP%`; the 8 from my runs were removed). On this host `node` on PATH resolves to Node 25.9, not 22 | `check-leftovers.js` | Use a per-test role or restore the attribute; clean all ledger setups; pin the runner to the project Node |

## 6. Claims contradicted, and claims not reproduced

**Contradicted:**
1. `docs/N0_HARDENING.md` §4 and DECISIONS 2026-12-02 (1) say "only `ledger-init` creates a genesis and binds it to the database … re-initialising is refused by design". Contradicted: R9, R9b, X2.
2. §2 says the CLI requires "both an operator token … and the restricted administration credential" and that "every attempt … is written to the append-only audit". This holds for the CLI binary only. At DB level the credential alone suffices and is unaudited (A1, X1). The audit can receive forged rows (A1b).
3. §2 and §9 say "owner-only ACLs (current user + SYSTEM, inheritance removed) are applied and verified". Contradicted for pre-existing explicit ACEs (H3, H4, ACL1).
4. The `n0-config.js` comment "very wide ranges … refused" does not hold for `/8` (CFG13).
5. "Production start-up refuses a misconfiguration" holds only when `NODE_ENV=production` (CFG14).

**Reproduced:**
- the required regression
- stale, identity and torn-write detection
- repeated and concurrent reconciliation (idempotent)
- key rotation
- the restricted role has no superuser/BYPASSRLS/definers
- the audit cannot be altered
- Turnstile fail-closed with no OTP
- signed ingress with forged headers ignored
- independent buckets

**Not reproduced or not verifiable locally:**
- The website integration "84/84 against c01defd" was reported by another session and was **not** re-executed here; FindFix-Web was not touched.
- Real Cloudflare Turnstile semantics: no external calls were made.
- WORM mirror behaviour on real append-only storage.
- POSIX `chmod` and directory `fsync` paths (Windows host only).
- Production topology, TLS and the reverse proxy.
- `TEST_EVIDENCE.md` "isolated 51/51" includes marketplace isolated files I did not run. I ran only the N0 isolated files (36/36).

## 7. Commands and results

Runner: `N=C:/Projects/FindFix/.local/runtime/node_modules/node/bin/node.exe` (v22.23.5). cwd `C:\Projects\FindFix-N0R`. `PORT=3281 APP_ORIGIN=http://127.0.0.1:3281`.

| Command | Result |
|---|---|
| `$N --env-file=.env scripts/test-files.js test/isolated/n0-edge.test.js test/isolated/n0-final-remediation.test.js test/isolated/n0-hardening.test.js` | **36/36 PASS**, exit 0 (`review/run-isolated-node22.log`). An earlier accidental run under Node 25.9 was also 36/36 (`review/run-isolated.log`) |
| `$N --env-file=.env --test test/n0-config.test.js` | **5/5 PASS** (`review/run-config.log`) |
| `$N --env-file=.env --test test/review/n0-ledger-loss.test.js` | **1/1 PASS**, "REFUSED LEDGER_MISSING" (`review/run-ledger-loss.log`) |
| `$N review/probe-ledger.js` | 39 PASS, **2 FAIL** (H3, H4), 9 OBSERVED |
| `$N --env-file=.env review/probe-db.js` | 20 PASS, **4 FAIL** (R9, R9b, C2, ACL1), 7 OBSERVED. The probe also counted R7c as FAIL; reclassified to PASS (fail-closed, wrong code) / P3-5 |
| `$N --env-file=.env review/probe-edge.js` | 50 PASS, **1 FAIL** (CFG14), 3 OBSERVED |
| `$N --env-file=.env review/probe-extra.js` | **2 FAIL** (X1, X2) |

**NOT RUN:**
- marketplace isolated suites
- full shared integration suite
- browser E2E
- website integration
- load tests
- real OTP / Turnstile / Cloudflare
- POSIX host
- production or staging

## 8. Release gates and residual risks

**Gates:** N0 prelaunch is **CLOSED** (`RELEASE_GATES.md`), and so are N1, N2 and G0–G3. Nothing in this review opens or approves any gate. Founder decisions D13 (Turnstile) and D14 (ledger storage and key custody), the privacy-notice texts, legal basis, retention period, OTP provider and hosting all remain open. This review does not satisfy "independent security retest" for N0, because of the P1 findings.

**Residual risks the Founder needs to decide on, even after the fixes:**

- **R-1: total rollback.** A coherent rollback of the DB, ledger, checkpoint and mirror (R4/C2) is undetectable by design. The real guarantee is the mirror on WORM storage with retention (object lock, compliance mode). Object storage cannot "append", so the mirror format needs a design (for example one object per record). Decide storage, retention and who can delete (D14).
- **R-2: ledger key custody.** Until P2-4 is fixed, every operator environment holds keys that can forge history. Decide the custodian and HSM/secret-manager usage, and limit the CLI hosts.
- **R-3: OTP capacity.** The global hourly (100) and daily caps can be exhausted by human-solved or farmed Turnstile tokens across many addresses or IPv6 /64s. This is an availability risk, not a cost risk.
- **R-4: Turnstile privacy.** Turnstile sends visitor IP and browser signals to Cloudflare; the notice must say so (legal decision).
- **R-5: Windows host model.** The host is assumed single-tenant with the service account as the only principal. Administrators and the owner can always rewrite DACLs.
- **R-6: availability.** Mirror or storage outages make erasures fail closed until manual repair (P3-4). Accept, or provide tooling.

## 9. Recommendation

**REJECT** for the FINDFIX-N0-FINAL-REMEDIATION scope as delivered at `499b92a`.

The headline regression is genuinely fixed and much of the hardening is solid:
- ledger tamper / stale / identity / rotation detection
- Turnstile fail-closed
- signed ingress
- restricted role attributes

But the two properties the remediation exists to guarantee do not hold against the restricted roles and an ordinary CLI misconfiguration:
- a lost ledger cannot be papered over (P1-1)
- every committed erasure is in the bound ledger (P1-2)

**Minimum to re-review (targeted, not a full repeat):**
1. Fix P1-1 and P1-2, with regression tests R9, R9b and C2.
2. Fix P2-1, P2-2 and P2-3.
3. Fix P2-4, or record an explicit Founder risk acceptance for it.

If those land with tests, ACCEPT WITH CONDITIONS (residuals R-1..R-6 to Founder) is the likely outcome.

**Cleanup and record:**
- All disposable databases I created were dropped (`check-leftovers.js`: none remain).
- The 8 temp ledger dirs created by my runs of the existing suites were removed. The 16 pre-existing ones from earlier author runs remain.
- The live `findfix_n0` database, ledger, checkpoint and mirror were not touched (ACLs read only). The cluster-wide `findfix_n0_admin` connection limit is 8 (set by the test helper, P3-9), not restored by me.
- No implementation file was modified. Nothing was committed, pushed or merged. The worktree `C:\Projects\FindFix-N0R` is left in place with this report and the probes, uncommitted.
