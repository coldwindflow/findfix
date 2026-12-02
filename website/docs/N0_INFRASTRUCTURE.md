# N0 infrastructure and activation (FINDFIX-WEB-INFRA-001) — prepared 2026-12-02, base `4fdd3f4`

Production today: findfix.net = informational build `b1a5bda`, Worker `findfix-site` version `b1ddb173`; registration closed; the N0 proxy is off (verified with `node tests/ingress-verify.mjs https://findfix.net --expect closed`: 3/3 PASS). Nothing in this document has been deployed or activated. Secrets appear here only as names. Use the fingerprints printed by `scripts/n0-secrets.mjs` to compare them.
Related: `docs/N0_RUNBOOK.md` (topology, provisioning order), `docs/N0_FOUNDER_APPROVAL_PACKAGE.md` (decisions D1–D14), `docs/HQ_CORE_COORDINATION.md`.

## 1. Cloudflare access and free-tier resources
**The current Wrangler login (OAuth) can:** Workers scripts/routes/custom domains, Turnstile widgets (`challenge-widgets.write`), Tunnels (`connectivity admin`), Browser Run, Email Routing/Sending and Secrets Store. Zone access is read-only.
**It cannot:** edit DNS records or zone settings. It also has `billing (write)`, which is never used.

**Account inventory (read only):**
- Tunnels: `aeon-home`, `findfix-home`, `n8n-cwf`.
- Workers include CWF/AEON scripts.
- **None of these is touched or reused for N0.** N0 gets new, dedicated tunnels.
- The account's workers.dev subdomain identifies the owner, so staging uses `staging.findfix.net` and never workers.dev.

| Resource | Plan / limit | Cost | Used for |
|---|---|---|---|
| Workers + static assets + custom domains | Free: 100,000 requests/day | $0 | `findfix-site`, `findfix-www-redirect`, `findfix-site-staging`, `findfix-otp-gateway` |
| Turnstile | Free: up to 20 widgets, unlimited verifications | $0 | human check before OTP |
| Cloudflare Tunnel | Free | $0 | origin without an open port |
| Access (Zero Trust Free) | ≤ 50 users; service tokens | $0 | only the site Worker can reach the origin hostname |
| Email Routing | Free | $0 | contact@ / privacy@ forwarding (inbound only) |
| Browser Run | Free: 10 browser-minutes/day, 3 concurrent; hard cap | $0 | isolated Lighthouse runner (§7) |

## 2. Turnstile widget — Founder action (5 minutes, free)
Creating the widget through the API with the existing login was attempted. This session's permission policy blocked it, so it is a dashboard step:
1. https://dash.cloudflare.com → the account. Open **Turnstile** from the left sidebar, or type "Turnstile" in the dashboard search if the menu differs. Then **Add widget**.
2. **Widget name:** `FindFix N0 pre-registration`
3. **Hostname management → Add hostnames:** `findfix.net` (add `staging.findfix.net` only if staging should use the real widget instead of the test key)
4. **Widget mode:** `Managed` · **Pre-clearance:** `No` → **Create**
5. **Site Key** (public): give it to the website build as `PUBLIC_TURNSTILE_SITE_KEY`. It is not secret.
6. **Secret Key:** store it in the password manager only, then on the N0 origin host as `N0_TURNSTILE_SECRET`. Never put it in the repository, chat or e-mail.
7. **Origin settings (Core):**
   - `N0_TURNSTILE_HOSTNAME=findfix.net`
   - No `N0_TURNSTILE_VERIFY_URL` in production.
   - The action `waitlist_otp` is sent by the website and needs no dashboard setting.
8. **Before activation:** the privacy-notice clause on Turnstile (`docs/legal/N0_NOTICES_DRAFT.md`) must be approved (D13).

**Staging needs its own widget** (same steps): name `FindFix N0 staging`, hostname `staging.findfix.net` only, Managed. Cloudflare's test keys cannot be used: their siteverify answer reports hostname `example.com` with no action (checked 2026-12-02), and the origin requires an exact hostname + `waitlist_otp` match and accepts each token once (Core `server/turnstile.js`). Site key → `STAGING_TURNSTILE_SITE_KEY` for `node scripts/build-staging.mjs`; secret → staging origin `N0_TURNSTILE_SECRET`.

## 3. Secrets: who holds what
| Secret | Where it lives | Created by | Command |
|---|---|---|---|
| `N0_EDGE_KEY` (production) | Worker `findfix-site` and N0 origin, the **same value** | `node scripts/n0-secrets.mjs generate production` → `%USERPROFILE%\.findfix\n0-edge-key.production` | install: `node scripts/n0-secrets.mjs put production --confirm` (sent via stdin, never printed); hand the value to the origin operator through a password manager and compare `fingerprint production` on both sides |
| `N0_EDGE_KEY` (staging) | `findfix-site-staging` + staging origin; **must differ from production** | `generate staging` | `put staging --confirm` |
| `STAGING_BASIC_AUTH` | `findfix-site-staging` + testers' password manager | `generate staging` | `put staging --confirm` |
| `N0_TURNSTILE_SECRET` | N0 origin only | Founder (§2) | origin env |
| `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` | Worker `findfix-site` (and staging, with its own token) | Founder (§4) | `cd workers/site && npx wrangler@4 secret put ACCESS_CLIENT_ID` (paste; repeat for `ACCESS_CLIENT_SECRET`; add `-c wrangler.staging.toml` for staging) |
| `GATEWAY_KEY` / `PROVIDER_KEY` | `findfix-otp-gateway`; `GATEWAY_KEY` = origin `FINDFIX_OTP_EMAIL_API_KEY` | operator / Founder (§6) | `cd workers/otp-gateway && npx wrangler@4 secret put …` |
| `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY`, DB roles | N0 origin only | Core tooling (`n0:provision`) | Core runbook |
| `N0_LEDGER_SIGNING_KEYS` (Ed25519 private seed, `KID=<64 hex>`) | N0 service + ADMIN host only, never a VIEWER host (old + new only while rotating) | `node scripts/n0-provision.js ledger-keygen <KID> --out <owner-only file>` (Core `5d78f5f`; KID = a letter + 7 × A-Z0-9) | origin env |
| `N0_LEDGER_VERIFY_KEYS` (public keys, `KID=<64 hex>,…`, oldest first, last = active) | every host | printed by `ledger-keygen` | origin env |

`wrangler secret put` takes effect immediately as a new Worker version. It is an activation step and is never run during preparation.

## 4. Dedicated N0 origin, Tunnel and Access (with Core)
**Host:** decision D4 (recommended: a small VPS ≈ €5.5–6/month; the database on the same host, separate from everything else).

**Tunnel** (Founder, on the dashboard):
1. Zero Trust → **Networks → Tunnels** (some accounts show it as "Connectors") → **Create a tunnel** → **Cloudflared**.
2. **Name:** `findfix-n0`. It is new; do not use `findfix-home` or the CWF/AEON tunnels.
3. Run the install command shown, **on the N0 host only**. It contains the tunnel token.
4. **Public hostname:**
   - Subdomain `n0-origin`, domain `findfix.net`, path empty.
   - Service type `HTTP`, URL `127.0.0.1:<N0_LISTEN_PORT>`.
   - Additional application settings → HTTP Settings → **HTTP Host Header** `findfix.net`.
   - Save. Cloudflare creates the DNS record.

**Access** (only the site Worker may call the origin hostname):
1. Zero Trust → **Access → Service auth → Service Tokens → Create Service Token**.
   - Name `findfix-site-edge`, duration 1 year.
   - Copy the Client ID and Client Secret. They are shown once.
2. Zero Trust → **Access → Applications → Add an application → Self-hosted**.
   - Name `findfix-n0-origin`, domain `n0-origin.findfix.net`.
   - Policy `site-edge-only`: **Action `Service Auth`**, Include **Service Token = `findfix-site-edge`**. No other policy.
3. Zero Trust onboarding may ask for a plan or payment details. Choose **Free**. If no Free option without payment details appears, stop and decide; the signed edge key alone still blocks unsigned requests (Access is defence in depth).

**Origin environment (Core-owned, `NODE_ENV=production`):**
- `N0_PUBLIC_ORIGIN=https://findfix.net`
- `N0_LISTEN_HOST=127.0.0.1`, `N0_LISTEN_PORT=<port used by the tunnel>`
- `N0_TRUSTED_PROXIES=127.0.0.1` (cloudflared on the same host; `::1` if it connects over IPv6; never a wider range). Still required in production (Core `n0-config.js`); the rate-limit / Turnstile address is the signed `X-FindFix-Client-IP`
- `N0_LEDGER_DIR`, `N0_CHECKPOINT_DIR`, `N0_LEDGER_MIRROR_DIR` on independent storage; `N0_LEDGER_SIGNING_KEYS` / `N0_LEDGER_VERIFY_KEYS` (Ed25519; the old `N0_LEDGER_KEYS` / `N0_LEDGER_KEY` are refused since Core `5d78f5f`), `CONTEXT_SIGNING_KEY`, `TRACKING_LINK_KEY` — every secret distinct (the origin refuses duplicates)
- Mirror: a **second local volume** (Core recommendation). Create `erasures.ledger` with mode 0600 (directory 0700) **before** `chattr +a` on the file; chmod on an append-only file fails and would block start-up. Copy off-host to a Storage Box whose snapshots only the Founder controls (rsync/borg). A network mount as the mirror itself is not recommended: every erasure appends + fsyncs in the request. Test the POSIX behaviour once on the real host before go-live. In production `ledger-init` requires `N0_LEDGER_MIRROR_DIR`, and a process without the mirror is refused (`LEDGER_MIRROR_REQUIRED`)
- `N0_TRUSTED_PROXIES` entries: at most /24 (IPv4) or /64 (IPv6). `NODE_ENV=development|test` is refused for any origin other than `http://127.0.0.1`
- `N0_EDGE_KEY` (§3), `N0_TURNSTILE_SECRET`, `N0_TURNSTILE_HOSTNAME=findfix.net`
- `FINDFIX_OTP_EMAIL_GATEWAY_URL=https://otp.findfix.net/send`, `FINDFIX_OTP_EMAIL_API_KEY`
- `FINDFIX_OTP_PROVIDER_CONFIRMED=true` (only after D3)
- The database, ledger and identity variables come from Core `n0:provision` and `ledger-init`.

**Staging origin:** a separate tunnel `findfix-n0-staging` → `n0-staging-origin.findfix.net`, its own service token, database and keys, synthetic data only. Core has no staging mode: run it with `NODE_ENV=production`, `N0_PUBLIC_ORIGIN=https://staging.findfix.net`, `N0_TURNSTILE_HOSTNAME=staging.findfix.net` and the staging widget secret. No OTP provider is configured and production mode refuses the OTP stub, so staging proves everything up to OTP delivery, which fails closed. An end-to-end staging OTP would need a new Core staging profile (Founder-approved Core task; Core is frozen during its independent review).

**Tunnel `findfix-home`:** read-only investigation 2026-12-02 (`docs/FOUNDER_SETUP_CHECKLIST.md` §K): its ingress routes only `server.cwf-air.com`, `app.cwf-air.com` and `test-app.cwf-air.com`. It is **CWF production infrastructure** despite the name, and its connector runs on another machine (the same one as `aeon-home`). Never touched or reused.

## 5. Isolated staging and real Cloudflare ingress verification
Prepared, not deployed. Deploying needs Founder authorization; it creates the `staging.findfix.net` DNS record and certificate, free.
- **Configuration:** `workers/site/wrangler.staging.toml`. It is a separate Worker, `findfix-site-staging`, and the production Worker is untouched.
- **Code:** `workers/site/staging.js` gates the whole host behind Basic authentication (fails closed without the secret), redirects http → https before asking for credentials, and marks everything noindex and no-store. The credentials are never forwarded to the origin (unit-tested).
- **Build:** `STAGING_TURNSTILE_SITE_KEY=<staging site key> node scripts/build-staging.mjs` → `dist-staging`. It is a preview build with robots `Disallow: /` and the `X-Robots-Tag` header, and it refuses without the staging widget key. Draft legal pages are visible, which is why the host is behind authentication.
- **Verification:** `tests/ingress-verify.mjs` runs over the public Internet with no personal data; the only POSTs are rejected before storage. It checks:
  - http → https;
  - staging without credentials → 401;
  - config through the signed edge → 200, with `x-request-id`, no-store and no cookies;
  - forged `X-FindFix-*` / `X-Forwarded-For` replaced by the edge;
  - non-allowlisted paths → 404/405;
  - non-JSON POST → 415;
  - POST without a Turnstile token → 403 `HUMAN_CHECK_REQUIRED`, which proves that the signed path reaches the origin and Turnstile is enforced;
  - origin hostname called directly → not served.

```powershell
cd website
node scripts/n0-secrets.mjs generate staging
$env:STAGING_TURNSTILE_SITE_KEY="<staging site key>"; node scripts/build-staging.mjs
cd workers/site
npx wrangler@4 deploy -c wrangler.staging.toml                      # proxy OFF; host answers 503 until the gate secret exists
cd ../..; node scripts/n0-secrets.mjs put staging --confirm         # STAGING_BASIC_AUTH + staging N0_EDGE_KEY
cd workers/site
npx wrangler@4 secret put ACCESS_CLIENT_ID -c wrangler.staging.toml   # staging service token
npx wrangler@4 secret put ACCESS_CLIENT_SECRET -c wrangler.staging.toml
npx wrangler@4 deploy -c wrangler.staging.toml --var N0_ENABLED:true --var N0_UPSTREAM:https://n0-staging-origin.findfix.net
cd ../..; node tests/ingress-verify.mjs https://staging.findfix.net --expect open --origin https://n0-staging-origin.findfix.net
# the full browser suite with OTP stays local (tests/register.mjs against the unmodified origin); staging stops at OTP fail-closed
cd workers/site; npx wrangler@4 delete --name findfix-site-staging   # teardown (removes the custom domain)
```

## 6. E-mail: OTP sending and contact addresses
| Option | Recurring cost | Limit | DNS records (values come from the provider's dashboard) |
|---|---|---|---|
| **Brevo Free** (recommended, D3) | $0 | 300 e-mails/day | Brevo verification TXT, two DKIM records (`brevo1._domainkey`, `brevo2._domainkey`), DMARC |
| Resend Free | $0 | 100/day (3,000/month per third-party sources); Pro $20/month | `resend._domainkey` TXT, `send.` subdomain MX + SPF TXT, DMARC |
| Cloudflare Email Service (beta) | Workers Paid ≈ $5/month (3,000 included per a third-party source; confirm on the pricing page) | — | added by Cloudflare. No adapter in the gateway yet. |

- **Sender:** `no-reply@mail.findfix.net` (a subdomain keeps the apex SPF used by Email Routing clean).
- **DMARC:**
  - Start with `_dmarc.mail.findfix.net TXT "v=DMARC1; p=none; rua=mailto:privacy@findfix.net"`.
  - After two clean weeks, change to `p=quarantine`.
- **Brevo path (Founder):**
  1. Brevo → **Settings → Senders, Domains & Dedicated IPs → Domains → Add a domain** → `mail.findfix.net`.
  2. Add the records it shows in Cloudflare **DNS → Records**. Brevo can also add them automatically with Cloudflare sign-in.
  3. Verify the domain.
  4. **Settings → SMTP & API → API keys → Generate** → name `findfix-otp-gateway` → store in the password manager. It becomes `PROVIDER_KEY`.
- **Contact addresses (D1):**
  1. Cloudflare → findfix.net → **Email → Email Routing → Get started**. Add the records Cloudflare proposes: MX `route1/2/3.mx.cloudflare.net` and SPF `include:_spf.mx.cloudflare.net`.
  2. **Destination addresses:** the Founder's mailbox. Confirm the verification e-mail.
  3. **Routing rules:** `contact@findfix.net` → that mailbox; `privacy@findfix.net` → that mailbox.
- **Optional, to delegate the DNS work:** My Profile → **API Tokens → Create Token → Custom token**.
  - Permissions: **Zone / DNS / Edit**. Zone resources: **Include / Specific zone / findfix.net**. TTL 7 days.
  - Save the token to `%USERPROFILE%\.findfix\cf-dns-token`. The website agent can then add exactly the records above and nothing else.

## 7. Mobile performance — resolved on an isolated runner
`node tests/perf-browser-run.mjs https://findfix.net 3` (`npm run perf:browser-run`). It runs Lighthouse 13.6 with its default configuration: mobile emulation at 412 px, simulated throttling (4× CPU, 150 ms RTT), unchanged. Each run uses a **fresh remote Chromium on Cloudflare Browser Run**, not the development machine. Results, 2026-12-02, live build `b1a5bda`:

| Run | Performance | TBT | LCP | CLS |
|---|---|---|---|---|
| 1 | 98 | 0 ms | 1,903 ms | 0 |
| 2 | 100 | 13 ms | 1,483 ms | 0.003 |
| 3 | 100 | 20 ms | 1,454 ms | 0.003 |
| **Median** | **100** | **13 ms** | **1,483 ms** | **0.003** |

The gate (≥ 90, TBT ≤ 200 ms, LCP ≤ 2.5 s, CLS ≤ 0.1, median of 3) is **met**. The evidence is in `docs/perf-evidence.json` and the raw reports are `docs/perf-isolated-run{1,2,3}.json`. The informational "DEFERRED / UNVERIFIED" record is superseded: `performanceStatus` now reports `PASSED (isolated runner)`. The N0 build only adds Turnstile on `/register`, after the backend reports "open". The measured homepage is unaffected; re-run the same command on the N0 build after activation.

## 8. Recurring cost estimate (monthly)
| Item | Minimum (recommended) | If volume exceeds free tiers |
|---|---|---|
| Cloudflare (Workers, Turnstile, Tunnel, Access, Email Routing, Browser Run) | $0 | Workers Paid $5 (only above 100,000 requests/day or for Cloudflare Email Service) |
| OTP e-mail | $0 (Brevo Free, 300/day) | Brevo paid from ≈ $9 or Resend Pro $20 |
| N0 host (VPS + database on the same host) | ≈ €5.5–6 | larger VPS ≈ €10–15 |
| Domain findfix.net | already owned (annual renewal unchanged) | — |
| **Total** | **≈ €6/month (≈ 230 THB)** | ≈ €20–45/month |

One-off costs that are not recurring: the independent security review (D8) and legal review (D7). Quotes are needed for both. Prices were checked 2026-12-02 from public pages; confirm on each provider's page before purchase.

## 9. Activation, verification, rollback and emergency shutdown
**Activation**, in order. Each step needs every earlier one.
1. Founder decisions D1–D8, D13 (widget plus notice wording) and D14. The cut-off date for real data is D10.
2. Staging run (§5) passes against the dedicated staging origin.
3. The origin goes live per `N0_RUNBOOK.md` §3 / Core runbook with collection **closed**, and `npm run n0:readiness` PASSES (Core). Create the ADMIN operator token now, so that emergency step 1 is available from the first minute.
4. Record the rollback target: `cd website/workers/site && npx wrangler@4 deployments list`. Note the current informational version id (today `b1ddb173-bf16-4cc1-8edc-93565413a070`).
5. Secrets:
   - `node scripts/n0-secrets.mjs generate production`, then hand over the key and match fingerprints with the origin.
   - `node scripts/n0-secrets.mjs put production --confirm`.
   - `npx wrangler@4 secret put ACCESS_CLIENT_ID` and `ACCESS_CLIENT_SECRET`.
6. Website configuration commit: the `prelaunch` approvals that the Founder granted, `registrationAuthorized` last. Then build:
   `SITE_URL=https://findfix.net FINDFIX_PROFILE=n0 PUBLIC_TURNSTILE_SITE_KEY=<site key> npm run build:production`. The build refuses while any N0 gate is open.
7. `npm run deploy:site -- --n0 --upstream https://n0-origin.findfix.net`. It refuses without an n0 build, the production upstream and the `N0_EDGE_KEY` secret, and runs the public-access check afterwards.
8. Verify:
   - `node tests/ingress-verify.mjs https://findfix.net --expect open --origin https://n0-origin.findfix.net`;
   - `npm run smoke:public`;
   - `npm run perf:browser-run -- https://findfix.net`;
   - the Founder's own mailbox runs the full path: code → confirm → export → delete;
   - Core opens collection with its admin CLI only after these pass.

**Rollback (website):** `cd website/workers/site && npx wrangler@4 rollback <informational-version-id> -m "N0 rollback" -y`. This returns to the static-closed register page with no proxy in seconds. To roll forward again, deploy the n0 build.

**Emergency shutdown**, fastest first. Each step alone stops new data.
1. **Core:** on the N0 host, `N0_ADMIN_TOKEN=<ADMIN operator token> node --env-file=.env.n0 scripts/n0-admin.js collection off`. It takes effect on the next request, with no restart, and is audited. It needs an ADMIN operator token created beforehand with `node --env-file=.env.n0 scripts/n0-provision.js operator <name> ADMIN`, plus `N0_ADMIN_DATABASE_URL`, `N0_DATABASE_NAME` and `N0_IDENTITY_ID` in `.env.n0`. Re-open with `collection on --confirm-founder-approval <decision reference>`. The admin role has no direct UPDATE on settings, so there is no SQL shortcut for it. Only if the CLI is unusable: the database **owner** credential, as owner SQL, which bypasses the operator audit. Steps 2–4 below stop collection without the database. The site then shows "closed" with no deploy.
2. **Edge:** the rollback command above. Alternatively `npm run deploy:site` with an informational build: no N0 vars → proxy off.
3. **Origin:** on the N0 host, `sudo systemctl stop cloudflared`. Or in the dashboard: Zero Trust → Networks → Tunnels → `findfix-n0` → delete the public hostname.
4. **OTP:** Brevo → SMTP & API → API keys → delete `findfix-otp-gateway`. Core then answers `OTP_DELIVERY_FAILED` and nothing is saved.
5. Afterwards: `node tests/ingress-verify.mjs https://findfix.net --expect closed`.
