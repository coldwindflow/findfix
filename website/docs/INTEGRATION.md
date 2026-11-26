# Website ↔ Core Platform integration contract (PROPOSAL)

> **Status: PROPOSED by the website team. Nothing here is implemented or confirmed by Core Platform (Codex).** The website is static and calls no backend. Do not enable a CTA before its endpoint is delivered and verified. CTA registry: `src/config/cta.mjs` (`ready()`), endpoints: `src/config/integration.mjs`.

## Common rules (all public endpoints)
- Base: `/v1/public/*`, JSON, UTF-8, `Content-Type: application/json`. CORS limited to the confirmed site origin (`SITE_URL`).
- Anonymous, **no tenant or role is accepted from the request body** (tenant identity comes from server-side provisioning only).
- Required header `Idempotency-Key` (UUID) — replays return the original response.
- Rate limiting per IP + per contact value; honeypot field `website` must be empty (non-empty → 202 with no side effect, silently dropped).
- Consent is explicit: `consent.privacy === true` and `consent.version` equals the published Privacy Policy version. Blocked until the legal drafts in `docs/legal/` are approved.
- Minimal PII; responses never echo submitted PII or reveal whether an email/phone already exists.
- Error envelope (all 4xx/5xx): `{ "error": { "code": "<snake_case>", "message": "<th-safe text>", "fields": { "<field>": "<code>" } , "requestId": "<id>" } }`

| HTTP | `error.code` | Meaning | UI state |
|---|---|---|---|
| 400 | `validation_failed` | Field rules below; `fields` lists each | Inline field errors, keep input |
| 400 | `consent_required` | consent missing/outdated | Highlight consent checkbox |
| 409 | `idempotency_conflict` | same key, different body | Generic retry message |
| 413/415 | `payload_too_large` / `unsupported_media_type` | | Generic error |
| 429 | `rate_limited` (+`Retry-After`) | | “ลองอีกครั้งในอีกสักครู่” + disable submit |
| 503 | `unavailable` | backend down | Preserve input, offer retry; **never show success** |

Success must only be shown after a 2xx. No optimistic or simulated success.

## 1. Lead / demo request — `POST /v1/public/leads`  (flag: `demo`)
Request: `{ name, contact: { email? , phone? }, businessType, teamSize?, message?, consent: { privacy, version } }`
Validation: `name` 1–100 chars; at least one of `contact.email` (RFC 5322, ≤254) / `contact.phone` (Thai mobile or +E.164, normalised server-side); `businessType` ∈ enum maintained by Core (`aircon|electrical|plumbing|home_repair|multi_branch|other`); `teamSize` optional enum (`1|2-5|6-20|21+`); `message` ≤1000 chars, plain text (HTML stripped).
Response `202`: `{ "status": "received", "reference": "<opaque>" }`. Follow-up channel/SLA: **unconfirmed (Founder)**.

## 2. Sign-up — `POST /v1/public/signups`  (flag: `signup`)
Request: `{ businessName, ownerName, email, phone?, businessType, consent: { privacy, terms, version } }` — no password on the marketing site; account activation by an emailed single-use link handled by Core.
Validation: `businessName` 2–120; `ownerName` 1–100; `email` required, unique check **server-side without enumeration** (always 202); `phone` optional.
Response `202`: `{ "status": "verification_sent" }`. Tenant is created only after email verification and server-side checks (lifecycle `requested → trial`); trial terms/pricing: **unconfirmed (Founder)**.

## 3. Login — redirect only  (flag: `login`)
Website renders a link to the Core sign-in URL (**to be provided by Core**). The website never receives, stores or posts credentials, and sets no session cookies.

## 4. Feature status feed (optional, later)
`GET /v1/public/status` → `{ modules: { <moduleId>: "live|beta|building|planned" } }` could replace `features.mjs` statuses at build time. Until Core publishes it and the founder approves claims, `features.mjs` stays the single manual source.

## Open launch items (Founder / Core Platform)
- Public domain (logo artwork shows `findfix.net`, unconfirmed) → `SITE_URL`; production build refuses to run without a valid https origin (`npm run build:production`).
- Official contact channels → `company` in `src/config/release.mjs`.
- Pricing, trial terms, plan limits.
- Favicon / social image: only the original logo exists; supply an approved asset.
- Legal approval of `docs/legal/*` before any form collects personal data.
- Core confirmation of the contracts above, and of token names (`docs/BRAND_TOKEN_MAPPING.md`).
- Update feature chips only when Core releases a feature (`src/config/features.mjs`).
