# N0 pre-registration — Core App readiness (FINDFIX-N0-CORE-001)

Status: **technical blockers B1–B4 resolved in code and tested on synthetic databases; B6 prepared. Nothing is deployed, no real message is sent, collection stays OFF.** Independent review is mandatory (scope at the end).

## 1. Deployment topology
```
visitor ──HTTPS──▶ reverse proxy (website origin, TLS)
                    ├─ static site files
                    └─ ONLY these three routes ─▶ N0 edge  (server/n0-main.js, 127.0.0.1:N0_LISTEN_PORT, same host)
                                                      │ findfix_app role
                                                      ▼
                                                 PostgreSQL (findfix_* database)  ◀── full application (server/main.js)
                                                                                      internal only (VPN / SSH tunnel / loopback):
                                                                                      platform console, notice activation, waitlist administration
```
* The **N0 edge is a separate minimal process**. It defines only the three approved routes and `/healthz`; tenant CRM, platform admin, Marketplace, payments, static application files, development tooling and acceptance/test credentials do not exist in it (404), independent of any proxy rule. The proxy allowlist is a second layer, not the only one.
* The **full application is never exposed** through the public origin. Administration uses the existing console (`/platform.html`, WAITLIST_ADMIN scope) on the internal listener; no duplicate administration was built.
* The existing `server/config.js` (local-development only) is unchanged; `server/n0-config.js` is the separate fail-closed configuration of the edge.

## 2. Environment variables (names only; values are secrets or Founder decisions)
| Variable | Required | Meaning / rule |
|---|---|---|
| `NODE_ENV` | yes | `production` for release; development/test only for synthetic work |
| `N0_PUBLIC_ORIGIN` | yes | public site origin, bare `https://domain` (domain name, no IP/localhost in production). Host and Origin of every request must equal it |
| `N0_LISTEN_PORT` | yes | 1024–65535; the edge binds 127.0.0.1 (or ::1) only (`N0_LISTEN_HOST`) |
| `N0_TRUSTED_PROXIES` | production | comma list of the reverse proxy's address(es)/CIDRs (or `loopback`). `true`, `*`, `0.0.0.0/0` and very wide ranges are refused. `X-Forwarded-For` is honoured only from these peers |
| `DATABASE_URL` | yes | `findfix_app` restricted role; remote database needs `sslmode=require` or stricter |
| `CONTEXT_SIGNING_KEY` | yes | 64 hex characters |
| `TRACKING_LINK_KEY` | yes | 64 hex characters: contact hashing key (`CONTACT_HASH_KEY_REQUIRED` otherwise). Rotating it breaks duplicate detection for existing entries |
| `FINDFIX_OTP_EMAIL_GATEWAY_URL` | for OTP | https endpoint of the e-mail provider gateway |
| `FINDFIX_OTP_EMAIL_API_KEY` | for OTP | bearer secret (≥16 chars) |
| `FINDFIX_OTP_PROVIDER_CONFIRMED` | for OTP | must be `true`: records that the Founder approved the provider. Without it nothing is registered and the config stays `OTP_PROVIDER_NOT_CONFIGURED` |
| `N0_OTP_DAILY_CAP` | optional | global OTP sends per 24 h (default 300): cost and abuse ceiling |
| `FINDFIX_OTP_SANDBOX_FILE` | local only | writes synthetic codes to a file; **refused in production** |
Any invalid or missing required value stops the process (`N0 refused to start: …`, exit 1, no secret printed). `npm run n0:readiness` prints PASS/FAIL per technical check and lists approval items separately (read-only; booleans and versions only).

## 3. OTP delivery (B1)
Preferred low-cost option: **e-mail OTP** through any HTTPS gateway that accepts the existing notification-gateway contract: `POST <url>` with `Authorization: Bearer <key>`, `Idempotency-Key: <challenge id>`, JSON `{channel:"EMAIL", to, subject, body, reference}`; any 2xx = accepted, anything else (or timeout 5 s) = `503 OTP_DELIVERY_FAILED` and the transaction rolls back (no challenge, no counter spent). A thin gateway in front of SES/Postmark/SendGrid/SMTP satisfies it. **Phone numbers cannot be verified by e-mail:** while only the e-mail adapter is active, `config.contact_kinds = ["EMAIL"]` and a phone contact is refused with `400 CONTACT_KIND_NOT_SUPPORTED` before anything is sent. SMS would need a second adapter and its own approval (not built, not selected).
Unchanged, existing, tested rules: 6-digit `crypto.randomInt` code, stored only as a keyed hash, 10-minute expiry, 5 attempts per challenge, single use (deleted on success), bound to its contact, per-IP 20/h (proof 30/h), per-contact 5/day, global daily cap (new), honeypot, owner switch off ⇒ challenges deleted. The code is never in an API response or error (tests), and never logged: the edge logs only request id, route and error code, and the log redactor hides delivery fields. Provider needs from the Founder: provider choice, sending domain with SPF/DKIM/DMARC, sender address, budget; and the privacy notice must name the processor.

## 4. Applicant types (B4)
Migration `056_n0_applicant_types.sql` (backward compatible; rollback refuses while new-kind rows exist). Kinds: `TECHNICIAN`, `BUSINESS`, `CORPORATE_CUSTOMER`, `CONSUMER`. Stored per entry: `kind`, `name` (person / business / organisation / nickname), contact (hash + value), optional `province`, optional `trade` (service category or interest), `source` (utm), referral. Nothing else is accepted or stored (tests submit national id / address / birth date and assert they are dropped). Existing rows, consent history and events are untouched.

## 5. Exact API contract for the website agent (proxy allowlist unchanged: three routes)
* `GET /api/public/waitlist/config` → `{open:true, applicant_kinds:[…4], contact_kinds:["EMAIL"], processing_notice:{version,body}, marketing_notice:{version,body}|null}` or `{open:false, reason}` (`COLLECTION_NOT_ACTIVE`, `PRIVACY_NOTICE_NOT_ACTIVE`, `CONTACT_HASH_KEY_REQUIRED`, `OTP_PROVIDER_NOT_CONFIGURED`). **New fields:** `applicant_kinds`, `contact_kinds` (the form must offer only contact kinds listed).
* `POST /api/public/waitlist` step 1 `{kind, name, contact, province?, trade?, consent_processing:true, notice_version, consent_marketing?, marketing_notice_version?, source?, ref?, website:""}` → `202 {challenge_id}`; step 2 same body + `challenge_id`, `code` → `201 {accepted, ref_code, manage_code}` (new) · `201 {accepted}` (already registered) · `400 {error:"INVALID_CODE"}`.
* `POST /api/public/waitlist/manage` `{manage_code, action: export|withdraw_marketing|grant_marketing|delete, notice_version?}` unchanged.
* Errors (all `{error, request_id}`; **new**: `request_id`, `Retry-After` on 429): 400 `INVALID_WAITLIST_ENTRY`, `CONSENT_REQUIRED`, `INVALID_CODE`, `INVALID_JSON`, **`CONTACT_KIND_NOT_SUPPORTED`**; 403 `COLLECTION_NOT_ACTIVE`, `HOST_REJECTED`, `ORIGIN_OR_CONTENT_TYPE_REJECTED`; 404 `NOT_FOUND`; 409 `NOTICE_OUTDATED`, `PRIVACY_NOTICE_NOT_ACTIVE`, `OTP_PROVIDER_NOT_CONFIGURED`; 413 `PAYLOAD_TOO_LARGE` (16 kB); 429 `TOO_MANY_REQUESTS`, **`OTP_CAPACITY_REACHED`**; 503 `CONTACT_HASH_KEY_REQUIRED`, **`OTP_DELIVERY_FAILED`**. POST needs `Origin` = site origin and `Content-Type: application/json`.
* Not proxied (404 by construction): everything else, including `/api/health`, `/api/public/founding` (B7 stays a Founder decision), `/healthz` (local supervisor only).

## 6. Proxy trust and rate limits (B3)
Express `trust proxy` is the explicit list in `N0_TRUSTED_PROXIES`; behind it `req.ip` is the visitor (right-most untrusted `X-Forwarded-For` entry, so forged left-hand entries are ignored). A direct peer that is not trusted cannot influence its bucket with headers. Buckets are per IPv4 address and per IPv6 /64. The proxy must **append** the real client address to `X-Forwarded-For` and drop nothing it should keep; it must not forward client-supplied `X-Forwarded-*` blindly from untrusted hops.

## 7. Privacy and consent (B6, prepared not activated)
The Core App ships **no notice text**. Activation path (existing, tested): platform admin with WAITLIST_ADMIN drafts `WAITLIST_PROCESSING` (required) and `WAITLIST_MARKETING` (optional) via `POST /api/platform/privacy-notices`, the Founder-approved text is activated with `…/:id/activate`, then the **owner** (database role, not any API) sets `waitlist_collection_active=true`. Consent records are versioned and append-only (grant/withdraw with notice version, channel FORM/MANAGE/ADMIN); marketing is separate and optional; withdrawal, export, deletion (manage code) and administrative erasure/retention purge exist; the retention period has no default (Founder). Kill switch = set the owner switch to false: collection closes at once and open challenges are deleted (tested).

## 8. Administration (existing console, WAITLIST_ADMIN)
`GET /api/platform/acquisition/analytics` now adds `by_trade`, `by_province`, `by_kind_trade` to totals, `by_kind` (4 kinds), `by_status`, `by_source`, `by_day`, referrals, marketing opt-in. New `POST /api/platform/waitlist/export` (admin role + scope; support role refused; personal data; **audited** in `platform_audit` with count only). List filter by kind, status change, erase, purge unchanged. Access: platform session + scope; tenant sessions rejected (tested).

## 9. N0 release checklist
Technical (code, done and tested): [x] OTP adapter and fail-closed config · [x] four applicant types · [x] public route isolation in-app · [x] trusted proxy + IPv6-aware limits · [x] kill switch · [x] export audit · [x] backup/restore of registrations · [x] 429 `Retry-After` and `request_id`.
Operator steps (no code): [ ] provision keys · [ ] apply migrations incl. 056 · [ ] run `npm run n0:readiness` on the release environment · [ ] reverse proxy with the 3-route allowlist and TLS · [ ] full app reachable only internally · [ ] `LOG_REQUESTS` off or logs scrubbed per the notice · [ ] backup schedule.
Approvals (Founder, not code): [ ] OTP provider, domain, budget · [ ] privacy notice text + legal review, retention period, processor disclosure · [ ] decision to switch `waitlist_collection_active` · [ ] whether to show real counts (B7) · [ ] SMS verification for phone numbers (otherwise e-mail only) · [ ] production DNS/hosting.

## 10. Independent review scope (security-sensitive)
`server/n0.js`, `n0-config.js`, `n0-main.js`, `otp-email.js`; `server/acquisition.js` (kinds, contact-kind gate, OTP cap, IPv6 buckets, export); `server/auth.js` `rateLimit` (adds `retryAfter`); `server/app.js` error handler (Retry-After); `server/integrations.js` (`contactKinds`); migration 056; tests `n0-edge`, `n0-config`.

## 11. Hardening (FINDFIX-N0-HARDENING-001)
Dedicated cluster/database, restricted runtime role, operations CLI, scheduler, erasure ledger and reconciliation: see `docs/N0_HARDENING.md`. Contract changes for the website: a second code request for the same contact within `N0_OTP_CONTACT_GAP_SECONDS` (default 30 s) answers 429 `TOO_MANY_REQUESTS` with `Retry-After`; an hourly global cap (`N0_OTP_HOURLY_CAP`, default 100) can answer 429 `OTP_CAPACITY_REACHED`; before reconciliation the edge answers 503 `SERVICE_NOT_READY` and `/healthz` 503 (in practice the process does not listen until reconciled). New required environment: `N0_DATABASE_NAME`, `N0_IDENTITY_ID`, `N0_LEDGER_DIR`, `N0_LEDGER_KEY`; optional `N0_RETENTION_DAYS` + `N0_RETENTION_STATUSES` (no default), `N0_MAINTENANCE_MINUTES`.

## 12. Final remediation contract (FINDFIX-N0-FINAL-REMEDIATION) — website edge ↔ N0 origin
Prepared and tested locally with synthetic values only; **not activated** anywhere (no real Turnstile secret, no staging, no production).
* **Trusted ingress (required in production, `N0_EDGE_KEY`):** every request the edge forwards carries `X-FindFix-Client-IP: <CF-Connecting-IP as seen by the edge>`, `X-FindFix-Edge-Ts: <unix seconds>`, `X-FindFix-Edge-Sig: hex(HMAC-SHA256(N0_EDGE_KEY, "<ts>|<METHOD>|<path+query>|<client ip>"))`. The origin refuses anything else with 401 `EDGE_AUTH_REQUIRED` before any route runs (±60 s window; method, path and address are bound). The edge must strip any incoming `X-FindFix-*` headers from the browser and never expose the key. No address range is trusted for the client address; `X-Forwarded-For`/`CF-Connecting-IP` arriving at the origin are ignored. `/healthz` stays unauthenticated (status only).
* **Human verification before OTP (required in production, `N0_TURNSTILE_SECRET`, Founder decision D13):** the first POST `/api/public/waitlist` (the code request, no `challenge_id`) must include `turnstile_token` (the widget response, action `waitlist_otp`, hostname = public origin host). Errors (all 403 unless noted, no OTP sent): `HUMAN_CHECK_REQUIRED` (missing/malformed), `HUMAN_CHECK_FAILED` (invalid, wrong hostname or action), `HUMAN_CHECK_EXPIRED` (older than `N0_TURNSTILE_MAX_AGE_SECONDS` ≤ 300 s, or already used at Cloudflare), `HUMAN_CHECK_REPLAYED` (token reused at the origin), 503 `HUMAN_CHECK_UNAVAILABLE` (verification service unreachable: fail closed). The code-confirmation POST (with `challenge_id`) needs no token. All rate limits remain.
* **Privacy notice requirement:** using Turnstile sends the visitor's IP address and browser signals to Cloudflare; the processing notice must say so before activation (legal text is a Founder/legal decision, not drafted here).
* **FINDFIX-N0-TRUST-BOUNDARY-001:** the edge contract (headers, signature, Turnstile, error codes) is **unchanged**. These configuration changes apply to the origin:
  * the ledger keys are now Ed25519: `N0_LEDGER_VERIFY_KEYS` (public, last = active) and `N0_LEDGER_SIGNING_KEYS` (private; N0 service and ADMIN host only). `N0_LEDGER_KEYS` and `N0_LEDGER_KEY` are refused;
  * `NODE_ENV=development/test` is refused for any origin other than `http://127.0.0.1`, so staging and production run as production;
  * `N0_TRUSTED_PROXIES` entries are at most a /24 (IPv4) or /64 (IPv6);
  * `collection on` needs `--confirm-founder-approval <decision reference>`;
  * `erase` takes a reason code.
* Environment introduced by the final remediation (names only; superseded where the bullet above conflicts): `N0_LEDGER_KEYS` (or legacy `N0_LEDGER_KEY`), `N0_CHECKPOINT_DIR`, `N0_LEDGER_MIRROR_DIR` (production), `N0_EDGE_KEY` (production), `N0_TURNSTILE_SECRET` (production), optional `N0_TURNSTILE_HOSTNAME`, `N0_TURNSTILE_ACTION`, `N0_TURNSTILE_MAX_AGE_SECONDS`; `N0_TURNSTILE_VERIFY_URL` exists only for local synthetic tests and is refused in production. Administration: `N0_ADMIN_DATABASE_URL` (role `findfix_n0_admin`) replaces the owner credential for the CLI.
