# SYS-02 R1 — Deployment and recovery runbook (migrations 063/064)

Audience: Engineering HQ and the operator deploying FindFix Core on the Founder's server (Public Beta, database `findfix_staging_beta`).
Scope: the FindFix units only (`findfix-core-uat*`, cluster `findfix_core` port 5440). CWF and AEON WATCH are never stopped or changed.

## 1. Principles

- **Recovery = restore the pre-deployment backup.** The rollback file `migrations/rollback/064_business_settings.down.sql` deletes
  SYS-02 data (district-based service areas, location districts, structured business addresses). It is for test databases only and
  **refuses to run** while such data exists (`ROLLBACK_WOULD_DELETE_DATA`) unless an operator sets
  `findfix.rollback_confirm_data_loss='yes'` in the same session. It is never part of the recovery steps below.
- **No writes between the backup and the end of the smoke test.** External traffic is closed (FindFix tunnel stopped) and the
  application is stopped while the backup and the migrations run; the smoke test runs locally before the tunnel is started again.
- **Every backup is verified on a separate database.** `scripts/backup.js` (used by `findfix-core-uat-backup.service`) dumps the
  database, refuses if the content changed during the dump (`SOURCE_CHANGED_DURING_BACKUP`), restores the dump into a disposable
  `findfix_test_*` database, re-applies runtime grants and compares a per-table row/content fingerprint. The manifest
  (`*.dump.json`) records the SHA-256 and the fingerprint.

## 2. Deployment with a write freeze

| Step | Action | Pass condition |
|---|---|---|
| 0 | Snapshot CWF/AEON and host state (existing `snapshot.sh`). Close test sign-up: `signup.sh close`. | Snapshot saved; sign-up closed. |
| 1 | `systemctl stop findfix-core-uat-tunnel` | `https://app.findfix.net` no longer reaches the app (no external writes). |
| 2 | `systemctl stop findfix-core-uat` | No application writer. |
| 3 | `systemctl start findfix-core-uat-backup` (pre-deployment backup) | Log line `backup <TS> complete`; manifest `verification.ok=true`; record dump file name and SHA-256. |
| 4 | **Restore rehearsal on a separate database** (section 4) using the dump from step 3. | Fingerprint equals the manifest. |
| 5 | Stage release `117f924…` (or the accepted SHA) by exact SHA; verify the tree is clean. | `release tree clean`. |
| 6 | Point `current` to the new release; run `scripts/migrate.js` then `scripts/grant-app.js` with the owner credentials (root-only files), target verified as `findfix_staging_beta`. | `Applied 063_geo_areas.sql`, `Applied 064_business_settings.sql`; no error. |
| 7 | `systemctl start findfix-core-uat` (tunnel still stopped). Local smoke on `127.0.0.1:3400` with `Host: app.findfix.net`. | `/api/ready` 200; `/api/health` ok; `/`, `/geo/th-areas.json`, `/geo/provinces.js` 200; `/api/business-profile` and `/api/service-areas` answer 401 (route present, auth required); `geo_areas` = 77/928/7436; row counts of `users`, `tenants`, `sites`, `service_regions`, `finance_settings`, `tenant_branding`, `jobs` equal step 3; `pg_policies` on `service_regions`, `sites`, `finance_settings`, `tenant_branding` identical to before. |
| 8 | `systemctl start findfix-core-uat-tunnel`; external smoke (same checks over HTTPS). Snapshot CWF/AEON again and compare. | All pass; CWF/AEON unchanged. |
| 9 | Re-open test sign-up only if HQ asks (`signup.sh open N`). | — |

## 3. Recovery

**A. A step fails before step 8 (tunnel still stopped: no new data).**
1. `systemctl stop findfix-core-uat`.
2. Create `findfix_staging_beta_restore_<TS>` and `pg_restore --exit-on-error` the step-3 dump into it; compare the fingerprint
   with the manifest (`scripts/backup.js` `fingerprint()`); stop if different.
3. Rename databases: `findfix_staging_beta` → `findfix_staging_beta_failed_<TS>` (kept for analysis), the restored copy →
   `findfix_staging_beta`; run `scripts/grant-app.js`.
4. Point `current` back to `72da3aa164a1253357833f1149626f36a00878a8`; start the app; local smoke; start the tunnel; external smoke.

**B. A problem appears after step 8 (users may have written new data).**
1. Stop the tunnel (freeze writes) and take an incident backup (`findfix-core-uat-backup`).
2. Report to HQ with the incident backup name. Default: forward fix on top of the new release.
3. A restore of the pre-deployment backup (procedure A) loses every write made after step 3; it is done only with explicit HQ/Founder
   approval, after listing what would be lost from the incident backup. The down migration is not used.

## 4. Restore rehearsal on a separate database (before the real cutover)

Run with the owner credentials (root-only), on the FindFix cluster only:

```
createdb findfix_restore_check_<TS>
pg_restore --exit-on-error -d findfix_restore_check_<TS> <step-3 dump>
# compare per-table fingerprint with the manifest "tables" (scripts/backup.js fingerprint())
dropdb findfix_restore_check_<TS>
```

Pass: identical fingerprint, no SYS-02 schema (`geo_areas` absent, no `063`/`064` in `schema_migrations`).

Local evidence of the same procedure: `test/integration/sys02-recovery.test.js` (production backup code, migration, new data,
refused rollback, restore into a separate database equal to the pre-deployment fingerprint) and
`test/integration/sys02-migration.test.js` (existing data, RLS policies and zone resolution unchanged by 063/064).

## 5. Migration 065 (document identity, signatory, signature/seal versions) — FINDFIX-SYS02-FOUNDER-PX-V2

Application candidate: `24ae5947814ecfa55ef8e2fbbca4c399262b4ccb`. Migration 065 conditionally approved by HQ with SHA-256
`fec64f295c665fff9664175f5d35b8567d5fcadb06637639a4e402e0e2b6eaec`. Production deployment needs the Founder's separate
authorization. Same write freeze, backup, rehearsal and procedure A/B as sections 2–4, with the additions below.

### 5.1 Production preflight (read-only, before step 3; stop on any failure)

Run with the owner credentials on the FindFix cluster only, in a read-only session
(`psql "$OWNER_URL" -v ON_ERROR_STOP=1 -c "SET default_transaction_read_only=on" -c "<query>"`). Nothing is written.

| # | Check | Pass condition |
|---|---|---|
| P1 | `SELECT current_database()` | `findfix_staging_beta` |
| P2 | `SELECT count(*), max(name) FROM schema_migrations` | `64`, `064_business_settings.sql` |
| P3 | `SELECT name, checksum FROM schema_migrations WHERE name LIKE '065%'` | **No row.** A row (any checksum) means an unapproved 065 was applied: stop and report to HQ. |
| P4 | `SELECT name, checksum FROM schema_migrations ORDER BY name` compared with `sha256(file)` of `migrations/001…064` in release `24ae594` | Every row equal (the same check `scripts/migrate.js` makes; the candidate does not change 001–064). |
| P5 | `sha256sum migrations/065_document_identity.sql` in the staged release tree | `fec64f295c665fff9664175f5d35b8567d5fcadb06637639a4e402e0e2b6eaec` |
| P6 | `git -C <release> rev-parse HEAD`; `git -C <release> status --porcelain` | `24ae5947814ecfa55ef8e2fbbca4c399262b4ccb`; empty |
| P7 | `curl -s https://app.findfix.net/api/public/release` | `build_sha` = `1c62b23b23410231bd77696678d058fd3e9885ad` (the release being replaced) |
| P8 | Row counts of `documents`, `document_events`, `tenant_assets`, `finance_settings`, `tenant_branding` | Recorded; compared again at step 7. |

### 5.2 Deployment additions

| Step | Addition | Pass condition |
|---|---|---|
| 6 | `scripts/migrate.js`, `scripts/grant-app.js` | Exactly `Applied 065_document_identity.sql`; `SELECT checksum FROM schema_migrations WHERE name='065_document_identity.sql'` = the approved SHA-256. |
| 7 | Extra smoke | `/api/business-profile/signatory`, `/api/document-preview`, `/api/documents/<any>/pdf?view=print` answer 401 unauthenticated; function `public.asset_on_issued_document(uuid,uuid)` exists (owner `findfix_authz`); `pg_policies` on `tenant_assets` contain `private_kinds_read/insert/update` and `issued_assets_kept`; row counts from P8 unchanged; every `finance_settings.sign_documents` is false. |

### 5.3 Recovery

**A. Before external traffic is reopened (step 8) and before any document is issued under 065:** procedure A (restore the
step-3 dump, point `current` back to `1c62b23b23410231bd77696678d058fd3e9885ad`). Allowed only because no transaction exists after
the backup; confirm `SELECT count(*) FROM documents WHERE seller ? 'logo_asset_id' OR seller ? 'signature_asset_id'` = 0 first.

**B. After external traffic is reopened, or once any document was issued under 065: forward fix is the primary recovery.**
- **Never restore a backup that would lose transactions made after the deployment** (documents, payments, jobs, bookings,
  customers, settings). Section 3B's "restore with approval" does not apply to 065 once any such transaction exists.
- `migrations/rollback/065_document_identity.down.sql` refuses with `ROLLBACK_BLOCKED_ISSUED_DOCUMENTS` and has no override.
- Freeze writes first (stop the tunnel), take the incident backup, report to HQ, fix forward on top of `24ae594`.

**C. Application rollback to 1c62b23 (exception, only if a forward fix cannot be made in time and HQ approves).**
- **Known limitation:** 1c62b23 does not know the 065 signatory snapshot. A PDF of a document issued under 065 with a signature
  (or seal) renders **without the signature/seal image and without the signatory box** (verified locally: images in the PDF of a
  signed document 2 → 1). The stored snapshot is not changed; returning to the candidate renders it again. 1c62b23 otherwise
  reads and writes the 065 schema (verified: business profile, finance settings, customers, quotations incl. revisions, document
  list and detail, logo replacement without deleting a version printed on a 065 document).
- Because issued documents would be shown incompletely, **document issuing and downloading must be suspended before the rollback.**
  1c62b23 has no switch that suspends only document issue/download (none exists in that release), so the whole service enters
  maintenance: stop `findfix-core-uat-tunnel` (section 2 step 1) — no external user can open, print or issue documents — and keep
  it stopped while 1c62b23 runs. Reopen external traffic only after the candidate (or a forward fix) is back and the extra smoke of
  5.2 step 7 passes.
- No migration is changed or rolled back; returning to the candidate needs no migration.

**D. Development databases only:** a database that ran an earlier text of 065 (only the local `findfix_deploy`; never production,
staging or CI, whose databases are disposable) is corrected by re-creating `public.asset_on_issued_document`, the
`issued_assets_kept` policy and `public.finance_settings_signatory_owner()` from the approved file and updating the checksum
row — never by the rollback.

Local evidence: `scripts/migration-065-upgrade-test.js` (deployed 1c62b23 code and migrations create data at 064; the candidate
applies only 065; documents, events, issuer, logo and branding unchanged; legacy PDFs render; 1c62b23 code runs on the 065 schema;
rollback refused after a 065 document; verified backup and restore), also run by CI (run 48045872391).
