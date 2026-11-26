# Website configuration architecture (FF-WEB-003-R1)

Goal: final commercial layout now; when Core Application ships, change **configuration**, not design.

| Concern | File | What lives there |
|---|---|---|
| Product content | `src/content/modules.mjs` | Customer-facing title/summary/points per module |
| Site content | `src/content/site.mjs` | Hero, pillars, chapters, steps, solutions, FAQ, about. Claims carry `requires: [moduleId]` |
| Product media | `src/config/media.mjs` | `abstract` visualizations or real `screenshot`s; `moduleMedia` maps module → visual |
| Feature configuration | `src/config/features.mjs` | `status` (live/beta/building/planned) + `visible`. Never rendered as text |
| Pricing configuration | `src/config/pricing.mjs` | `mode` (null/plans/contact), `plans` (founder-set amounts in satang), `core` included modules |
| CTA configuration | `src/config/cta.mjs` | Each CTA with `ready()`; only ready CTAs render (`firstReady(...)` fallback chain) |
| Integration configuration | `src/config/integration.mjs` | Core endpoints (lead, signup, login). null = CTA hidden |
| Release configuration | `src/config/release.mjs` | Company contact channels, legal approval |
| Release gate | `scripts/release.mjs` | `readinessProblems()` — every unverified claim / missing launch fact |

Components: `Media.astro` (renders any media id inside a canvas), `viz/Viz.astro` (abstract visuals: shapes only — no words, numbers or data, so nothing can be mistaken for a working screen), `PreviewSlot.astro` (founder review slots, **preview builds only**).

## Build modes
- `npm run build` (preview): final layout with every visible module, `noindex`, robots Disallow, review slots for missing facts.
- `npm run build:production`: refuses to build unless SITE_URL is a public https origin **and** `npm run release:check` is clean — i.e. every visible module/claim is `live`, contact confirmed, legal approved, pricing decided.

## Recipes
- **Real screenshot**: put the file in `public/product/x.png`; set `media.<id> = { kind: 'screenshot', src: '/product/x.png', width, height, alt }`. Tests fail if the file is missing.
- **Feature goes live**: set `features.<id>.status = 'live'` after Core delivery + founder approval.
- **Hide a module**: `visible: false` — it disappears from every page and from claims.
- **New module**: add to `content/modules.mjs` + `config/features.mjs`; optionally a visual in `config/media.mjs` and a chapter in `content/site.mjs`.
- **Pricing**: set `mode` and `plans` (amounts in satang) — pricing page renders plans; nothing invented.
- **Enable demo/signup/login**: fill `config/integration.mjs` after the endpoint in `docs/INTEGRATION.md` is verified (and legal approved for data-collecting CTAs). The `/signup` and `/contact#demo` routes must be built at that time.
