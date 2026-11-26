# Release gates and acceptance
G0: owner confirms positioning, budget, target segment, price experiment, contracts and data responsibilities. G1: discovery with external shops, at least 3 paid OS trials without lead subsidy as proposed evidence threshold; owner approves limited build scope/budget; manual concierge trial permitted before software. G2: P0 tests and CWF UAT, backup restore, tenant isolation, migration dry run, incident/rollback runbook; limited external pilot only after approval. G3: at least 3 external paid renewals, positive measured contribution after support, retention and operational capacity reviewed; no automatic scale. Marketplace and PSP/escrow retain V2 separate gates. No production deployment authorized by this document.
| Test | Required result |
|---|---|
| T01 | Tenant A cannot list/read/write/export B data via API, files, reports, host, background jobs or cache |
| T02 | technician cannot access unassigned job or finance; role revocation effective |
| T03 | simultaneous own and marketplace bookings cannot reserve same resource |
| T04 | multi-asset job quote, change approval, deposit deduction and receipt reconcile |
| T05 | duplicate command/webhook does not duplicate charge, stock movement or expense |
| T06 | past_due restricts writes per policy but permits authorized export; renewal restores entitlement |
| T07 | customer portal token cannot access another customer; revoke and expire |
| T08 | referral exposes only consented fields; acceptance atomic; own job never charged marketplace fee |
| T09 | backup restore proves tenant isolation and totals; migration rollback rehearsed |
| T10 | consent withdrawal stops marketing; retention/export/deletion requests audited |
| T11 | tenant tax/receipt config correct; refund reversal preserves audit |
| T12 | CWF workflow end-to-end on mobile and desktop, including network retry |
All tests NOT RUN. Evidence: commit, environment, fixtures, actual results, reviewer, date. Preserve all applicable V2 P0 tests. No gate bypass.
