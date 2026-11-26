# FindFix commercial website

Static Astro site. Local development only; not deployed. Touches nothing outside `website/`.
Status: **paused at `ff200cd`, waiting for Core Application integration.** Performance gate not passed (needs isolated CI) — see `docs/PENDING_DECISIONS.md`.
Design: brand-led R3 (awaiting founder approval). Original logo only.

```
npm install
npm run dev                # http://127.0.0.1:3001
npm test                   # build + unit/static checks (links, SEO, release gate, production build, contrast, config contracts)
npm run build && npm run preview   # then in another shell:
npm run test:browser       # real Chromium: 5 viewports × 8 pages, nav, mobile menu, keyboard focus, reduced motion
npm run test:a11y          # axe-core (WCAG 2.0/2.1/2.2 A/AA + best-practice), desktop + mobile + open menu
npm run lighthouse         # Lighthouse default settings → docs/lighthouse-results.json
npm run screenshots        # screenshots/{desktop,tablet,mobile}-*.png  (screenshots/before = FF-WEB-001 light, screenshots/r0-dark = FF-WEB-003 dark)
npm run release:check      # lists every unverified claim / missing launch fact
SITE_URL=https://<confirmed-domain> npm run build:production   # refuses unless SITE_URL is valid AND release:check is clean
```

Default builds are **preview**: `noindex`, robots Disallow, no sitemap, founder review slots for missing facts. Only `build:production` is indexable and it renders no review slots.
Configuration map: `docs/PRODUCT_SHOWCASE.md`.

Docs (`docs/`): `PRODUCT_SHOWCASE.md` (how to swap screenshots / add modules), `BRAND_TOKEN_MAPPING.md`, `INTEGRATION.md` (proposed contracts), `PENDING_DECISIONS.md`, `legal/*_DRAFT.md` (unapproved), `lighthouse-*.json`.
