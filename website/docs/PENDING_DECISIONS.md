# Pending Founder decisions (website)

> **WEBSITE PREPARATION COMPLETE (checkpoint `1f1a2f4` accepted; website development frozen).** Founder setup checklist: `docs/FOUNDER_SETUP_CHECKLIST.md`. Waiting for Core remediation and the independent review; nothing further is planned on the website until then.
>
> **FINDFIX-WEB-INFRA-001 (2026-12-02):** mobile performance PASSED on an isolated runner (Cloudflare Browser Run, Lighthouse defaults, median 100 / TBT 13 ms / LCP 1.48 s / CLS 0.003; `docs/perf-evidence.json`) — the informational DEFERRED / UNVERIFIED record is superseded. N0 infrastructure, staging, secrets, costs and the activation/rollback/emergency checklist: `docs/N0_INFRASTRUCTURE.md`.

Run `npm run release:check` for the live list; production build refuses until it is empty.

## N0 preparation — 2026-12-02 · status: PREPARED, nothing activated
- Single entry point: `docs/N0_FOUNDER_APPROVAL_PACKAGE.md` (12 N0 requirements, decisions D1–D10 with recommended answers, provider and hosting evaluation, exact technical blockers). Technical runbook: `docs/N0_RUNBOOK.md`. Core/HQ coordination: `docs/HQ_CORE_COORDINATION.md`.
- Drafts for approval (all DRAFT, placeholders for facts only the Founder has): `docs/legal/N0_NOTICES_DRAFT.md` (the exact notice texts the form shows), `RETENTION_POLICY_DRAFT.md`, `FOUNDING_TECHNICIAN_TERMS_DRAFT.md`, updated privacy policy and registration terms.
- Built and tested, NOT deployed: 3-route proxy in `workers/site` (off by default; live behaviour unchanged), e-mail OTP gateway `workers/otp-gateway`, `tests/integration/n0-isolation-check.cjs` (clean N0 DB passes; seeded UAT copy and reused keys fail), `scripts/perf-evidence-from-reports.mjs` + `ci/lighthouse-isolated.yml`. `npm test` includes `tests/n0-infra.test.mjs`.
- Performance: still DEFERRED / UNVERIFIED (PSI keyless quota exhausted; no key; no repo for CI). N0 and full still require isolated evidence.
- Gate flags in `src/config/release.mjs`: all false.

## PRELAUNCH-FINAL — 2026-12-02 · campaign-ready informational site; registration still closed
- **Production:** commit `b1a5bda` deployed 2026-12-02 07:12 UTC as Worker `findfix-site` version `b1ddb173-bf16-4cc1-8edc-93565413a070` via `npm run deploy:site`; previous version `cc2ad1b2-00da-424d-82e9-74af08d83214` (rollback: `cd workers/site && npx wrangler@4 rollback cc2ad1b2-00da-424d-82e9-74af08d83214`). After deploy: `check:public-access` PASS (Thailand 12/12 IPv4 + 12/12 IPv6, consumer ISPs 11/12 — TELUS resolver refusal), artifact smoke 71/71, live axe 0 violations, live screenshots in `screenshots/public/`.
- Conversion fixes (confirmed problems only): buttons no longer say "register" while collection is closed (labels follow `prelaunch.registrationAuthorized`); four audience entry points on the homepage incl. corporate customers, each linking to its pre-selected form type; Founding page and homepage have their own 1200×630 sharing cards (`npm run og`).
- Attribution without tracking: `npm run campaign:links`, `docs/CAMPAIGN_ATTRIBUTION.md`; a test fails the build if any tracker or cookie code appears.
- Verified: `npm test` 103/103 · `test:register` 68/68 against the unmodified N0 edge (all four kinds through the full data-subject lifecycle) · browser 5 × 19 pages · axe 0 violations.
- Deploy procedure: `npm run build:production` (informational) → `npm run deploy:site` (refuses non-informational, candidate, stale or uncommitted builds; then runs the public accessibility check and prints the rollback command).
- Decisions added: D11 cookieless analytics (proposal: off), D12 GitHub publication scope (`docs/GITHUB_PUBLICATION_SCOPE.md`).

## INCIDENT — "findfix.net not reachable from a real device / ChatGPT" (2026-12-02, reopened deployment)
| Question | Finding (evidence) |
|---|---|
| Registrar / delegation | Registered 2026-12-01 16:00 UTC at Cloudflare Registrar; registry (RDAP) lists dax/gracie.ns.cloudflare.com; no clientHold/serverHold; zone active, not paused, Free plan |
| DNSSEC / DS | Unsigned delegation (RDAP `delegationSigned:false`, no DS at the parent) → no DS mismatch possible |
| Apex + www records | A and AAAA present on both; authoritative, system resolver (home router), Cloudflare, Google and Quad9 all return the same Cloudflare anycast sets (identical on re-query) |
| Workers custom domains | `findfix.net` → findfix-site and `www.findfix.net` → findfix-www-redirect: enabled, certificates present; apex cert Google Trust Services WE1 (valid to 2027-03-01); TLS 1.2, TLS 1.3 and HTTP/1.1 all 200 |
| IPv4 / IPv6 | IPv4 200 with default DNS. IPv6: **this development machine has no working IPv6 at all** (Google and Cloudflare IPv6 endpoints also time out) so its IPv6 failure is local; from Thai probes IPv6-only HTTPS is 200 (12/12) |
| Plain requests, no overrides | curl and Node through the system resolver: apex 200, www 301 → apex, http 301 → https |
| Independent networks | Globalping probes using their own resolvers: Thailand IPv4 12/12 and IPv6 12/12 (AIS fibre, AIS/AWN mobile, True, KeFF, Siamdata…), eyeball ISPs worldwide 11/12; Thai ISP resolvers all NOERROR with the A record. Crawler identities (ChatGPT-User, OAI-SearchBot, GPTBot) get 200 |
| **Root cause (most probable, NOT proven for the Founder's device)** | **Negative DNS caching.** Until ≈20:15 UTC the zone had no A/AAAA records for the apex or www (they were created when the Worker custom domains were attached). Resolvers cache that "no data" answer for the SOA minimum, **1800 s**. Direct evidence of the mechanism: this machine's own router resolver returned **IPv6 only, then not-found** for the apex right after the records existed, because I had queried the apex early (before records) — then it recovered by itself. A device, ISP resolver or the AI fetcher that looked the name up in that window sees a failure until its cache expires; some ISP resolvers keep negative answers longer |
| What was wrong in my earlier report | I called the site "live" on the basis of a smoke test that **forced DNS through 1.1.1.1** — that bypassed exactly the layer that failed. The check script now refuses to treat forced resolution as accessibility evidence |
| Applied fix | No site or DNS change was needed (nothing was broken at the time of testing). Added `npm run check:public-access` (no overrides + external networks) and a warning in `smoke:public`. All services unchanged: registration closed, `/api/*` 404, no Core service, no CWF/AEON resource touched |
| Not verifiable from here | The Founder's device and network; ChatGPT's fetcher (its IPs, and any Cloudflare bot/AI-crawler setting on the zone — the available token cannot read zone security settings); Google Safe Browsing (lookup blocked by Google's bot check) |
| If it still fails for the Founder | Send: the exact browser error text (e.g. ERR_NAME_NOT_RESOLVED / ERR_CONNECTION_TIMED_OUT / certificate warning), which network (Wi-Fi/mobile carrier), the time, and the result of opening the same URL on mobile data. Quick fixes: flush the device DNS cache (Windows `ipconfig /flushdns`; phone: toggle airplane mode), or set the device DNS to 1.1.1.1. For ChatGPT: Cloudflare dashboard → Security → Bots / AI Crawl Control — confirm AI crawlers are not blocked for findfix.net (Founder-side setting) |

## LIVE — 2026-12-02 · https://findfix.net · informational profile · commit `3b7950f`
| Item | Status | Evidence |
|---|---|---|
| Hosting | Cloudflare Workers static assets (free plan), Worker `findfix-site`, version `cc2ad1b2-00da-424d-82e9-74af08d83214`, custom domain `findfix.net`; `findfix-www-redirect` (version `a41baefc-…`) on `www.findfix.net` | `workers/site`, `workers/www-redirect` |
| Why Workers, not Pages | Pages custom domains need a DNS record the deployment session may not create (OAuth: no DNS-write scope); Worker custom domains let Cloudflare create the records and certificate. Same build, same `_headers`. Pages project `findfix-web` remains (candidate `noindex`; its production alias carries canonical → findfix.net) | — |
| DNS | apex + www created by Cloudflare for the custom domains; no other record touched (the account's other zones untouched) | 1.1.1.1: findfix.net → 104.21.33.43 / 172.67.141.41 |
| TLS | certificate `findfix.net`, `*.findfix.net`; HSTS `max-age=31536000` (no includeSubDomains) | smoke |
| Redirects | http → https 301 (site Worker script); www → apex 301, path + query kept | smoke |
| Public smoke (origin) | 74/74 — all 16 public pages × mobile + desktop … **this run forced DNS through 1.1.1.1, so it proves the origin only, not public reachability** (see the incident below). Re-run without overrides: `BASE=https://findfix.net WWW=https://www.findfix.net npm run smoke:public` | smoke |
| **Public accessibility** | `npm run check:public-access` — **31/31 PASSED** on 2026-12-02 ≈04:10 ICT: registry, DNSSEC, authoritative + system + 1.1.1.1/8.8.8.8/9.9.9.9 (A and AAAA), plain HTTPS/redirects through the system resolver, and independent networks (12/12 Thai probes IPv4, 12/12 IPv6, 11/12 consumer ISPs worldwide; the one failure is TELUS Canada's own resolver REFUSED) | `tests/public-access.mjs` |
| Third-party scripts | none. Cloudflare's automatic Web Analytics injection was found live and stopped (`Cache-Control: no-transform` on HTML); it had been blocked by CSP before | smoke: 0 CSP errors |
| Registration / OTP / Marketplace / payments / Core | disabled: `/register` closed by build, no API on this origin (`/api/*` 404), no Core service deployed | smoke |
| **Performance** | **DEFERRED / UNVERIFIED** (Founder decision 2026-12-02, informational only). PSI keyless quota 429 again after deployment. N0 and full still require isolated evidence | `npm run perf:isolated -- https://findfix.net` with `PSI_API_KEY` or `%USERPROFILE%\.findfix\psi-api-key` |
| Rollback | drill executed: rolled back to `21a7ff57`, then forward to `cc2ad1b2` (both recorded in `wrangler deployments list`) | `cd website/workers/site && npx wrangler@4 deployments list` → `npx wrangler@4 rollback <version-id>` |
| Recovery (take the site offline) | remove the custom domain: Cloudflare dashboard → Workers & Pages → `findfix-site` → Settings → Domains & Routes → remove `findfix.net` (Cloudflare deletes the record it created); same for `findfix-www-redirect`. Nothing else in the zone depends on them | — |
| Local DNS note | this network's resolver kept a negative cache for findfix.net for a while after launch; public resolvers answer correctly | — |

## Checkpoint — 2026-12-01 · FINDFIX-N0-WEB-INTEGRATION + FINDFIX-PUBLIC-LAUNCH-001 · status: INFORMATIONAL RELEASE READY EXCEPT 2 BLOCKERS, not deployed
- Core tested: **FINDFIX-N0-CORE-001 @ `9ab462f`**, the unmodified N0 edge (`server/n0-main.js`) with the real e-mail OTP adapter pointed at a loopback stub, fresh synthetic DB `findfix_n0synth` (private cluster). `test:register` **51/51**: 4 applicant kinds from `config.applicant_kinds`, e-mail only (`contact_kinds`), `CONTACT_KIND_NOT_SUPPORTED`, `OTP_DELIVERY_FAILED`, `Retry-After` wait text, `request_id` reference, duplicate, consent, export/withdraw/delete, kill switch (switch off mid-challenge → closed, no success), route isolation (20 internal paths 404), honeypot.
- Truthful copy: the 8 claims behind the 10 "requires live" items render their pre-launch wording (`pre`) until the modules are live; no page says registration is open while `prelaunch.registrationAuthorized` is false.
- Screens: Pay, Pro, Growth replaced with **populated** captures from a private reproduction of the UAT-001 synthetic environment (Core `9ab462f` + its own `scripts/uat-seed.js` through the real API, separate database on the private cluster; shared `findfix_uat` untouched) — `tests/integration/capture-populated.cjs`, provenance in `docs/product-screens.json`. Marketplace, Partner, Business keep the gallery captures.

## Release profiles (`scripts/release.mjs`; each is a superset of the previous; full-product rules unchanged)
| Profile | Build | Today |
|---|---|---|
| **A informational** | `SITE_URL=https://findfix.net FINDFIX_PROFILE=informational npm run build:production` — registration static-closed (no API call), strict CSP with script hashes (`_headers`), sitemap/robots for public pages only | **BLOCKED by 1 item: isolated performance evidence** (`docs/perf-evidence.json`) |
| **B N0** | `FINDFIX_PROFILE=n0` | 12 items: legal, registration terms, retention, privacy notice/FND-11, Founding terms, campaign wording, contact, production OTP, independent security review, infrastructure, Founder authorization (+A) |
| **C full** | `FINDFIX_PROFILE=full` (default) | 38 items (B + 8 modules, 6 products, 10 claims live, screens accepted, pricing) |
Tests prove: N0 with everything granted still fails `full`; every A/B item is also in C; informational refuses `registrationAuthorized`; no approval flag is set in the repository.

## Launch status (findfix.net)
| Item | Status |
|---|---|
| Build, headers, sitemap/robots, SEO, registration closed | COMPLETED + VERIFIED locally on the production candidate (`npm run smoke:public` 71/71 against the served candidate; axe 0) |
| Hosting | Cloudflare Pages (zone already on Cloudflare: NS `dax`/`gracie.ns.cloudflare.com`; apex and www have **no DNS records** today); `scripts/deploy-cloudflare.mjs` check / candidate / production / list / rollback; free plan, nothing purchased |
| **Account access** | **BLOCKED** — the local Wrangler OAuth login expired and cannot refresh non-interactively; no API token on this machine |
| Performance | **NOT VERIFIED** — needs the candidate on a public URL, then `npm run perf:isolated -- <url>` (PageSpeed Insights = Google-hosted Lighthouse, default mobile settings). Dev-machine traces stay diagnosis only |
| Deployment, DNS, HTTPS, public smoke | NOT RUN (blocked by access) |
**Minimum Founder action:** create a Cloudflare API token (Account › Cloudflare Pages: Edit; Zone findfix.net › Zone: Read, DNS: Edit, Single Redirect: Edit) and provide `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` in the shell (or run `npx wrangler login` interactively once). Then, in order: `deploy:cf candidate` → `perf:isolated` → (if the gate passes) `build:production` → `deploy:cf production` → `smoke:public` on https://findfix.net. Rollback: `deploy:cf list` → `deploy:cf rollback <id>`.

## Checkpoint — 2026-12-01 · FINDFIX-N0-WEB-FINAL · status: N0 WEBSITE READY FOR FOUNDER REVIEW, release gates CLOSED
- Branch `feat/commercial-website`, base `11f4080`. Not merged, pushed or deployed. Registration closed (Core switch OFF; synthetic DB left `closed`).
- **Product screenshots:** genuine Core App screens from the FINDFIX-UAT-001 gallery (Core `344530a`, `docs/evidence/ui-001/r4`) on every product page, in a labelled section: Marketplace `marketplace/home`, Partner `partner/home`, Business `business/calendar-week`, Growth `growth/growth`, Pay `pay/finance`, Pro `pro/contracts`. Crop to first screen + resize to WebP only (`npm run import:screens`); provenance and SHA-256 in `docs/product-screens.json`. Each is labelled "ข้อมูลตัวอย่างสังเคราะห์"; gallery limitations shown (Growth: no external sending; Pay: no online payment, no escrow). Gallery founder acceptance is still pending → gate item #16.
- **Pre-launch status** now stated on every page (strip under the header) and as a status chip on each product page; copy corrected where it went beyond the app (Partner field steps / network offers, Pay profit wording, homepage "ใช้ได้จริง").
- **Applicant types:** config-driven (`src/config/integration.mjs → applicantKinds`). Technician and business ON; corporate customer and consumer prepared but OFF — FINDFIX-N0-CORE-001 has published no contract (no `CORPORATE_CUSTOMER`/`CONSUMER` anywhere in the Core repo at `344530a`). A test forbids enabling a kind the Core API is not verified to accept.
- Photography: none available; abstract visuals retained (not an N0 blocker).
- Verified: `npm test` 82/82 · browser 5 viewports × 19 pages · axe 0 violations · `test:register` 34/34 (real Core API, synthetic DB).

## Release triage (`npm run release:check` — 30 items; every item still blocks a production build)
| Tier | Items | Resolution |
|---|---|---|
| **Mandatory N0 release blocker** (15) | 10 FAQ/pillar claims that require modules/products to be live; pre-registration approval; Founding Technician 1000 terms; public contact channel; legal approval; pricing mode | Founder: approve or reword/hide each claim (#6, #15), FND-11 (#12), FND-08 (#13), contact (#3), legal (#5), pricing mode (#4 — `contact` is enough for N0) |
| **Founder approval required** (1) | product screenshots (FINDFIX-UAT-001) | accept (#16) or set `productScreens` empty → abstract visuals only |
| **Full product launch requirement** (14) | 8 modules + 6 products not `live` | disclosed on every page as not yet open; flip to `live` only after verification in the shipped app |
| Optional improvement (0) | — | photography (#11), favicon (#9) are tracked as decisions, not gate items |

Not in `release:check` but **mandatory for N0**: domain/`SITE_URL` (#2), Core-owner B1 OTP provider, B2 origin + `TRACKING_LINK_KEY`, B3 trust proxy, B6 notice activation + collection switch (`docs/INTEGRATION.md §3`), hosting/TLS, performance gate on an isolated runner (#10). Whether N0 may publish with products still `building` (status disclosed) needs a separate N0 release target — Founder decision #17; the gate is not relaxed until then.

## Performance — trace finding (N0-WEB-FINAL)
| Evidence (mobile, Lighthouse defaults, this dev machine) | Result |
|---|---|
| Homepage official runs `docs/lighthouse-n0-home-run1..3.json` | 66 / 67 / 66 · LCP 1.20–1.26 s ✅ · CLS 0–0.043 ✅ · TBT 4.0–8.7 s ❌ |
| Traced runs `docs/perf-trace-n0.json` (home, text-only control page, /pricing; 3 each, host CPU load recorded) | the longest main-thread task in **every** run is `ProxyMain::Stop` inside `~LayerTreeHost` at ≈1.05–1.13 s after navigation — the renderer blocks until GPU-process raster finishes (`RasterImplementation::Finish`, Skia Graphite/Dawn software raster). It is the whole "other/unattributable" bucket. |
| Control page (plain HTML, no CSS/JS/images) | same teardown at the same time: 87–169 ms → score 81–92 |
| /pricing (same build, same hour) | 100 (TBT 49 ms) in one batch, 67–69 (TBT 3.8–7.5 s) in the next |

Ruled out by trace/A-B: JavaScript (script evaluation 35–92 ms), third-party (none), fonts, layout (≤0.9 s total, unthrottled), image loading, hero animations (disabling them did not help). Confirmed and fixed: the vector hero image was the largest first-frame raster cost; it is now served as build-time WebP rasters of the same SVG (`/media/platform-blue-{720,1080,1460}.webp`), first-frame raster flush −12…18 % in paired runs. **Conclusion:** the remaining TBT comes from the compositor teardown waiting on software GPU raster on a contended host (host CPU load 8–94 % during runs; VS Code, Chrome and Codex running; stopping them is not permitted). It cannot be measured honestly here. **Blocker:** no isolated runner exists — this worktree has no git remote and no CI configuration, and pushing is not authorised. Re-measure with `npm run lighthouse` (acceptance) and `npm run perf:trace` (diagnosis) on a dedicated runner (#10).

## Performance gate — NOT PASSED (history: FF-WEB-004)
| Requirement (mobile homepage, default Lighthouse settings, median of 3) | Last result on dev machine | Status |
|---|---|---|
| Performance ≥ 90 | 66 / 67 / 66 → median **66** | ❌ (environment-bound, see above) |
| TBT ≤ 200 ms | median **6.3 s** | ❌ |
| LCP ≤ 2.5 s | 1.20–1.26 s | ✅ |
| CLS ≤ 0.1 | 0–0.043 | ✅ |
| Accessibility | 100 (axe: 0 violations) | ✅ |

Earlier evidence kept as-is: `docs/lighthouse-ff004-run1..3.json`, `docs/lighthouse-prelaunch*.json`. **Release rule (unchanged):** before any production release the gate must pass on an **isolated CI environment** (dedicated runner, no concurrent workloads, default Lighthouse settings, median of 3 mobile runs of the production build).

## Decisions
| # | Decision | Where it lands |
|---|---|---|
| 1 | **Design approval** of the current design (R3; not yet approved) | — |
| 2 | **Public domain** (logo artwork shows `findfix.net`; unconfirmed) | `SITE_URL` → `npm run build:production` |
| 3 | **Official contact channels** | `src/config/release.mjs` → `company` |
| 4 | **Pricing** mode, plans and amounts | `src/config/pricing.mjs` |
| 5 | **Legal approval** of `docs/legal/*_DRAFT.md`, then `/privacy` `/terms` pages | `src/config/release.mjs` → `legal` |
| 6 | **Verify every product claim** against the live Core App, module by module | `src/config/features.mjs` (`status: 'live'`) |
| 7 | Core Platform confirmation of lead/signup/login contracts | `src/config/integration.mjs`, `docs/INTEGRATION.md` |
| 8 | Real product screenshots when Core App ships | `src/config/media.mjs`, `public/product/` |
| 9 | Approved favicon / transparent logo variant (optional) | `public/`, `Base.astro` |
| 10 | **Performance gate on isolated CI** (above) | CI pipeline (to be set up with Core Platform) |
| 11 | **Licensed service photography** (source, licence, model releases) — none exists | `src/config/media.mjs` (add a `photo` kind with licence fields when supplied) |
| 12 | **Pre-registration approval** (FND-11): privacy notice text, legal basis, retention, marketing wording; OTP provider; collection switch | Core App notices + `src/config/release.mjs → prelaunch.waitlistApproved` |
| 13 | **Founding Technician 1000 terms** (FND-08): eligibility, benefits, limits — none stated on the site | `src/config/release.mjs → prelaunch.foundingTermsApproved`, `docs/legal/REGISTRATION_TERMS_DRAFT.md` |
| 14 | ~~Corporate-customer and consumer registration~~ — DONE by Core 9ab462f; the form offers all four kinds the backend lists | — |
| 15 | Product family copy (Marketplace, Partner, Business, Growth, Pay, Pro) verified against the shipped app | `src/content/products.mjs`, `src/config/features.mjs → products` |
| 16 | **Accept the FINDFIX-UAT-001 product screens** shown on product pages (synthetic data, labelled) | `src/config/release.mjs → prelaunch.productScreensApproved`, `src/config/media.mjs → productScreens` |
| 17 | ~~N0 release target~~ — implemented as release profiles A/B/C (FINDFIX-PUBLIC-LAUNCH-001 §7); no approval granted | `scripts/release.mjs` |
| 18 | ~~Cloudflare access~~ — done (Wrangler login); still missing for zone settings: Always Use HTTPS / Web Analytics toggles (handled in the site instead) | — |
| 19 | Optional: privacy page for the informational site (hosting logs) before legal approval of the full policy | `docs/legal/` |
| 20 | **PageSpeed Insights API key** (free) to complete the deferred performance verification of the live site | `%USERPROFILE%\.findfix\psi-api-key` (outside the repo) |
| 21 | N0 decisions D1–D10 (organisation facts, retention, e-mail OTP provider, N0 host, marketing consent, Founding terms, counsel, security reviewer, performance method, collection authorization) | `docs/N0_FOUNDER_APPROVAL_PACKAGE.md` §2 |
