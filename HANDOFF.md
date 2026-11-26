# Handoff
Current: FF-002 done. Baseline = CWF main @ ab78cae (booking/dispatch engine identical to production/home-server). Pending upstream delta: fix/customer-app-booking-completion @ 5bc96d9 (unmerged).
Reference clone C:\Projects\cwf-reference-readonly (read-only, push disabled). Run copy C:\Projects\cwf-baseline-run (node_modules installed; LF checkout; no remote). Throwaway PG cluster removed. To rerun: start a fresh cluster on 5433 and follow TEST_EVIDENCE.md.
Escalate: CWF anonymous job assign/status/dispatch/delete (CONFIRMED locally; see docs/CWF_REUSE_ASSESSMENT.md Risk 1).
2026-11-26: Founder authorized Local Milestone 01 phases A–G in the Codex conversation (DECISIONS.md M01-LOCAL). FF-001/FF-002 accepted in their recorded scope, no repeat audit. Local implementation now authorized; business validation remains pending; deployment remains prohibited.
Current implementation: FF-003 foundation in progress on milestone/01-local; initial evidence/authorization commit ffbdfd8. No pre-existing application or Git repository was present. Next: foundation tests, CWF scheduling port, business/booking/field interfaces, full local verification and independent review.
