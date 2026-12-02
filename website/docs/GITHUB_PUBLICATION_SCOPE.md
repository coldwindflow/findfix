# Website — sanitized GitHub publication scope (prepared, NOT pushed)

Scan date 2026-12-02, branch `feat/commercial-website`, tree under `website/` (303 tracked files, ≈56 MB). Nothing was pushed; no history was rewritten. Publishing anything public needs the Founder's approval of this scope (package D12).

## Scan results
| Check | Result |
|---|---|
| Secrets (cloud keys, private keys, Slack/GitHub/OpenAI/Google tokens, OAuth tokens, inline API keys) | **none** in the tree |
| 32/64-hex key-like literals (excluding the npm lockfile and raw report JSON) | **none** |
| Environment files with values | none tracked (synthetic `.env` files live outside the repository; only variable *names* appear in docs) |
| E-mail addresses in tracked text | test fixtures only (`example.test`, `a@b.co`, `n0.example`) and the placeholder `no-reply@mail.findfix.net` |
| Other projects (CWF, AEON) | **no reference** in the website tree |
| Personal data | none (all registration tests use synthetic data; screenshots show synthetic demo data, labelled) |
| **Commit metadata** | **all 31 website commits carry the Founder's personal e-mail as author** — visible in any pushed history and not removable without rewriting history |
| Size | 56 MB, mostly PNG screenshots (incl. an obsolete `screenshots/r0-dark/` set) and raw Lighthouse/trace JSON in `docs/` |

## Proposed public scope: a single fresh snapshot commit (no history)
**Include:** `src/`, `public/`, `scripts/`, `workers/`, `tests/` (synthetic only), `ci/`, `astro.config.mjs`, `package.json`, `package-lock.json`, `README.md`, `docs/INTEGRATION.md`, `docs/CAMPAIGN_ATTRIBUTION.md`, `docs/PRODUCT_SHOWCASE.md`, `docs/BRAND_TOKEN_MAPPING.md`, `screenshots/public/` (current live screenshots).
**Exclude (private until approved / internal):** `docs/legal/*` (unapproved drafts — must stay private), `docs/PENDING_DECISIONS.md`, `docs/N0_FOUNDER_APPROVAL_PACKAGE.md`, `docs/HQ_CORE_COORDINATION.md`, `docs/N0_RUNBOOK.md` (infrastructure detail), `docs/GITHUB_PUBLICATION_SCOPE.md`, raw `docs/lighthouse-*.json`, `docs/perf-*.json`, `docs/product-screens.json` (internal provenance paths), `screenshots/` except `screenshots/public/`.
**Author identity:** commit the snapshot with a no-reply identity chosen by the Founder (e.g. the GitHub `…@users.noreply.github.com` address). A **private** repository (HQ plan, `docs/STAGING_READINESS.md` in the Core repo) may carry the full history instead; HQ notes the same author-e-mail question for the Core repository.

## Commands (run only after approval; the target repository must already exist)
```
git -C website archive --format=tar HEAD -- src public scripts workers tests ci astro.config.mjs package.json package-lock.json README.md docs/INTEGRATION.md docs/CAMPAIGN_ATTRIBUTION.md docs/PRODUCT_SHOWCASE.md docs/BRAND_TOKEN_MAPPING.md screenshots/public | tar -x -C <empty-folder>
# in <empty-folder>: git init; git add -A; git -c user.name="FindFix" -c user.email="<approved no-reply>" commit -m "FindFix website snapshot"; git remote add origin <approved repo>; git push origin HEAD
```
Before pushing, re-run: `npm test` in the snapshot and the scan commands at the top of this file.
