# Website ↔ Core ↔ HQ coordination (N0) — 2026-12-02

Written by the website owner. **No Core file was modified or read for write; nothing was pushed.** Core items are requests: the Core agent decides and implements.

## A. Checkpoint for HQ-CONNECT-002 (replaces the stale "Website integration candidate" mapping)
| Item | Value |
|---|---|
| Branch / head | `feat/commercial-website` — this document's commit or newer (earlier: `a1500da`; HQ_INDEX lists `3b7950f`) |
| Live | https://findfix.net — **informational profile only**, commit `3b7950f`, Cloudflare Worker `findfix-site` version `cc2ad1b2`; registration static-closed; `/api/*` → 404; no Core service deployed |
| Release profiles | `scripts/release.mjs`: informational ⊂ n0 ⊂ full. Performance for informational = **DEFERRED / UNVERIFIED** (Founder decision 2026-12-02); n0 and full still require isolated evidence. All approvals in `src/config/release.mjs` are `false` |
| N0 contract integration | Verified against the **unmodified N0 edge `9ab462f`** (`server/n0-main.js`, e-mail OTP adapter to a loopback stub, fresh synthetic DB): `test:register` 51/51 — 4 applicant kinds from `config.applicant_kinds`, e-mail-only from `contact_kinds`, `CONTACT_KIND_NOT_SUPPORTED`, `OTP_DELIVERY_FAILED`, `OTP_CAPACITY_REACHED`, `Retry-After`, `request_id`, kill switch, 20 internal paths 404 |
| What HQ's `docs/WEBSITE_INTEGRATION_CANDIDATE.md` should now say | The earlier proposal (`/v1/public/leads`, CORS, Idempotency-Key) is **superseded**; the website calls the three existing routes same-origin through a 3-route allowlist (`workers/site/index.js`, off by default); success is shown only on a 2xx from the Core; `Retry-After` and `request_id` are now consumed; applicant kinds and contact kinds come from the Core's config answer |
| Website-owned N0 pieces (not deployed) | `workers/site` proxy, `workers/otp-gateway` (e-mail OTP gateway matching the Core adapter contract), `tests/integration/n0-isolation-check.cjs`, `docs/N0_RUNBOOK.md`, draft notices/retention/terms in `docs/legal/` |
| Evidence | `tests/n0-infra.test.mjs` (10), `tests/register.mjs` (51), `docs/PENDING_DECISIONS.md` |
| Do not | merge or edit this branch from Core; the website agent owns it |

## B. Requests to the Core agent (all optional for the Core to schedule; ordered by N0 impact)
1. **Dedicated N0 database and keys (SEC-FINAL-001 P2-3 release condition).** The website side now has a read-only check, `tests/integration/n0-isolation-check.cjs <n0.env> [--other-env <full-app.env>]`: passes on a clean N0 database, fails when any tenant table has rows or when keys/database are shared (verified on synthetic data: clean → exit 0; seeded UAT copy → exit 1; reused keys → exit 1). Please confirm the intended provisioning: separate PostgreSQL instance (or at least separate database + role passwords), new `CONTEXT_SIGNING_KEY`/`TRACKING_LINK_KEY`, migrations 001–056 applied with no seed data. The check also reports the known WARNs (`findfix_app` has UPDATE on `users`/`memberships`, DELETE on `waitlist_entries`) — a least-privilege role would remove them.
2. **Administration against the dedicated database.** Notice activation, export, erase and purge are platform-console functions of the *full* application, which needs a platform admin user (a tenant + user) in the database it connects to. How should these run against an N0 database that must hold no tenant data? Options: (a) owner-run SQL/CLI scripts for activation/export/erase/purge (no app needed); (b) a tiny internal-only admin entry point with its own minimal identity table; (c) accept one platform-operations tenant + admin in the N0 database and let `n0-isolation-check` allow exactly that. We need the Core's decision before the isolation check can define its allowlist for admin tables.
3. **Retention enforcement.** `POST /api/platform/waitlist/purge` is manual. Please confirm (or provide) a scheduled/CLI way to run it monthly with a logged result, and whether purge covers `waitlist_consents` and `waitlist_events` of purged entries.
4. **Erasure after restore.** After a backup restore, previously processed deletions must be replayed. Is there such a step in `scripts/backup.js`/restore? If not, it needs one (or an erasure ledger kept outside the database).
5. **Rate-limit cleanup.** `auth_limits` rows are deleted probabilistically (1% of requests, 1 h after expiry). Please confirm no row can persist beyond ~2 days at low traffic (the retention draft states hashed counters only, short-lived).
6. **Trusted-proxy range limit.** The edge refuses IPv6 ranges wider than /32 and IPv4 wider than /8 (`proxyEntry`). If a published Cloudflare range is wider, the website/ops will split it; no change requested — noted so it is not a surprise at startup.
7. **Host header assumption.** The edge requires `Host` = the public origin host. The website path relies on a tunnel `httpHostHeader` rewrite; please confirm there is no other Host-derived logic (e.g. absolute URLs in responses).
8. **Notice text constraints.** `privacy_notices.body` is 10–8,000 characters and is displayed with line breaks preserved. The drafts in `docs/legal/N0_NOTICES_DRAFT.md` fit; please confirm the activation workflow (draft → activate) accepts them as-is and that a retired notice version produces `NOTICE_OUTDATED` (the website handles it).
9. **Optional:** expose `GET /api/public/founding` only if the Founder wants real counts; the website does not proxy it and shows 1,000 as a target only.

## C. Not requested / out of scope
Full-application staging mode, `Secure` cookie (SEC-FINAL-001 P2-2) and CRM import validation do not affect N0 (no cookies, no tenant data) and are not website concerns.
