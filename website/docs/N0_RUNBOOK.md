# N0 pre-registration — production setup runbook (prepared, NOT executed)
> Exact dashboard values, secrets matrix, staging, costs and the activation / rollback / emergency-shutdown commands: `docs/N0_INFRASTRUCTURE.md` (FINDFIX-WEB-INFRA-001). Production deploys of the n0 build go through `npm run deploy:site -- --n0 --upstream <origin>`.

Status 2026-12-02: nothing below is deployed. findfix.net serves the **informational** profile only (registration static-closed, `/api/*` → 404).
Core contract: `docs/N0_PREREGISTRATION.md` @ `9ab462f` (read-only). Core-owned items are marked **[CORE]**; website-owned items **[WEB]**; Founder decisions **[F]** (see `N0_FOUNDER_APPROVAL_PACKAGE.md`).

## 1. Topology
```
visitor ─HTTPS─▶ Cloudflare ─▶ Worker findfix-site  (workers/site, [WEB])
                                 ├─ static build (dist)                       everything except the three routes
                                 └─ 3 routes only, N0_ENABLED=true ─HTTPS─▶ n0-origin.findfix.net  (Cloudflare Tunnel + Access service token)
                                                                              └─▶ cloudflared (host) ─▶ N0 edge  127.0.0.1:N0_LISTEN_PORT  [CORE server/n0-main.js]
                                                                                    │ findfix_app (restricted role)
                                                                                    ▼
                                                                                 PostgreSQL: DEDICATED database findfix_n0 (pre-registration data only)
N0 edge ─HTTPS Bearer─▶ Worker findfix-otp-gateway (workers/otp-gateway, [WEB]) ─▶ e-mail provider API   (only the exact OTP template)
Full application: NOT reachable from the internet, NOT connected to the N0 database or keys.
```
Layers that refuse everything else: (1) the site Worker's three-route allowlist (unit-tested, `tests/n0-infra.test.mjs`); (2) the N0 edge defines only those routes + `/healthz` (Core); (3) Host/Origin checks in the edge; (4) the tunnel hostname accepts only requests carrying the Worker's Access service token.

## 2. Security design points that are easy to get wrong
> **Superseded in part by Core `c01defd` (signed trusted ingress):** the origin now ignores X-Forwarded-For / CF-Connecting-IP and accepts only requests signed by the edge with `N0_EDGE_KEY` (±60 s; method, path and visitor address bound). Points 1–2 below (trusting Cloudflare ranges, Access token as the only protection) no longer apply; an Access service token on the tunnel hostname remains useful defence in depth. Edge secret: `npx wrangler@4 secret put N0_EDGE_KEY` in `workers/site` (same value as the origin's, never in the browser or the repository). Turnstile: create a widget (free) for findfix.net with action `waitlist_otp`; build the site with `PUBLIC_TURNSTILE_SITE_KEY=<site key>` (public), give the origin `N0_TURNSTILE_SECRET`; the processing notice must mention Turnstile before activation (draft clause in `docs/legal/N0_NOTICES_DRAFT.md`).
1. **Per-visitor rate limits.** The Core buckets by `req.ip` = the right-most *untrusted* `X-Forwarded-For` entry. The Worker sets `X-Forwarded-For` to `CF-Connecting-IP` and never forwards the client's own header. Cloudflare may append its own address on the tunnel hop, so `N0_TRUSTED_PROXIES` must be `loopback` **plus Cloudflare's published ranges** (https://www.cloudflare.com/ips/, copy at activation time). The Core refuses ranges wider than IPv4 /8 or IPv6 /32 — split any wider published range into /32s.
2. **That trust is only safe if nobody else can reach the tunnel hostname.** Anyone behind Cloudflare could otherwise send a forged left-hand `X-Forwarded-For` straight to `n0-origin.findfix.net` and pick their own rate-limit bucket. Therefore a **Cloudflare Access policy with a service token is mandatory** (not optional) on that hostname; the Worker sends `CF-Access-Client-Id/Secret` (Worker secrets `ACCESS_CLIENT_ID`, `ACCESS_CLIENT_SECRET`). Verify by calling the hostname without the token → must be refused.
3. **Host header.** The Core requires `Host` = the public origin host. A Worker cannot set `Host`; the tunnel ingress rule sets `originRequest.httpHostHeader: findfix.net`. The Worker sends `Origin: https://findfix.net` (the Core requires `Origin` = origin on writes).
4. **No logging of request data anywhere**: Worker observability off (gateway), no `LOG_REQUESTS` on the edge, Cloudflare Logpush not enabled. The OTP body contains the recipient and the code.
5. **The gateway can send one template only** (exact subject, 3-line body with a 6-digit code, UUID reference equal to `Idempotency-Key`, single recipient). A leaked gateway key cannot send other mail.
6. **Separate sending domain**: send from a subdomain (e.g. `mail.findfix.net`) with SPF, DKIM and DMARC so OTP reputation is isolated from the apex.
7. **Provider cap vs. Core cap**: set `N0_OTP_DAILY_CAP` ≤ the provider's daily sending limit (e.g. 250 for a 300/day plan; 90 for a 100/day plan) so the Core's honest `OTP_CAPACITY_REACHED` answer replaces provider-side silent failures.

## 3. Provisioning order (each step reversible; collection stays OFF until step 12)
| # | Step | Owner | Notes |
|---|---|---|---|
| 1 | Choose provider, hosting, budget | F (D3, D4) | package §2–§4 |
| 2 | Create the N0 host (VPS or the interim local host) with a **dedicated** PostgreSQL instance/database `findfix_n0`; new roles `findfix_owner`, `findfix_app` with fresh passwords | CORE/ops | no connection to any other database |
| 3 | Generate **new** `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY` (64 hex each); store only on the N0 host | CORE/ops | never the local-development keys; rotating `TRACKING_LINK_KEY` breaks duplicate detection |
| 4 | Apply migrations (incl. 056) and `grant-app` to `findfix_n0` | CORE | `scripts/migrate.js`, `scripts/grant-app.js` |
| 5 | `BACKEND_DIR=<core> node tests/integration/n0-isolation-check.cjs <n0.env> --other-env <full-app.env>` → exit 0 | WEB | proves: dedicated DB (no rows outside `waitlist_*`, notices, settings, migrations, limits, audit), restricted role, different keys. Verified on synthetic data: clean N0 DB PASS; seeded UAT copy FAIL; reused keys FAIL |
| 6 | Email: verify sending domain (SPF/DKIM/DMARC records on Cloudflare DNS) | F + WEB | **needs DNS-write access**: the current Wrangler login has no DNS scope → Founder adds the records or provides a scoped token |
| 7 | Deploy `workers/otp-gateway`: `wrangler secret put GATEWAY_KEY`, `PROVIDER_KEY`; set `PROVIDER`, `FROM_EMAIL`; custom domain `otp.findfix.net` | WEB | request shapes are tested with stubs only — verify against the chosen provider's live API in this step |
| 8 | Tunnel: create a **new** Cloudflare Tunnel (never the CWF one) → `n0-origin.findfix.net` → `http://127.0.0.1:N0_LISTEN_PORT`, `httpHostHeader: findfix.net`; add the Access policy + service token (§2.2) | ops | |
| 9 | Start the N0 edge (`npm run n0:start`) with `NODE_ENV=production`, `N0_PUBLIC_ORIGIN=https://findfix.net`, `N0_TRUSTED_PROXIES`, `FINDFIX_OTP_EMAIL_GATEWAY_URL=https://otp.findfix.net/send`, `FINDFIX_OTP_EMAIL_API_KEY`, `FINDFIX_OTP_PROVIDER_CONFIRMED=true` (the Founder's provider approval); `npm run n0:readiness` → all technical PASS | CORE/ops | the edge refuses to start on any misconfiguration |
| 10 | Redeploy `workers/site` with `N0_UPSTREAM=https://n0-origin.findfix.net`, `SITE_ORIGIN`, access secrets, and **N0_ENABLED left "false"**; build the **n0** profile site (`FINDFIX_PROFILE=n0`), which is blocked until the 11 approvals exist | WEB | the repository's Worker code is ahead of the deployed version (proxy code, off by default; verified identical behaviour with the proxy off) |
| 11 | Independent security review of the N0 scope; Founder-approved notices activated in Core (`WAITLIST_PROCESSING`; marketing only if D5 says so) | F / reviewer / CORE | Core doc §10 lists the review scope; add `workers/site/index.js`, `workers/otp-gateway/index.js` |
| 12 | **Founder authorization** → Core owner sets `waitlist_collection_active=true`; website `prelaunch.registrationAuthorized=true`; set `N0_ENABLED="true"`; deploy | F + CORE + WEB | last step, together |

### 3.0 Core N0-HARDENING-001 (`60227ec`) — supersedes parts of §3 and §3.1
Use the Core's own tooling (read `docs/N0_HARDENING.md` on that branch): `npm run n0:cluster` / `n0:provision` (dedicated cluster, restricted runtime role, identity row), new required env for the edge (`N0_DATABASE_NAME` starting with `findfix_n0`, `N0_IDENTITY_ID`, `N0_LEDGER_DIR`, `N0_LEDGER_KEY` distinct from the other keys — **superseded by Core `5d78f5f`: Ed25519 `N0_LEDGER_VERIFY_KEYS` + `N0_LEDGER_SIGNING_KEYS`, see `docs/N0_INFRASTRUCTURE.md` §4**), administration through `npm run n0:admin` with operator tokens (no platform admin app on N0), scheduled cleanup (retention only when `N0_RETENTION_DAYS` + `N0_RETENTION_STATUSES` are set), external erasure ledger reconciled before the edge listens. New OTP limits: per-contact cool-down `N0_OTP_CONTACT_GAP_SECONDS` (default 30) and hourly global cap `N0_OTP_HOURLY_CAP` (default 100) — keep the hourly cap ≤ the e-mail provider's limits. Website verification against this exact setup: `test:register` 69/69, `n0-isolation-check` PASS without WARNs.

### 3.1 Administration and data lifecycle (confirmed by the Core agent, 2026-12-02; see 3.0 for what the hardening changed)
- **Administration on the dedicated database:** the platform login needs only a `users` row + an active `platform_admins` row (+ `WAITLIST_ADMIN` scope) — no tenant — but this is **untested** on a tenant-less database. Until a probe proves it, activation of notices, export, erase and purge are done by the database owner (SQL) or by a short-lived operator session in a controlled environment. `n0-isolation-check` deliberately does not allow `users`/`platform_admins` rows yet.
- **Purge is manual and anonymises in place** (name, contact, hash, province, trade, source, manage token are nulled; consent/event rows remain, without contact data). Someone must run it monthly (retention draft).
- **Backups:** a point-in-time restore brings back data erased after the backup (no replay exists). Keep backups short-lived (proposal ≤ 35 days) and keep a separate record of erasure requests (reference code + date only) so they can be re-applied after any restore. Do not state in the notice that data is deleted everywhere immediately.
- **auth_limits** rows (hashed keys) may persist for days at low traffic.

## 4. Verification after step 12 (first real use is the Founder's own mailbox)
`/api/public/waitlist/config` → `open:true`, 4 kinds, `contact_kinds:["EMAIL"]` · register with a Founder-owned address, receive the code, finish, export, delete · two different client IPs get separate rate-limit buckets (§2.1) · tunnel hostname without Access token → refused · every non-allowlisted path → 404 · `npm run check:public-access` and `smoke:public` on findfix.net (no DNS overrides; forced resolution is not evidence of public access).

## 5. Kill switch and rollback
- **Stop collecting at once:** Core owner sets `waitlist_collection_active=false` (open challenges are deleted); the site then shows the closed state with no deploy. Second layer: set `N0_ENABLED="false"` (or deploy the informational build).
- **Take the proxy away:** redeploy `workers/site` without `N0_UPSTREAM` — the three routes return to 404.
- **Worker rollback:** `cd workers/site && npx wrangler@4 deployments list` → `npx wrangler@4 rollback <version-id>` (drilled on findfix-site on 2026-12-02).
- **Gateway off:** `npx wrangler@4 delete` the gateway or remove its secret → Core answers `OTP_DELIVERY_FAILED`, nothing is saved.

## 6. Cost model (verified 2026-12-02 by web search; confirm on the providers' pages before purchase)
Cloudflare Workers/Tunnel/Access/DNS: $0 within free limits (Workers Free: 100,000 requests/day; Access free up to 50 users). Email: $0 (Brevo Free 300/day; Resend Free 100/day, 3,000/month) or ≈ $5/month (Cloudflare Email Service needs Workers Paid; $0.35 per 1,000 after 3,000 included; beta). Host: $0 interim (a local machine, unreliable) or a small VPS ≈ €5.5–6/month (Hetzner CX23 after the 2026 price adjustment; availability varies). Domain: owned.
