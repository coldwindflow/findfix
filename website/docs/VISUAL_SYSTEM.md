# FindFix visual system and motion (FF-WEB-VISUAL-002)

Written for: developers maintaining the website, and the Founder approving asset releases.

## 1. How new images are released

- **What every new image goes through.** It passes through one gate in `src/config/visuals.mjs`. Each asset has `released: false` until the Founder approves it.
- **Preview and staging builds** (`npm run build`, `npm run build:staging`) show the asset in its final layout. A dashed review note under the asset states what is still pending.
- **Production builds** (`npm run build:production`) behave as follows:
  - The site renders the previous visual instead, so the page still works without the asset.
  - No production page references an unreleased file. A test checks this on every page.
  - `scripts/prune-visuals.mjs` deletes unreleased files from `<out>/visuals/`, so they cannot be reached by URL.
- **Releasing an asset:**
  1. Complete the review named in its `gate` field.
  2. Set `released: true`, or set `logosReleased = true` for the logos and favicon.
  3. Rebuild and run `npm test`.
  4. Deploy only with Founder approval.
- **What is not released, and why:**

| Assets | Status |
|---|---|
| FF-HERO-001…006 (B04 banners) | **Blocked** (`blocked: true`): AI-drawn logos and unsupported claims. `visual()` returns nothing for them in any build, and a test enforces it. Product heroes use the B03 objects instead. |
| FF-SVC-001 / FF-SVC-002 | **Blocked**: they show unsafe work. Replaced by safe library photos: FF-NET-002 for air conditioning, FF-WEB-002 for maintenance. |
| FF-WEB-001 (home hero, v2) | Built by `scripts/compose-hero.mjs` from fresh captures of a private synthetic Core instance (8466f16; neutral names and a fictional address; header row with the tenant code cropped out) plus the package's person cut-out. Needs Founder acceptance. |

### Source files

Run:

`node scripts/import-visuals.mjs <master package dir> <completion package dir>`

This copies only the web-ready variants. Each file is verified against its package's `CHECKSUMS.sha256` before it is copied.

The import never copies master PNGs, concept images, contact sheets or reference boards.

The import resizes the original logos and does nothing else to them:
- the navy JPEG backing is kept;
- they are never redrawn or recoloured;
- they are never used as overlays.

## 2. Shared components

| Component | Purpose |
|---|---|
| `Visual.astro` | Renders one gated asset. Uses `<picture>` art direction (mobile file below 700 px), sets explicit width and height, and lazy-loads unless `eager`. Decorative assets get `alt` with `aria-hidden`. The optional `frame` setting applies the rounded frame. |
| `ProductCard.astro` | Product ecosystem card: the original product logo on a matching navy plate, plus the B03 object (decorative, contained, never cropped). The previous icon card is the fallback. The whole card is one link, so one keyboard stop. |
| `NetworkMap.astro` | FF-NET-003, inlined so the Thai labels are real text in the site font. Desktop is 21:9; below 700 px it switches to 4:5. Nodes reveal in sequence (opacity only). |
| `src/lib/svg.mjs` | Gives inline SVG IDs a per-use prefix, so gradients and labels don't collide. |

## 3. Design language: signature geometry

These rules live in `src/styles/signature.css`.

### Product accent pairs

| Product | Accent pair |
|---|---|
| Marketplace | gold / blue |
| Partner | blue / navy |
| Business | green / navy |
| Growth | green / gold |
| Pay | gold / green |
| Pro | navy / gold |

Each pair sets `--pa`, `--pb` and their tints. The pairs drive:
- the product page hero background;
- the card border highlight;
- the object stage.

### Product page heroes

Each product page gets the same structure: logo plate, status chip, HTML heading and calls to action, plus a visual. The visual differs by product:

| Product | Hero treatment |
|---|---|
| Partner | Photo hero (FF-NET-002) |
| Pro | Navy hero with gold accents |
| The other four | Light hero with the product object on a circular stage (slow dashed orbit) |

### Section rhythm on the home page

1. White hero.
2. Product ecosystem: Business on a wide card first, Marketplace (a supporting service) last.
3. Navy founding band: photo plus the "1,000" figure, labelled as a target.
4. Light blue tools.
5. White editorial customer stories.
6. Light green network section.
7. Blue registration steps.
8. Solutions image cards.
9. FAQ.
10. Navy closing call to action with the FF-WEB-003 edge graphic.

## 4. Motion tokens

These are defined in `src/styles/motion.css`, `:root`.

| Token | Value | Use |
|---|---|---|
| `--dur-fast` | 160ms | Hover colour, button press |
| `--dur` | 240ms | Card lift, menu, accordion, page transition |
| `--dur-reveal` | 560ms | Scroll entrance |
| `--stagger` | 60ms | Delay per item in a group |
| `--ease-standard` | cubic-bezier(.2,0,0,1) | State changes |
| `--ease-enter` | cubic-bezier(.16,1,.3,1) | Entrances |
| `--ease-exit` | cubic-bezier(.4,0,1,1) | Exits |

## 5. Motion patterns

### Scroll entrance
- **How to use it:** `data-reveal` takes one of `up` (default), `fade`, `scale` or `mask`. `data-stagger` on a container reveals its children in turn; set each child's order with the `--i` CSS variable. The old `.reveal` class uses the same tokens.
- **The observer:** a single IntersectionObserver in `Base.astro` drives all of these. Elements already scrolled past are revealed too.
- **Hidden states:** they apply only under `.js`, so content is visible if JavaScript fails.

### Hero
- **Text:** staggered transform-only entrance (existing behaviour).
- **Visual:** the `.hero-in` CSS animation, transform-only. It is never hidden and never waits for JavaScript, so it cannot delay LCP.
- **Decoration:** one floating gold "window" element and a slow background drift.

### Micro-interactions
- **Buttons:** press feedback (scale .98) and an arrow that slides on hover.
- **Cards:** hover lift, plus a gradient border highlight in the product's accent pair.
- **Images:** a slow zoom inside the frame.
- **Navigation:** an indicator that grows from the centre.
- **Mobile menu:** links stagger in.
- **FAQ:** smooth expand where `interpolate-size` is supported.
- **Focus:** one consistent focus ring.

### Page transitions
- A native cross-document `@view-transition` cross-fade. It never blocks navigation and needs no JavaScript.
- Browsers without support simply navigate normally.

### Reduced motion
- `prefers-reduced-motion: reduce` sets every token to 0 and removes all decorative and reveal animation.

### What the motion system deliberately does not do
- No scroll hijacking, intro screens or parallax that moves text.
- No cursor effects or canvas/WebGL.
- No animation library and no new dependency.

## 6. Performance rules for new visuals

- **Hero image:** use `eager` and `fetchpriority="high"` only on the real LCP image. It must stay at or below 120 KB at 1460 w.
- **Everything else:** lazy-load it, with width and height set.
- **Animated properties:** animate only `transform`, `opacity` and `clip-path`.
- **Above-the-fold elements:** never put `data-reveal` on them. It hides them until JavaScript runs and delays LCP. Use `.hero-in` instead.
- **Rows that contain text:** keep their height stable when the webfont swaps. Example: the home hero grid has `min-height: 600px` and `align-items: start`. Without that, swapping from fallback to webfont metrics moved the row below by CLS 0.17.
