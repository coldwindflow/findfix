# N0 trust boundary: handoff for the independent re-review

Written for: the independent reviewer of FINDFIX-N0-FINAL-REMEDIATION. You are re-reviewing the fixes for your REJECT of 499b92a.

**Task:** FINDFIX-N0-TRUST-BOUNDARY-001
**Branch:** `feat/n0-trust-boundary` (from 499b92a). Commit 5e181f5 preserves your report and probes unchanged.

The fixes are author-tested only. Treat every claim below as a claim to verify.

**Your original probes** (`review/probe-*.js`) call the 499b92a API: HMAC `keys`, `init(identity, kid)`, and `append` without an expectation. They will not run unchanged against v3; they are kept as the record of the failures. The executable regression for each failed probe ID is listed below.

| Finding / probe | Root cause addressed at | Regression |
|---|---|---|
| P1-1 R9, R9b | `n0-migrations/n0_003_trust_boundary.sql` (`n0_state` SELECT-only for both roles; `n0_advance_anchor` chained +1; `n0_state_guard`; truncate guard); `server/n0-privileges.js` | `test/isolated/n0-trust-boundary.test.js` "R9 / R9b" |
| P1-2 C2 | `server/n0-reconcile.js` `ledgeredAppend` (lock, verify, binding, catch-up, append at the anchor); `server/n0-ledger.js` `append(..., expect)` (`LEDGER_TRUNCATED` / `LEDGER_AHEAD`); `bindLedger` stores `mirror` | "C2 and P1-2" (C2, mirror requirement, ledger ahead, P3-1 race) |
| P2-1 X1, A1, A1b | `n0_003`: operator sessions (`n0_admin_login`, `n0_admin_session`), session-gated policies, `n0_entries_guard` (erase only with the anchor record of the same transaction; erased rows final; no DELETE), `n0_notice_guard`, `n0_audit_stamp`, `n0_admin_write_audit`, `n0_admin_set_collection`; `scripts/n0-admin.js` | "X1 and P2-1" |
| P2-2 H3, H4, ACL1 | `server/fs-secure.js` (`icacls /reset`, then protect with the user SID and SYSTEM; SDDL allow-list) | "H3 / H4 / ACL1" (Windows) |
| P2-3 CFG14 | `server/n0-config.js` (non-production modes only with `http://127.0.0.1`); readiness profile check | `test/n0-config.test.js` "CFG14" |
| P2-4 X2, E7 | `server/n0-ledger.js` v3: Ed25519, genesis nonce, active key = last verification key, checkpoint signed by the active key, `LEDGER_KEY_NOT_ACTIVE`; `server/n0-config.js` verification and signing keys | "X2 and P2-4" |
| P3-1 | `reconcile` reads the ledger after taking the lock | "C2 and P1-2" › P3-1 |
| P3-5 | canonical record encoding; checkpoint shape validated before its signature | `n0-hardening` tamper subtest, plus by construction |
| P3-6 | erase reason codes, plus an optional ticket id | "X1 and P2-1" › free-text |
| P3-7 | export and key files are created empty, restricted and verified before any data is written | `n0-final-remediation` admin test (`aclProblems` on exports) |
| P3-8 | proxy entries at most /24 (IPv4) or /64 (IPv6) | `test/n0-config.test.js` |
| P3-9 | tests no longer change cluster-wide role attributes; temp ledger directories are removed at exit; local admin role connection limit restored to 4 | none (hygiene) |

**Open (not changed):**
- P3-2: the edge signature has no nonce and no body digest. Fixing it changes the website contract.
- P3-3: the lock uses mtime eviction and a synchronous wait.
- P3-4: there is no repair tool for a torn line or mirror divergence.

**Residual risks R-1 to R-6** are unchanged and need Founder decisions. Two roots of trust remain by design: the database owner (superuser), and the holder of the signing key.

**Where to start:** `docs/N0_HARDENING.md` §11.

**Commands** (Node 22; the N0 cluster `.env.n0` is required):
```
export PORT=3281 APP_ORIGIN=http://127.0.0.1:3281
node --env-file=.env scripts/test-files.js test/isolated/n0-edge.test.js test/isolated/n0-final-remediation.test.js test/isolated/n0-hardening.test.js test/isolated/n0-trust-boundary.test.js
node --env-file=.env --test test/n0-config.test.js
node --env-file=.env --test test/review/n0-ledger-loss.test.js
```
