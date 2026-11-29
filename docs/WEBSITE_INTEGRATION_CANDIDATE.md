# Website integration candidate (N0) — isolated proposal, nothing deployed or merged

Scope: how the existing commercial website (`C:\Projects\FindFix-Web`, branch `feat/commercial-website`, an Astro static site) can connect to the pre-launch backend. **The FindFix-Web worktree was only read; no file in it was changed, nothing was pushed or merged.** No real waitlist data is collected: the backend switch `waitlist_collection_active` is off by default and is moved only by the database owner.

## What exists in this repository
- Landing page and form served by the application itself: `/join.html` (same origin, strict CSP, original logo and design tokens).
- Public API: `GET /api/public/waitlist/config`, `POST /api/public/waitlist`, `POST /api/public/waitlist/manage`, `GET /api/public/founding`, `GET /api/public/providers[...]`.

## Mapping from the website's proposed contract (website `docs/INTEGRATION.md`, status: proposal)
| Website proposal | Core implementation | Gap / decision |
|---|---|---|
| `POST /v1/public/leads` | `POST /api/public/waitlist` | path differs; a reverse-proxy rewrite or a one-line change in the website's `src/config/integration.mjs` |
| `Idempotency-Key` header | duplicates are detected by a keyed hash of the normalized contact (one record, same response) | equivalent for this endpoint; the header is not required |
| honeypot field `website` | same name; non-empty → 202, nothing stored | compatible |
| `consent.privacy` + `consent.version` | `consent_processing: true` + `notice_version`; separate optional `consent_marketing` + `marketing_notice_version` | map the website's object to these fields |
| `businessType`, `teamSize`, `message` | not collected (minimal data: kind, name, one contact, optional province/trade) | decide whether more fields are justified; each needs notice wording |
| error envelope `{error:{code,message,fields}}` | `{error:"CODE"}` | the website must map codes; success is shown only after 2xx |
| CORS limited to the site origin | NOT supported: the API is same-origin only and rejects cross-origin writes | serve the site and API under one origin (reverse proxy) or add an allowlisted origin after review |
| `rate_limited` + `Retry-After` | 429 `TOO_MANY_REQUESTS` (no `Retry-After` yet) | optional |

## Candidate integration steps (to be done in a separate branch of the website repo by its owner)
1. Keep the Astro pages static; point CTAs to `/join.html` on the application origin, or embed nothing cross-origin.
2. If a form must live on the Astro site: add a same-origin proxy rule `/api/public/* → application` and post to `/api/public/waitlist`.
3. Copy must stay factual: describe the plan as a roadmap ("กำลังเตรียม"), never promise prices, free quotas, ratings, member counts or verification that does not exist, and show no internal engineering status.
4. The privacy notice text on both sites must be the notice version activated in the platform console.

## Not done / blockers
Founder approval of the privacy notice texts, legal basis and retention; website design approval (website TASKS: pending); production hosting and TLS; any publication.
