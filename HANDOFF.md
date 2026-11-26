# Handoff
Current: FF-002 done. Baseline = CWF main @ ab78cae (booking/dispatch engine identical to production/home-server). Pending upstream delta: fix/customer-app-booking-completion @ 5bc96d9 (unmerged).
Reference clone C:\Projects\cwf-reference-readonly (read-only, push disabled). Run copy C:\Projects\cwf-baseline-run (node_modules installed; LF checkout; no remote). Throwaway PG cluster removed. To rerun: start a fresh cluster on 5433 and follow TEST_EVIDENCE.md.
Escalate: CWF anonymous job assign/status/dispatch/delete (CONFIRMED locally; see docs/CWF_REUSE_ASSESSMENT.md Risk 1).
Next after G0/G1: FF-003 → FF-004 → FF-005 → FF-006. No implementation or deployment authorized.
