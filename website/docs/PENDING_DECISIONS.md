# Pending Founder decisions (website)

| # | Decision | Blocks | Where it lands in code |
|---|---|---|---|
| 1 | **Public domain** (logo artwork shows `findfix.net`; unconfirmed) | Production build, canonical/sitemap/OG, indexing | `SITE_URL` env → `npm run build:production` |
| 2 | **Official contact channels** (email, phone, LINE, address, hours) | Real contact page, any lead handling | `contact` in `src/data/site.mjs` |
| 3 | **Pricing, trial terms, plan limits** | Pricing page amounts, Terms §4 | `pricingStages` in `site.mjs` (no amounts today) |
| 4 | **Favicon / social image** asset (approved original artwork only) | Browser tab icon, richer share cards | `public/`, `Base.astro` |
| 5 | **Legal approval** of Privacy Policy + Terms (and company details) | `/privacy` `/terms` pages, any form, any analytics | `docs/legal/*_DRAFT.md` |
| 6 | **Core Platform confirmation** of signup / lead / login contracts | Enabling CTAs | `docs/INTEGRATION.md`, `src/data/cta.mjs` |
| 7 | **Feature availability claims** (when a module is truly live/beta) | Status chips, honesty gate test | `src/data/availability.mjs`, `tests/config.test.mjs` |
| 8 | **Real product screenshots** once Core App ships | Replace concept illustrations | `src/data/product.mjs`, `public/product/` |
| 9 | Transparent-background logo variant (optional; original is JPEG on white) | Cleaner header on dark | `public/` |
