# FF-WEB-RELEASE-001: visual redesign live on findfix.net

Written for: the Founder, FindFix Engineering HQ and whoever runs the next release.

## Release identifiers

| Item | Value |
|---|---|
| Authority | Founder (FF-WEB-RELEASE-001, 2026-12-03) |
| Commit | `6101432` (branch `feat/commercial-website`). There is no git remote, so nothing was pushed; earlier releases were also deployed from local commits. |
| Build | `SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production`: the release gate passes, 40 released visual files ship, 0 unreleased. The build metadata gives performance status "PASSED (isolated runner)"; that evidence was recorded before this redesign (see Limitations). |
| Deploy | `npm run deploy:site` (guarded). Cloudflare Worker `findfix-site`, **version `ce944a24-8c94-403a-a9f4-866d990c8e0a`**, created 2026-12-03 08:32:57 UTC (**15:32:57 ICT**) |
| Previous live version | `b1ddb173-bf16-4cc1-8edc-93565413a070` (commit b1a5bda, 2026-12-02) |
| Rollback | `cd website/workers/site && npx wrangler@4 rollback b1ddb173-bf16-4cc1-8edc-93565413a070` |

## Released and blocked assets

**Released** (approval list #1–7, 9–19, 22–28):

| Group | Assets |
|---|---|
| Homepage hero | FF-WEB-001 v2: real app screenshots with synthetic data; the disclosure "ภาพหน้าจอจริง · ข้อมูลตัวอย่างสังเคราะห์" is kept |
| Photos | FF-NET-001, FF-NET-002, FF-WEB-002, FF-SVC-003, FF-HUM-001, FF-HUM-002, FF-HUM-004 |
| Illustrations | FF-ILL-002, FF-ILL-003 |
| Graphics | FF-DEC-009, FF-NET-003, FF-WEB-003, FF-WEB-004 |
| Product objects | FF-OBJ-001 to FF-OBJ-004 |
| Original logos and favicon | Marketplace, Partner, Business, Growth, Pay, Pro, plus the symbol as the favicon |

**Blocked** (no build renders them; the files are not in the repository or the output):
- FF-HUM-003.
- FF-OBJ-005 and FF-OBJ-006. The Pay and Pro cards show the product's line icon instead; the /pay and /pro heroes use the previous hero.
- All six B04 banners.
- FF-SVC-001 and FF-SVC-002.

**Fallback:** customer story 02 uses the existing abstract visual.

## Verification

| Check | Result |
|---|---|
| `npm test` | 110 / 110 |
| Local smoke of the production `dist` (390 and 1440 px) | Pass |
| Live `findfix.net`, 18 routes × 390 and 1440 px | 0 overflow, 0 broken images, 0 hidden content, 0 console or CSP errors, 0 HTTP errors |
| Released files (40) | 40 / 40 return HTTP 200 live |
| Blocked and unreleased files, sampled (B04, SVC, HUM-003, OBJ-005/006, old review hero) | 404 live |
| `/privacy`, `/registration-terms` | 404 live (drafts are not published) |
| robots.txt, sitemap | 200 |
| Homepage noindex tag | None (indexable) |
| Review notes | None |
| `tests/public-access.mjs` (run by the deploy) | PASSED: DNS through 5 resolvers, HTTPS, http→https and www→apex redirects, external probes from Thailand and worldwide over IPv4 and IPv6, registration API not exposed |
| `tests/smoke-public.mjs` | PUBLIC SMOKE PASSED (73 checks): CSP and security headers, every page 200 with no console or CSP errors, no development data, no overflow at 390 px, internal routes unreachable, links valid |

## Limitations (not verified)

- **Not tested:** real Safari (macOS and iOS), real devices, and a screen-reader session. Playwright Firefox and WebKit (Windows) passed before the release, and the accessibility tree was checked automatically.
- **No performance data from real visitors yet.** Lab Lighthouse medians were 100 (preview build).
- **Isolated-runner performance not re-run for this design.** The `.release.json` status "PASSED (isolated runner)" reuses evidence recorded before the redesign.
- **Screenshots in the "app screenshot" sections are not recaptured yet.** They predate this release and still show the synthetic labels "Synthetic tenant r3o" and "Synthetic technician" in the image pixels. This is audit item P0 FF-SAAS-001/005/006, and the Founder's acceptance of those screens (`productScreensApproved`) is still pending.
