# Product showcase architecture (FF-WEB-003)

Goal: when Core Application ships, swap pictures, statuses and CTAs **without redesigning pages**.

## Separation of concerns

| Concern | File | Notes |
|---|---|---|
| Module content (title, summary, points, icon) | `src/data/modules.mjs` | No status, no layout |
| Feature availability | `src/data/availability.mjs` | `live / beta / building / planned`. Test gate forbids `live`/`beta` until deliberately changed |
| CTA configuration | `src/data/cta.mjs` | `enabled:false` CTAs are never rendered; each names the Core endpoint it `requires` |
| Product visuals | `src/data/product.mjs` | `media[id]` = `concept` (labelled illustration) or `screenshot` (real capture) |
| Storytelling order | `src/data/product.mjs` → `scenes` | Links a scene to a module and a media id |
| Layout | `src/pages/*.astro`, `src/components/**` | Reads the above; owns no product facts |
| Design tokens | `src/styles/tokens.css` | Brand palette + light/dark semantic tokens; mapping in `BRAND_TOKEN_MAPPING.md` |

## Independent components (`src/components/showcase/`)
- `ProductFrame.astro` — device frame (desktop window / phone) around a screenshot **or** a concept. Adds the badge automatically: real = “ภาพหน้าจอจริง”, concept = “ภาพประกอบแนวคิด · ไม่ใช่หน้าจอผลิตภัณฑ์จริง”.
- `Concept*.astro` + `registry.mjs` — illustration components; add one + one registry line for a new concept.
- `Showcase.astro` — scroll-driven storytelling; renders `scenes` only.

## Recipes
**Replace a concept with a real Dashboard/Mobile screenshot** (only a genuine capture of the running Core App):
1. Put the file in `public/product/calendar.png`.
2. In `src/data/product.mjs` change `media.calendar` to `{ kind: 'screenshot', src: '/product/calendar.png', width, height, surface: 'desktop', alt: '…' }`.
3. `npm test` fails if the file is missing. Every page that shows the scene updates; no layout edit.

**Add a module** (e.g. “Inventory”): add an entry in `modules.mjs`, one line in `availability.mjs`. It appears on Features/Pricing and (if status is building/beta/live) the homepage bento. Optional: a scene in `product.mjs`; optional bento span in `index.astro` (`span` map, default 4/12).

**Open a feature**: change its status in `availability.mjs` after Core Platform delivery and founder approval (also update the `config.test.mjs` gate deliberately).

**Enable a CTA**: set `enabled:true` + `href` in `cta.mjs` only after the endpoint in `docs/INTEGRATION.md` is verified.
