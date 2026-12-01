# Repository publication plan and secure staging readiness (FINDFIX-HQ-CONNECT-001)

Status: **PREPARED, NOT EXECUTED.** Nothing was pushed, no repository was created, no DNS or tunnel was changed, no infrastructure was bought. Each step below needs the Founder's confirmation.

## A. Private GitHub repository

### Findings
* Git has **no remote** configured; the GitHub CLI (`gh`) is not installed; the unauthenticated GitHub API answers 404 for `coldwindflow/findfix` (does not exist publicly; a private repo would also answer 404). The Founder's visible public repos are CWF ones. Credentials live in Git Credential Manager; they were **not** read or used.
* Therefore I could not verify or create the repository. Needed from the Founder: either create the **empty PRIVATE** repository `coldwindflow/findfix` (no README/license/gitignore) and tell me, or authorize a GitHub CLI/token login for this one action.

### Secret and privacy scan (143 commits on all refs, 16 refs; performed with git pickaxe + grep, no secret value was recorded)
| Check | Result |
|---|---|
| Sensitive file names ever added (`.env*` except `.env.example`, `*.dump`, `*.pem`, `*.key`, `*.pfx`, `*.sqlite`, `*.bak`, archives) | none; only `.env.example` and `website/.env.example` (placeholders: `SET_LOCAL_PASSWORD`, empty/placeholder keys) |
| Private keys, GitHub/AWS/OpenAI/Slack/Google tokens, bearer tokens, 64-hex signing keys assigned to key variables | 0 matches |
| Database URLs with passwords in history | 2 commits (`95f7b29`, `12c0af0`): placeholders, test fixtures and **synthetic throw-away CI passwords** (`synthetic_ci_*`, in `.github/workflows/local-milestone.yml`, disposable service container). Low risk; recommended later: replace with generated/secret references (no history rewrite proposed) |
| Real personal data | none found: all e-mails are `example.test`; phone numbers and ids are repeated-digit or checksum-valid sample values used by tests; no card numbers; screenshots show synthetic data only |
| Large blobs (> 3 MB) | none; repository evidence ≈ 33 MB of PNG |
| Tracked now but sensitive-looking | `docs/evidence/m05/backup-restore.json` = counts and a dump checksum only; `scripts/backup.js` = code |
| Ignored (never tracked) | `.env*`, `.local/` (backups, logs, dumps), `acceptance/accounts.json`, `node_modules/` |
| Commit metadata | author identity `coldwindflow` and the Founder's e-mail appear in every commit (normal for a private repo; decide if a noreply address is preferred **before** the first push, because it cannot be changed afterwards without rewriting history) |
| CWF | no CWF repository content or CWF changes; only CWF-derived scheduling modules with provenance (`server/scheduling/cwf/`) and reuse notes — Founder to confirm that publishing them in the private repo is acceptable |
Nothing in history needs rewriting. No history was rewritten.

### Exact push scope (proposed; all refs are local today)
Branches: `hq/handoff`, `release/rc-001`, `feat/acceptance-001`, `feat/n0-core-001`, `feat/master-ui-transformation`, `milestone/01-local` … `milestone/07-release-hardening`, `fix/independent-review-remediation`, `feat/commercial-website`, `feat/master-ui-commercial`; tag `rc-001`. Not pushed: stashes (none), reflogs, worktree metadata, anything under `.local/`. No merges are performed; Core and website stay separate branches. Suggested default branch on GitHub: `hq/handoff`.
Commands to run **only after confirmation** (repository must already exist and be private):
```
git remote add origin https://github.com/coldwindflow/findfix.git
git push origin hq/handoff release/rc-001 feat/acceptance-001 feat/n0-core-001 feat/master-ui-transformation fix/independent-review-remediation milestone/01-local milestone/02-business-operations milestone/03-commercial-saas milestone/04-service-network milestone/05-product-completion milestone/06-network-acquisition milestone/07-release-hardening feat/commercial-website feat/master-ui-commercial
git push origin rc-001
```
After the push: verify visibility is Private (GitHub UI or API with auth), set the default branch, restrict collaborators to the Founder, and confirm the ChatGPT GitHub connector is granted this repository (the connector's repository selection is configured in GitHub → Settings → Applications, by the Founder).

## B. Secure staging (hostname `staging.findfix.net`)

### What exists
* `findfix.net` is on Cloudflare DNS and serves the informational website; `staging.findfix.net` has **no DNS record**.
* This computer has `cloudflared` installed with an **existing tunnel that belongs to the CWF system** (`bot.cwf-air.com` → local port 5678). It must not be reused or edited for FindFix.
* Local PostgreSQL listens only on 127.0.0.1:55432; previews on 127.0.0.1:3280, 3285, 3290 (loopback only). UAT stays available.

### Blocking code gap (not fixed here: it is a security-relevant change that needs approval)
The full application cannot run behind HTTPS today: `server/config.js` refuses everything except local development (loopback origin, `NODE_ENV` development/test), has no trusted-proxy setting and its session cookie has no `Secure` attribute (SEC-FINAL-001 P2-2). A staging mode (fail-closed like `server/n0-config.js`: https origin, explicit trusted proxy, Secure cookies, noindex headers, no sandbox OTP) must be implemented and independently reviewed before staging is exposed. Until then, Founder/HQ inspection uses the local UAT + the screenshot evidence.

### Access-control options (decision needed)
| Option | Access control | Cost | Exposure | Notes |
|---|---|---|---|---|
| A. New dedicated Cloudflare Tunnel + Cloudflare Access (Zero Trust) in the Founder's Cloudflare account | Access policy: only listed e-mail addresses (e-mail one-time PIN) | free tier (up to 50 users) | outbound-only; no inbound ports; HTTPS by Cloudflare | Needs the FindFix zone and a **new** tunnel (not the CWF one); available only while this computer is on. **Recommended for the first inspection** |
| B. Small VPS (≈ US$5–10/month) + Caddy (HTTPS) behind Cloudflare Access or IP allow-list | same as A, or mTLS/basic auth | recurring cost | public IP on the VPS, firewall to 80/443 | always on; needs purchase approval and a separate synthetic database on the VPS |
| C. Stay local (screen share / screenshots) | n/a | none | none | current state |

### Staging requirements checklist (apply to A or B)
Separate database `findfix_staging` (synthetic seed from `npm run uat:seed`) with its own roles and passwords · new `CONTEXT_SIGNING_KEY` and `TRACKING_LINK_KEY` (never the local ones) · no connection to any production database · no OTP provider (sandbox only; sandbox file is refused in production mode) and no notification gateway · no payment provider · `X-Robots-Tag: noindex, nofollow` and `robots.txt Disallow: /` at the proxy and in the app · Access policy limited to named e-mails (Founder, HQ) · PostgreSQL and dev ports never exposed · backups before any reset (`scripts/backup.js`) · access log retention stated · teardown plan (delete tunnel/DNS record and database).

### Needed from the Founder before staging DNS or any tunnel is activated
1. Choice of option A, B or C and, for B, the monthly budget. 2. Which e-mail addresses may pass Cloudflare Access. 3. Approval to create the DNS record `staging.findfix.net` and, for A, a **new** tunnel in the FindFix Cloudflare account (not the CWF tunnel). 4. Approval to implement and independently review the staging mode (code change).
