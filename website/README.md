# FindFix commercial website

Static Astro site. Local development only; not deployed. Touches nothing outside `website/`.
Status: **N0 website ready for Founder review (FINDFIX-N0-WEB-FINAL)** — product family pages with genuine FINDFIX-UAT-001 screens (synthetic data, labelled), pre-launch status on every page, Founding Technician 1000 campaign, pre-registration wired to the existing Core App waitlist API (verified on a synthetic database). All public release gates closed until Founder approval — triage and decisions in `docs/PENDING_DECISIONS.md`.
Design: brand-led R3 + pre-launch pages (awaiting founder approval). Original logo only.

```
npm install
npm run dev                # http://127.0.0.1:3001 (no API: /register shows its honest "cannot connect" state)
npm test                   # build + unit/static checks (links, SEO, release gate, production build, contrast, config, waitlist logic)
npm run build && npm run preview   # then in another shell:
npm run test:browser       # real Chromium: 5 viewports × 19 pages, nav, mobile menu, keyboard focus, reduced motion
npm run test:a11y          # axe-core (WCAG 2.0/2.1/2.2 A/AA + best-practice), desktop + mobile + open menu
npm run lighthouse         # Lighthouse default settings → docs/lighthouse-results.json
npm run screenshots        # screenshots/{desktop,tablet,mobile}-*.png
npm run release:check      # lists every unverified claim / missing launch fact, grouped by triage tier
SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production   # profiles: informational | n0 | full
SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:candidate     # perf candidate → dist-candidate
npm run deploy:cf -- check|candidate|production|list|rollback <id>   # Cloudflare Pages (needs CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID)
npm run perf:isolated -- https://candidate.<project>.pages.dev        # PageSpeed Insights ×3 → docs/perf-evidence.json
BASE=https://findfix.net WWW=https://www.findfix.net npm run smoke:public
npm run perf:trace         # diagnosis: Lighthouse defaults + names the long main-thread task → docs/perf-trace.json
CORE_DIR=<Core worktree @344530a> npm run import:screens   # genuine product screens → public/product/*.webp
SITE_URL=https://<confirmed-domain> npm run build:production   # refuses unless SITE_URL is valid AND release:check is clean

# Pre-registration against the real Core App API (synthetic DB) — setup in docs/INTEGRATION.md §4
FINDFIX_API_UPSTREAM=http://127.0.0.1:3291 npm run serve:integrated   # site + allowlisted API on http://127.0.0.1:3002
BASE=http://127.0.0.1:3002 npm run test:browser
BACKEND_DIR=… SYNTH_ENV=… OUTBOX=… npm run test:register              # 34 checks, screenshots/register/*.png
```

Default builds are **preview**: `noindex`, robots Disallow, no sitemap, founder review slots for missing facts, legal pages as marked drafts. Only `build:production` is indexable; it renders no review slots and omits unapproved legal pages.
Configuration map: `docs/PRODUCT_SHOWCASE.md`. Products: `src/content/products.mjs` + `src/config/features.mjs → products`.

Docs (`docs/`): `PRODUCT_SHOWCASE.md`, `BRAND_TOKEN_MAPPING.md`, `INTEGRATION.md` (waitlist contract, proxy allowlist, Core-owner requirements, N0 checklist), `PENDING_DECISIONS.md`, `legal/*_DRAFT.md` (unapproved), `lighthouse-*.json`.
