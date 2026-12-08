# N0 pre-registration — target environment runbook (FF-SYS03-IMPLEMENT-001)

Status: **prepared, nothing installed.** No production configuration is changed by this document. Every step below needs the Founder / HQ authorization named in section 11 before it is run on a real host. All commands were exercised only on disposable synthetic databases (CI and local).

## 1. Shape of the deployment
```
visitor ─HTTPS─▶ Cloudflare (DNS, TLS, WAF) ─▶ Worker "findfix-n0-edge" (signs every request, N0_EDGE_KEY)
                                                  │  Cloudflare Tunnel (outbound only)
                                                  ▼
                                    host: findfix-n0 (separate from the Core/UAT host data)
   ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
   │ findfix-n0.service          user findfix-n0       127.0.0.1:3300   serves the page + 3 API routes (server/n0-main.js) │
   │ findfix-n0-verifier.service user findfix-n0-ver   127.0.0.1:3301   reads ledger/mirror READ-ONLY, publishes proofs   │
   │ PostgreSQL cluster/db findfix_n0_*   roles: owner (operator only), findfix_app, findfix_n0_admin, findfix_n0_verifier │
   │ ledger dir  | checkpoint dir (other volume) | mirror dir (append-only / WORM, other storage)                           │
   └──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```
* The N0 database is **never** the Core database (`app.findfix.net`, Public Beta, synthetic data). `n0-config` refuses any database name that is not `findfix_n0_*`, and the Beta guard of Core is untouched.
* One process serves the page and the three approved API routes (`GET /api/public/waitlist/config`, `POST /api/public/waitlist`, `POST /api/public/waitlist/manage`). The page files are an exact in-memory allowlist (`server/n0-site.js`); nothing else exists (404).
* Administration is the CLI `npm run n0:admin` on the host (restricted DB role + operator token), never a web console.

## 2. Accounts, credentials, files (names only — values are generated on the host, never committed or printed)
| Item | Owner / readable by | Notes |
|---|---|---|
| OS users `findfix-n0`, `findfix-n0-ver`, `findfix-n0-ops` | — | the verifier account cannot read the runtime env file and vice versa |
| `/etc/findfix-n0/n0.env` (0600, `findfix-n0`) | runtime | `DATABASE_URL` (findfix_app), `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY`, `N0_LEDGER_SIGNING_KEYS`, `N0_LEDGER_VERIFY_KEYS`, `N0_EDGE_KEY`, `N0_TURNSTILE_SECRET`, `N0_TURNSTILE_SITE_KEY`, OTP gateway vars, ledger/checkpoint/mirror paths, `N0_VERIFIER_URL=http://127.0.0.1:3301/verify`. **No** `N0_VERIFIER_DATABASE_URL`. |
| `/etc/findfix-n0/verifier.env` (0600, `findfix-n0-ver`) | verifier | `N0_VERIFIER_DATABASE_URL` (findfix_n0_verifier), `N0_VERIFIER_PORT`, `N0_DATABASE_NAME`, `N0_IDENTITY_ID`, `N0_LEDGER_VERIFY_KEYS` (public), ledger paths read-only. **No** signing key, owner/admin/runtime URLs (the process refuses to start if present). |
| `/etc/findfix-n0/ops.env` (0600, `findfix-n0-ops`) | operator CLI | `N0_ADMIN_DATABASE_URL`, `N0_ADMIN_TOKEN` (per operator), signing keys, `N0_OWNER_DATABASE_URL` only for provisioning |
Templates: `ops/n0/*.example`. Passwords ≥ 24 random characters, all different; the roles are checked at every start (`isolationProblems`).

## 3. Provisioning (once, on an empty cluster)
1. Create the dedicated database `findfix_n0_<suffix>`; run `node scripts/migrate.js` (core `migrations/`) then the N0 migrations `n0-migrations/n0_001 … n0_005` with the owner URL. Forward-only; there is no rollback after real data exists.
2. `node --env-file=<provision env> scripts/n0-provision.js` — creates/limits the runtime, admin and verifier roles and binds the database identity.
3. `n0-provision.js ledger-keygen LEDGER01 --out <file>` on the ops host; copy only the **public** key to `N0_LEDGER_VERIFY_KEYS` on every host.
4. `n0-provision.js ledger-init --confirm-new-ledger` (writes the genesis once, binds it to the database; refuses if a ledger exists).
5. `n0-provision.js operator <name> ADMIN|VIEWER` for each operator (token shown once).
6. Start `findfix-n0-verifier`, then `findfix-n0`. The edge refuses to serve until the ledger is reconciled with the database.
7. `npm run n0:admin -- readiness` (VIEWER or ADMIN): must show every technical check PASS; approval items are listed separately.

## 4. WORM / ledger verification
* The mirror directory is on **independent append-only storage** (Linux: `chattr +a` on the file and a separate mount; or object storage with Object Lock). The verifier mounts it read-only; the runtime can append but not rewrite.
* Evidence to collect before opening collection: (a) `lsattr <mirror>/erasures.ledger` shows `a`; (b) as the runtime user, `truncate -s 0` and `sed -i` on the mirror fail; (c) the checkpoint directory is on a different volume; (d) `npm run n0:admin -- ledger-verify` prints `ok` with the expected `seq`; (e) the readiness line "independent ledger verifier reachable" is PASS; (f) stopping the verifier makes a withdrawal request fail closed (503 `N0_LEDGER_VERIFIER_UNAVAILABLE`) and nothing is stored; restarting it lets the retry succeed.
* The database owner remains a root of trust (it can disable triggers). Restrict the owner credential to the operator host and audit it (`docs/N0_HARDENING.md` §12).

## 5. Collection is OFF by default
* A fresh database has `waitlist_collection_active=false`; no API can change it. Opening needs the operator CLI and a decision reference: `npm run n0:admin -- collection on --confirm-founder-approval <decision id>`; closing (`collection off`) needs no approval and also drops open challenges.
* The page reports "ยังไม่เปิดรับลงทะเบียน" until the switch is on, an ACTIVE `WAITLIST_PROCESSING` notice exists, the OTP provider is confirmed and Turnstile is configured.

## 6. Privacy notices and retention
* Draft with `notice-draft WAITLIST_PROCESSING <file>` (and optionally `WAITLIST_MARKETING`), activate with `notice-activate <id>`. The text is a **Founder/legal decision**; the repository ships none. The processing notice must state the Cloudflare Turnstile processing (IP and browser signals) and the e-mail processor.
* Retention: `N0_RETENTION_DAYS` and `N0_RETENTION_STATUSES` are unset by default (no automatic deletion); the Founder sets the period. Erasure on request: `erase --ref|--contact --reason <code>`; subject self-service on the page.

## 7. Backup and restore
* Backup unit = **database dump + ledger + checkpoint + mirror**, taken together: `pg_dump -Fc findfix_n0_<suffix>` and a copy of the three ledger locations. Keep dumps encrypted and off the host; they contain personal data.
* Restore rehearsal (on a different host/database, synthetic data): restore the dump, then `npm run n0:admin -- reconcile`. Verified by tests: a restored older dump has later withdrawals and erasures re-applied from the ledger and the service refuses to serve until reconciliation succeeds (`n0-final-remediation`, `n0-verified-privacy`, `n0-edge` backup/restore). Never restore without the matching ledger: start-up fails closed (`LEDGER_BINDING_MISMATCH`).
* After any restore, do not open collection until `reconcile` reports `records_applied` and `readiness` is clean.

## 8. Legacy consent reconciliation
* A **new** N0 database has no legacy data. If an N0 database that predates `n0_004` ever holds real data, stop the service, apply the forward migration, run `reconcile`, and review the audit for any withdrawal that never reached the ledger (the migration cannot reconstruct such an event). No real N0 database exists today, so this is a procedure only.

## 9. Service health
* Liveness: `GET http://127.0.0.1:3300/healthz` (local only; 503 until reconciled). Verifier: `POST http://127.0.0.1:3301/verify` returns 204 only after a successful verification.
* Watch: 5xx rate, `N0_LEDGER_VERIFIER_UNAVAILABLE`, `N0_PRIVACY_RECOVERY_REQUIRED` (a durable privacy operation is pending: run `reconcile`), OTP capacity (`OTP_CAPACITY_REACHED`), disk for the ledger volumes. Logs never contain contacts, codes or tokens.

## 10. Cloudflare routing proposal (not applied; the Founder performs the Cloudflare steps)
* Hostname: `register.findfix.net` (proposal; any subdomain of the approved domain works; `N0_PUBLIC_ORIGIN` and `N0_TURNSTILE_HOSTNAME` must equal it).
* DNS: proxied CNAME to the Tunnel; **Cloudflare Tunnel** (`cloudflared`) on the N0 host, ingress `n0-origin.findfix.net` → `http://127.0.0.1:3300` with `httpHostHeader: register.findfix.net` (the origin enforces the public host); no inbound port is opened. The Worker fetches `n0-origin.findfix.net` (Worker secret `ORIGIN`). Template: `ops/n0/cloudflared-config.example.yml`.
* **Worker** `findfix-n0-edge` on route `register.findfix.net/*` (template `ops/n0/cloudflare-worker.example.js`): forwards only GET/HEAD of the page allowlist and the three API routes, strips any client-supplied `X-FindFix-*`/`X-Forwarded-*` headers, adds `X-FindFix-Client-IP` (= `CF-Connecting-IP`), `X-FindFix-Edge-Ts` and the HMAC `X-FindFix-Edge-Sig` (secret `N0_EDGE_KEY` stored as a Worker secret). Without a valid signature the origin answers 401 for every path.
* Turnstile widget for the hostname with action `waitlist_otp` (site key → `N0_TURNSTILE_SITE_KEY`, secret → `N0_TURNSTILE_SECRET`). WAF: rate-limit rule on `POST /api/public/waitlist*` as a second layer.
* Core stays on `app.findfix.net` behind Cloudflare Access; neither CWF nor AEON hostnames are touched.

## 11. Gates before this runs on a real host (none given)
HQ authorization of the target host and deployment; Founder decisions: privacy notice text (legal review), OTP provider and budget, Turnstile account, domain/route, retention period, real-data approval **for the N0 database only**; independent review of migration `n0_005` and the new page/edge surface; Founder UAT of the page. Until then collection stays off and no real contact is accepted.

## 12. Synthetic UAT host (FF-SYS03-IMPLEMENT-001, HQ order of 2026-12-09)
Release `61d1a7ccdf5e63ea92cddee04f0a3e7658623223` on the Founder's server in its own namespace: `/opt/findfix-n0-uat`, `/etc/findfix-n0-uat` (root-only), PostgreSQL cluster `findfix_n0uat` on 127.0.0.1:5441 (database `findfix_n0_uat`, new, synthetic), users `findfix-n0`, `findfix-n0-ver`, `findfix-n0-edge`, units `findfix-n0-uat{,-verifier,-edge}`. Production runtime configuration (NODE_ENV=production). Installer and helpers: `ops/n0/uat/` (`install-uat.sh`, `start-uat.sh`, `uat-set-turnstile.sh`, `n0ctl`, `uat-edge.js`).
* **UAT-only substitutes, clearly outside the release:** `uat-edge.js` replaces the Cloudflare Worker (it signs requests with `N0_EDGE_KEY` using `CF-Connecting-IP`, strips client identity headers) and hosts a **synthetic mailbox** (HTTPS on loopback, private certificate) that is the OTP "e-mail gateway": it sends nothing anywhere and refuses every recipient except `@example.test`, so no OTP can reach a real person and no real person can complete registration. The testers read codes at `/__uat/inbox?k=<inbox key>`.
* **Known UAT limitations (documented, not production):** the verifier reads the ledger through `CAP_DAC_READ_SEARCH` (read-only paths) because the ledger is owner-only and there is no second storage system; the checkpoint and mirror are separate directories on the same disk (the mirror file is `chattr +a`), not independent storage; the signing proxy is on the same host as the origin. Core Beta, CWF and AEON are untouched.
* Operators: `sudo /opt/findfix-n0-uat/bin/n0ctl [--viewer] <command>` (tokens in `/etc/findfix-n0-uat/uat-credentials.txt`, root-only).
