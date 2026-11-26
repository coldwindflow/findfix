# Pending Founder decisions (website)

Run `npm run release:check` for the live list; production build refuses until it is empty.

| # | Decision | Where it lands |
|---|---|---|
| 1 | **Design approval** of FF-WEB-003-R1 (not yet approved) | — |
| 2 | **Public domain** (logo artwork shows `findfix.net`; unconfirmed) | `SITE_URL` → `npm run build:production` |
| 3 | **Official contact channels** | `src/config/release.mjs` → `company` |
| 4 | **Pricing** mode, plans and amounts | `src/config/pricing.mjs` |
| 5 | **Legal approval** of `docs/legal/*_DRAFT.md`, then `/privacy` `/terms` pages | `src/config/release.mjs` → `legal` |
| 6 | **Verify every product claim** against the live Core App, module by module | `src/config/features.mjs` (`status: 'live'`) |
| 7 | Core Platform confirmation of lead/signup/login contracts | `src/config/integration.mjs`, `docs/INTEGRATION.md` |
| 8 | Real product screenshots when Core App ships | `src/config/media.mjs`, `public/product/` |
| 9 | Approved favicon / transparent logo variant (optional) | `public/`, `Base.astro` |
