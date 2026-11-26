# FindFix commercial website (FF-WEB-001)

Static Astro site. Local development only; not deployed. Touches nothing outside `website/`.

```
npm install
npm run dev          # http://127.0.0.1:3001
npm test             # build + static checks (links, SEO, logo byte-identity, no fake claims)
npm run build && npm run preview   # then, in another shell:
npm run test:browser # real Chromium: 5 viewports × 8 pages, nav, mobile menu, a11y basics
npm run screenshots  # writes screenshots/{desktop,tablet,mobile}-*.png
```

- Content/flags: `src/data/site.mjs`. Tokens: `src/styles/tokens.css`. Components: `src/components/`.
- Logo: `public/findfix-logo.jpeg` is a byte-identical copy of `assets/findfix-logo.jpeg` (verified by test).
- Integration contract and open launch items: `docs/INTEGRATION.md`.
