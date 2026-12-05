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
