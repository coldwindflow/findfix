# FindFix commercial website

Static Astro site. Local development only; not deployed. Touches nothing outside `website/`.
Design: dark/light “night-to-day” technology identity (FF-WEB-003). Original logo only, shown on a white plate (the artwork is a JPEG on white).

```
npm install
npm run dev                # http://127.0.0.1:3001
npm test                   # build + unit/static checks (links, SEO, release gate, production build, contrast, config contracts)
npm run build && npm run preview   # then in another shell:
npm run test:browser       # real Chromium: 5 viewports × 8 pages, nav, mobile menu, keyboard focus, reduced motion
npm run test:a11y          # axe-core (WCAG 2.0/2.1/2.2 A/AA + best-practice), desktop + mobile + open menu
npm run lighthouse         # Lighthouse default settings → docs/lighthouse-results.json
npm run screenshots        # screenshots/{desktop,tablet,mobile}-*.png  (screenshots/before = pre-redesign)
SITE_URL=https://<confirmed-domain> npm run build:production   # refuses to build without a valid public https origin
```

Default builds are **preview**: `noindex`, `robots.txt` Disallow, no sitemap. Only `build:production` is indexable.

Docs (`docs/`): `PRODUCT_SHOWCASE.md` (how to swap screenshots / add modules), `BRAND_TOKEN_MAPPING.md`, `INTEGRATION.md` (proposed contracts), `PENDING_DECISIONS.md`, `legal/*_DRAFT.md` (unapproved), `lighthouse-*.json`.
