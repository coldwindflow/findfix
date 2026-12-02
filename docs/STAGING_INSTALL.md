# Private staging installation (RC-002): executable instructions

Written for: the Founder or an operator on this Windows computer. Synthetic data only. Nothing here is production.

**Topology:**
```
browser → Cloudflare Access (allowed e-mails only)
        → Cloudflare Tunnel `findfix-staging` (outbound only, no open ports)
        → http://127.0.0.1:3400 (FindFix, NODE_ENV=staging)
        → PostgreSQL 127.0.0.1:55435 (dedicated cluster, own roles)
```
The CWF tunnel and `%USERPROFILE%\.cloudflared` are never used. The staging tunnel runs from a token file with an explicit empty config.

**Requirements:**
- Node 22 at `C:\Projects\FindFix\.local\runtime\node_modules\node\bin\node.exe`. The commands below say `node`; use that binary.
- PostgreSQL 18 binaries in `C:\Program Files\PostgreSQL\18\bin` (override with `PG_BIN`).
- `cloudflared` (already installed).
- Working directory: `C:\Projects\FindFix-RC2`.

## A. Install (already done once on 2026-12-03; repeat only on a fresh machine)
```
node scripts/staging.js init --origin=https://staging.findfix.net
node --env-file=.env.staging scripts/staging.js migrate
node --env-file=.env.staging scripts/staging.js seed
```
- `init` creates the cluster `.local/staging/pg` (port 55435) and the database `findfix_staging`. It writes `.env.staging` with generated passwords and keys, owner-only, never printed. It refuses to overwrite an existing installation.
- `seed` loads the synthetic UAT data, then closes every gated switch. It refuses a non-empty database.

## B. Start (after every reboot)
```
npm run staging:pg-start
npm run staging:start              (keep this window open; the app and background worker)
npm run staging:status             (expects app_ready 200, migrations 57)
```

## C. Cloudflare (Founder, one time, free tier, about 10 minutes). Do the Access step BEFORE starting the tunnel.
1. Cloudflare dashboard → Zero Trust → Access → Applications → Add → Self-hosted.
   - Domain: `staging.findfix.net`.
   - Policy: Allow, Include → Emails → the Founder's and HQ's addresses.
   - Session duration: 24 h.
2. Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared.
   - Name it `findfix-staging`. This is a NEW tunnel, not the CWF one.
   - Copy the token shown in the install command.
   - Do not run the install command it shows: it would install a Windows service.
3. Save only the token string to `C:\Projects\FindFix-RC2\.local\staging\tunnel-token`.
4. In the tunnel → Public hostname → Add:
   - Subdomain `staging`, domain `findfix.net`.
   - Service `HTTP` → `127.0.0.1:3400`.
   - Leave "HTTP Host Header" empty: the app requires Host = `staging.findfix.net`.
5. Run `npm run staging:tunnel` and keep the window open.
6. Check from a private browser window:
   - `https://staging.findfix.net` asks for the Access e-mail code. After the code, the FindFix login appears.
   - `https://staging.findfix.net/api/metrics` returns 404.

## D. UAT accounts (synthetic; password `Synthetic-password-123`; business code `uat-p1`)
| Role | E-mail |
|---|---|
| Owner | `uat-p1@example.test` |
| Admin | `uat-admin-staff@example.test` |
| Dispatcher | `uat-dispatcher@example.test` |
| Accountant | `uat-accountant@example.test` |
| Technicians | `uat-p1-tech@example.test`, `uat-tech2@example.test`, `uat-tech3@example.test` |
| Customers | `uat-customer1@example.test`, `uat-customer2@example.test` |
| Corporate requester | `uat-rep-requester@example.test` |
| Corporate approver | `uat-rep-approver@example.test` |
| Platform admin (`/platform.html`) | `uat-platform-admin@example.test` |
| Moderator (`/platform.html`) | `uat-mod@example.test` |

The Marketplace consumers and providers (`uat-consumer-mp*`, `uat-p2`…`uat-p6`) also exist, but the Marketplace gates are closed in staging.

## E. Backup and restore
- `npm run staging:backup` writes a verified dump to `.local/staging/backups`. The dump is restored into a disposable database and compared table by table, and 14 dumps are kept. Add `-- --copy-to=<another disk>` for a second copy; a copy on the same disk is not off-host.
- Restore:
  1. `node --env-file=.env.staging scripts/staging.js restore --file=<dump> --activate` restores into a NEW database `findfix_staging_r<time>` and re-provisions the runtime grants and the signing key from the environment. `--activate` points `.env.staging` at the new database.
  2. Stop and start the app.
  3. Run `npm run staging:status`.

  The old database is kept until you drop it.

## F. Stop or tear down
- Stop: close the tunnel and app windows, then run `npm run staging:pg-stop`.
- Tear down: delete the tunnel, its public hostname and the Access application in Cloudflare. Then delete `.local/staging` and `.env.staging`.
