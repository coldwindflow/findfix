# Website ↔ Core App integration (pre-registration · N0)

> **N0-WEB-INTEGRATION (2026-12-01): integrated with FINDFIX-N0-CORE-001 @ 9ab462f (docs/N0_PREREGISTRATION.md §5): applicant_kinds (4), contact_kinds (e-mail only while only the e-mail OTP adapter exists), CONTACT_KIND_NOT_SUPPORTED, OTP_DELIVERY_FAILED, OTP_CAPACITY_REACHED, Retry-After, request_id. Verified against the unmodified N0 edge process (server/n0-main.js) — B1–B4 resolved in Core code; operator steps and approvals remain (Core doc §9).**
> Superseded: **N0-WEB-FINAL (2026-12-01): unchanged contract re-verified (`test:register` 34/34); Core `344530a` adds no waitlist change. Four applicant types: two live, two waiting for B4.**
> **Status (FINDFIX-WEB-PRELAUNCH-001, 2026-12-01): pre-registration is WIRED to the existing Core App waitlist API and verified end to end against a synthetic database. Nothing is deployed; collection stays OFF in the Core App until the Founder approves it.**
> The earlier website proposal (`/v1/public/leads`, `/v1/public/signups`) is superseded for pre-launch by the existing M06–M07 API below. Sign-up/login CTAs remain hidden (`src/config/cta.mjs`).

## 1. Contract used (read-only inspection, Core App commit `1e3b82e`, `server/acquisition.js`)
| Website call | Core App behaviour | Website handling (`src/scripts/waitlist.mjs`) |
|---|---|---|
| `GET /api/public/waitlist/config` | `{open:true, processing_notice:{version,body}, marketing_notice|null}` or `{open:false, reason}` (`COLLECTION_NOT_ACTIVE`, `PRIVACY_NOTICE_NOT_ACTIVE`, `CONTACT_HASH_KEY_REQUIRED`, `OTP_PROVIDER_NOT_CONFIGURED`) | form shown only when `open`; notice text rendered from the API (never from the website); otherwise an honest "not accepting registrations" state |
| `POST /api/public/waitlist` (step 1) | validates kind/name/contact/consent/notice version → **202 `{challenge_id}`**, OTP sent to the contact | code step; contact masked on screen |
| `POST /api/public/waitlist` + `challenge_id`, `code` (step 2) | **201 `{accepted, ref_code, manage_code}`** new entry · **201 `{accepted}`** contact already registered (no duplicate) · **400 `{error:"INVALID_CODE"}`** | success shown **only** on these 2xx answers; manage code shown once with copy; referral link from the real `ref_code` |
| `POST /api/public/waitlist/manage` | `export`, `withdraw_marketing`, `grant_marketing` (needs current marketing notice version), `delete` by manage code | `/register/manage` |
| honeypot `website` non-empty | 202 `{accepted:true}`, nothing stored | always sent empty by people (hidden, out of tab order) |
| errors | `{error:CODE}`: 400 `INVALID_WAITLIST_ENTRY`/`CONSENT_REQUIRED`, 403 `COLLECTION_NOT_ACTIVE`, 409 `NOTICE_OUTDATED`, 429 `TOO_MANY_REQUESTS`, 503 | mapped to Thai messages; `NOTICE_OUTDATED` reloads the notice and asks for consent again; network failure says "not saved" and keeps the form |

Fields sent: `kind` (`TECHNICIAN` | `BUSINESS`), `name`, `contact` (phone or email), optional `province`, `trade`, `consent_processing`, `notice_version`, optional `consent_marketing` + `marketing_notice_version`, `source` (`utm_source`, `utm_medium`, `utm_campaign`, `variant` — first touch kept in `sessionStorage` of the tab only), optional `ref`. No other data, no cookies, no third-party tracking.

## 2. Same-origin requirement (N0 reverse proxy)
The Core API rejects requests whose `Host` is not its configured origin and writes whose `Origin` differs. The static site and the API must therefore share **one public origin**. The proxy forwards **exactly** these routes and nothing else (`src/config/integration.mjs → publicApiAllowlist`; reference implementation `scripts/serve-integrated.mjs`):

`GET /api/public/waitlist/config` · `POST /api/public/waitlist` · `POST /api/public/waitlist/manage`

Every other `/api/*` path, `/app.html`, `/platform.html`, `/join.html`, tenant, platform-admin, marketplace, payment and founding-application routes answer 404 through the website origin (verified in `tests/register.mjs`, section 9).

## 3. Requirements for the Core App owner (website does not edit Core files)
| # | Requirement | Why |
|---|---|---|
| B1 | Select and approve an **OTP provider** (SMS and/or email) and register it as the `otp` adapter | without it `config` returns `OTP_PROVIDER_NOT_CONFIGURED` and nobody can register (correct, honest, but closed) |
| B2 | Run the app behind the website origin: `APP_ORIGIN` = public site origin; `TRACKING_LINK_KEY` provisioned | Host/Origin checks; contact hashing (`CONTACT_HASH_KEY_REQUIRED`) |
| B3 | Behind a proxy, set Express `trust proxy` for the proxy hop only, so `req.ip` is the visitor (rate limits are per IP) | otherwise all visitors share one rate-limit bucket (20/h) |
| B4 | Applicant kinds **`CORPORATE_CUSTOMER`** and **`CONSUMER`** are not supported (`kind ∈ {TECHNICIAN, BUSINESS}`, still true at Core `344530a`; FINDFIX-N0-CORE-001 has published no contract); add them (DB check constraint + notice wording) and publish the exact codes | the website has both prepared but OFF (`src/config/integration.mjs → applicantKinds`); enabling = add the verified code to `waitlist.verifiedKinds`, set `enabled: true`, re-run `test:register` |
| B5 | Optional: `Retry-After` on 429; a stable `requestId` in error bodies | better recovery messages and support |
| B6 | Activate the Founder-approved privacy notice (`WAITLIST_PROCESSING`) and marketing notice; then switch `waitlist_collection_active` | the website shows whatever notice is ACTIVE; it never ships its own notice text |
| B7 | Founding program public stats (`GET /api/public/founding`) are **not** proxied; add to the allowlist only if the Founder wants real counts shown | the website shows 1,000 as a target only |

## 4. Synthetic verification environment (how the evidence was produced)
1. `git archive <Core commit> server scripts test migrations package*.json` → scratch folder (read-only extraction; no Core worktree touched), `npm ci`.
2. Private PostgreSQL 18 cluster on `127.0.0.1:55491`, database `findfix_websynth`; Core `migrate` + `grant-app`.
3. `tests/integration/synthetic-backend.cjs serve` runs the unmodified Core `createApp` on `127.0.0.1:3291` with the website origin; a test-only OTP transport writes codes to a local outbox file (the Core App's own test-kit pattern). `state open|closed|bump` seeds clearly marked synthetic notices and the switch **in the synthetic DB only**.
4. `FINDFIX_API_UPSTREAM=http://127.0.0.1:3291 npm run serve:integrated` → site + allowlisted API on `http://127.0.0.1:3002`.
5. `BACKEND_DIR=… SYNTH_ENV=… OUTBOX=… npm run test:register`.

## 5. N0 website-only release requirements
- [ ] Founder: design approval; domain (`SITE_URL`); contact channel; pricing mode; legal approval (`docs/legal/*`); waitlist approval; Founding Technician 1000 terms (`src/config/release.mjs`)
- [ ] Every shown product/module verified `live` in the Core App (`src/config/features.mjs`) — the production build refuses otherwise (`npm run release:check`)
- [ ] Core owner: B1–B3, B6 done on the production origin; same-origin proxy with the allowlist above and nothing else
- [ ] TLS, hosting, logs retention confirmed and reflected in the privacy policy
- [ ] Performance gate re-measured on an isolated CI runner (docs/PENDING_DECISIONS.md)
- [ ] `npm test`, `test:browser`, `test:a11y`, `test:register` green against the release candidate
- Until all are done: preview builds stay `noindex`, robots `Disallow`, no sitemap; no deployment, no DNS change, no real personal data.
