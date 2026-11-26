# Tasks
FINDFIX-AUDIT-001 / FF-001 | DONE 2026-11-26 | CWF reuse assessment, read-only. Evidence: docs/CWF_REUSE_ASSESSMENT.md (cwf-services-system main @ ab78cae).
FF-002 | DONE 2026-11-26 | CWF baseline verified on main @ ab78cae: full suite 1823/0/4 (+4 skip-gated PASS), booking/dispatch subset 652/0/0, E2E API 13/13. Browser E2E NOT RUN. Auth bypass CONFIRMED locally. Evidence: TEST_EVIDENCE.md, docs/CWF_REUSE_ASSESSMENT.md "FF-002 verified baseline".
FF-SEC-CWF | ESCALATE TO FOUNDER/CWF OWNER | Anonymous assign/status/dispatch_v2/admin-delete on CWF (local evidence). FindFix will not fix CWF; production not probed.
FF-003 | BLOCKED (G0/G1) | S01 tenant/membership/RBAC: server-side authorization on every command, no client-supplied roles; tenant-isolation tests.
FF-004 | BLOCKED (G0/G1) | Port the CWF parity suite (the 45 files + E2E API1–6 listed in the assessment) as FindFix characterization tests against tenant-scoped fixtures.
FF-005 | BLOCKED (G0/G1) | S04 scheduling core extraction: jobTiming, collision helpers (index.js), availabilityEngine, technicianCalendar caps, ranking, reservation lock keyed by tenant; per-tenant duration config seeded with CWF values. Must pass FF-004.
FF-006 | BLOCKED (G0/G1) | Urgent dispatch/offers + technician field flow (S05), then customer booking/tracking UI refactor (S06/S11) per the UI reuse table.
Implementation: BLOCKED pending applicable G0/G1 approvals.
