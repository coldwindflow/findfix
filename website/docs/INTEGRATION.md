# Website ↔ Core Platform integration contract

The website is static and calls no backend. These CTAs stay **hidden/disabled** (`src/data/site.mjs` → `flags`) until Core Platform delivers and verifies the matching endpoint. Nothing here is implemented; do not enable a flag before it is.

| Flag | CTA unlocked | Contract (proposed, owned by Core Platform) |
|---|---|---|
| `signup` | "สมัครใช้งาน" | `POST /v1/public/signups` {businessName, ownerName, email, phone, consent} → 202; email verification; rate-limited; tenant created server-side only |
| `demoRequest` | "ขอเดโม" form on `/contact` | `POST /v1/public/leads` {name, contact, businessType, message, consent} → 202; honeypot + rate limit; minimal PII; idempotency key header |
| `login` | "เข้าสู่ระบบ" | Redirect to Core Platform sign-in URL (to be provided); no credentials handled by the website |

Other requirements to confirm before launch (founder / Core Platform):
- Public domain (logo artwork shows `findfix.net`, unconfirmed) → set `SITE_URL` for canonical, sitemap, robots, Open Graph.
- Official contact channels → fill `contact` in `src/data/site.mjs`; the contact page renders only what is set.
- Pricing, trial terms and plan limits → pricing page currently shows structure only, no amounts.
- Favicon / social image: only the original logo is used; no derived mark has been drawn. Supply an approved favicon asset.
- Privacy policy / terms pages are required before any form collects personal data (legal gate).
- Feature status chips ("อยู่ระหว่างพัฒนา") must be updated per feature as Core Platform releases it.
