# FindFix security incidents

## INC-2026-12-06-01 — Synthetic beta test passwords exposed in an agent session

- **When:** 2026-12-06, during the SYS-02 R1 deployment preparation (before the deployment).
- **What:** while checking the layout of the root-only file `/etc/findfix-core-uat/beta-credentials.txt`, the agent ran a command meant to
  hide passwords; its pattern did not match the file format and the first 20 lines (16 synthetic `@example.test` accounts: 2 platform
  accounts, 11 business accounts across trial-shop-a, trial-shop-b, beta-mod and beta-p1, 3 network accounts) were printed into the agent
  session (local transcript). Nothing was sent to GitHub, reports, logs or any external service. No real person or real data is involved.
- **Impact:** a person with access to that transcript could sign in to those synthetic Public Beta accounts. No evidence of use.
- **Remediation (HQ-approved, Founder instruction):**
  - New random passwords (18 random bytes, base64url) for exactly those 16 accounts; no other account changed.
  - All their sessions revoked (tenant, platform and network sessions); the verification sign-ins were revoked as well: 0 sessions left.
  - `beta-credentials.txt` rewritten atomically, still root-owned mode 600; the other lines untouched; a dated note appended (no secret).
  - Verified: database check 16/16 (old password rejected, new password from the file accepted); sign-in API 14/14 (old -> 401, new ->
    signed in; the 2 platform-only accounts sign in only through Cloudflare Access and are covered by the database check).
  - Preserved: users 22, businesses 8, memberships 16 (roles identical), platform admins 3. Health ready 200, app/tunnel active, 0 restarts,
    sign-up still closed. CWF and AEON WATCH identical before and after. No application redeploy (no source change).
- **Prevention:** secrets are never displayed for inspection, even "masked": file structure is checked by counting fields only
  (e.g. `awk -F'|' '{print NF}'`) or by a script that prints no field values.
