# Tasks
FINDFIX-AUDIT-001 / FF-001 | DONE 2026-11-26 | CWF reuse assessment, read-only. Evidence: docs/CWF_REUSE_ASSESSMENT.md (cwf-services-system main @ ab78cae).
FF-002 | DONE 2026-11-26 | CWF baseline verified on main @ ab78cae: full suite 1823/0/4 (+4 skip-gated PASS), booking/dispatch subset 652/0/0, E2E API 13/13. Browser E2E NOT RUN. Auth bypass CONFIRMED locally. Evidence: TEST_EVIDENCE.md, docs/CWF_REUSE_ASSESSMENT.md "FF-002 verified baseline".
FF-SEC-CWF | ESCALATE TO FOUNDER/CWF OWNER | Anonymous assign/status/dispatch_v2/admin-delete on CWF (local evidence). FindFix will not fix CWF; production not probed.
FF-003 | IMPLEMENTED / INDEPENDENT REVIEW PENDING | Tenant/session/membership/RBAC, signed transaction context, identity-table RLS, entitlements, audit/outbox, explicit migrations. Actual API/DB isolation and credential-misuse tests pass; see TEST_EVIDENCE.md. Not accepted as production-ready.
FF-004 | PARTIAL | Ported duration/interval/cap/ranking and relevant mutation/urgent race contracts; FindFix API/browser regression runs recorded. Recovered the 45-file manifest and mapped all 652 historical passes in docs/FF004_REGRESSION_MAP.md. Full behavioral equivalence remains open.
FF-005 | IMPLEMENTED CORE / PARITY AND REVIEW PENDING | Tenant-configurable duration, skills/capacity/hours, ranking, scoped locks, global shared-person exclusion and private busy-bit helper. OWN/MARKETPLACE/REFERRAL race tests pass. Full FF-004 dependency remains open.
FF-006 | IMPLEMENTED CORE / PARITY AND REVIEW PENDING | Atomic urgent offers/accept/cancel/expiry/fallback; assigned-tech acceptance/travel/customer arrival acknowledgment/checkin/evidence/completion; customer approval, change quotes and reschedule. Persisted group/zone/published-day rules, alternate-time proposal selection and customer confirmation tested. See the manifest for remaining differences.
Implementation: M01-LOCAL AUTHORIZED 2026-11-26; earlier G0/G1 local blocks above superseded for this milestone only. Business validation remains pending.

M01 / FF-003 | REVIEW PENDING | Objective/scope: secure Node 22/Express/PostgreSQL tenant foundation, migrations, onboarding/session/membership/RBAC, entitlement, audit and CI. Constraints: local synthetic data; no CWF/production changes. Acceptance: actual persistence and failure/security tests plus independent review. Evidence: TEST_EVIDENCE.md latest checkpoint.
M01 / FF-004–006 | IN PROGRESS | Objective/scope: verified CWF behavior through shared calendar, dispatch and field completion. Acceptance: behavioral/race tests, preserved applicable parity and independent review. Constraints: no invented parity or product-policy approvals. Evidence: tests and open reconciliation above.
M01 / FF-007 | IMPLEMENTED / REVIEW PENDING | Objective/scope: original logo, shared responsive components; settings/branches, CRM/sites/assets, configurable catalog/duration, technician onboarding/hours, customer booking/tracking, dispatcher and field UI. Acceptance: actual browser workflow, failure/reload recovery, desktop/mobile verification. Evidence: scripts/browser-test.js, docs/evidence/m01 and TEST_EVIDENCE.md.
M01 / FF-008 | IN PROGRESS | Objective/scope: unit/integration/security/concurrency/migration/restore/browser verification. Local executed checks recorded; remote CI NOT RUN. Independent security/tenant/calendar/migration review and full CWF parity reconciliation remain necessary before milestone completion.

M01-LOCAL | LOCAL IMPLEMENTATION AND VERIFICATION DELIVERED FOR REVIEW, 2026-11-27 | FF-003?008 evidence and exact CWF reference manifest are available. Founder assigned independent review to Claude Code for later. Current executable baseline is 5 unit tests, 22 integration tests including subtests, and both browser journeys. FF-004 full equivalence and final independent acceptance remain open.

M01-R1 / Phase A — Tenant-owned business hours & flexible scheduling | IMPLEMENTED BY CLAUDE CODE 2026-11-27 / INDEPENDENT REVIEW BY CODEX PENDING | Objective: fix the FF-REVIEW-001 P1-1 window-fit regression and implement tenant-configurable schedules per the Founder mandate. Commits 5dac0fb (Codex WIP preserved), e8647f3, e1d9401 and the docs checkpoint. Acceptance evidence: TEST_EVIDENCE.md "M01-R1 Phase A". Remaining M01-R1 phases (other FF-REVIEW-001 P2/P3 items) are out of this phase.

FINDFIX-DOC-002 | DONE 2026-11-27 (V3.4 reconciled directly; no intermediate V3.1–V3.3 passes) | Planning docs adopted from the V3.4 kit only where the repo file was unmodified since the initial commit:
- AGENTS.md, CLAUDE.md, PROJECT_INSTRUCTIONS.txt, docs/BLUEPRINT/README.md and V3_OVERLAY 01–05;
- the quality-review, release-gate and saas-build skills (`.claude/skills/`, tracked since the DOC-002 follow-up commit).

Every live V3.0 line was verified present in the V3.4 files, except the two intended amendments in overlay 01 (intake channels, ownership scope). README overlay hashes were verified. Live status files only received V3.4 deltas. BASELINE_V2 and TEST_EVIDENCE.md were unchanged. Overlay 04 now holds T01–T35; T13–T35 are NOT RUN. No application source or migration was changed by DOC-002.
FINDFIX-DOC-002-F1 | OPEN (needs Founder/CTO assignment) | Map implementation `jobs.source` (OWN/MARKETPLACE/REFERRAL) to the V3.4 canonical intake channels (OWN/MARKETPLACE/FINDFIX_MANAGED/JOB_EXCHANGE). It must preserve immutable original acquisition plus the transfer chain and must not change fees retroactively. Requires a source inspection and a migration review; not started.
V3.4 feature backlog (S02/S06/S10/S13/S01/S04/S05/S08/S15/S16 amendments in overlay 02) | NOT STARTED | Product direction approved; build scope, legal/PDPA, channels and sequencing need separate approval. Tenant transactional notifications and retention are core, but no task is authorized yet.

M01-R1 remediation phases | IMPLEMENTED BY CLAUDE CODE 2026-11-27 / INDEPENDENT REVIEW PENDING CODEX | Commits:
- d5f80f0: rate limits and compute gate (P2-1 rest).
- c834db5 + ea21c06: OT approval/team browser tests, technician-hours clarity, AFTER_HOURS recovery, no silent price increase.
- 0bd8cd7: responsive CRM tables (P2-2).
- ee0f438: key rotation and verified backups (P2-3).
- 280282a: deactivation protection (P2-4).
- fef5920: browser URL/port/evidence configurable (P2-6).
- DECISIONS.md: CWF parity decisions recorded as PENDING FOUNDER (P2-5).
- Local DB and app (phase 9): verified backup, migrations 017–019 and grants applied to findfix_local, app on 127.0.0.1:3210.
Evidence: TEST_EVIDENCE.md "M01-R1 remediation".
Independent Scheduling Review (Phase A e8647f3/e1d9401) | PENDING CODEX | Claude Code implemented it and does not certify it.
M01-R1 P3 dispositions | DONE (documented):
- Register 409 email enumeration is accepted for signup UX and throttled (30/15 min per IP); revisit with an external identity provider.
- POST 201 for commands is kept as the client/test contract.
- LIMIT 200 lists are kept at M01 scale; pagination comes with S02/S13 scale work.
- The tenant-wide calendar lock is kept for correctness (availability 49–88 ms measured); revisit at load testing.
- The accountant role sees its account page only until S07 finance exists.
- The date input follows the browser locale (native control).


FINDFIX-M02 | IMPLEMENTED LOCALLY BY CLAUDE CODE 2026-11-28 / INDEPENDENT REVIEW PENDING | Branch milestone/02-business-operations (worktree C:\Projects\FindFix-M02) from f9478f4; milestone/01-local untouched for REVIEW-002. Local synthetic data only. Commits:
- 1c81c27 DOC-002-F1 job-source integrity (migration 020) - DONE (supersedes the OPEN DOC-002-F1 entry above).
- 982dce6 shared notification infrastructure (021).
- b943ca9 public tracking links and map-link parsing (022).
- 6ce982e quotations, invoices, receipts, manual payments (023).
- 94c4eaf job costs, compensation records, profitability (024).
- 41e0dec warranty (025). a7593ff retention and repeat booking (026).
- 599787e finance/after-sales/retention UI and the M02 end-to-end journey.
Migrations 020-026 each have a rollback script in migrations/rollback/. Independent review REQUIRED for: 020, 021 (authenticated_tenant scope and RLS), 022 (tokens, definer function), 023/024 (financial integrity), 025/026 (RLS and guard flags).
Deferred by mandate (preserved in backlog): device GPS tracking, prepaid balances, package custody, cross-tenant workforce caps, cancellation fees, live marketplace, platform marketing campaigns, referral reward payouts, Supplier Network.
Not done / blockers: external notification adapters (EMAIL/SMS/LINE/PUSH) need provider contracts, credentials and PDPA review; tax-document compliance needs accounting/legal review; server-side PDF; logo upload; credit notes; remote CI; real-device mobile; REVIEW-002 findings, if any, must be incorporated.

FINDFIX-M03 | IMPLEMENTED LOCALLY BY CLAUDE CODE 2026-11-28 / INDEPENDENT REVIEW PENDING | Commercial SaaS & business management. Branch milestone/03-commercial-saas (worktree C:\Projects\FindFix-M03) from M02 078d34a; M01 f9478f4 and M02 078d34a untouched. Local synthetic data only; no push, merge, deploy, real message or real charge. Commits:
- 1201077 Phase A: server-side Thai PDF (pdfkit + Noto Sans Thai, multi-page, tenant logo), credit notes, VAT-exclusive quotations, tax-document approval gate, reminder consent/classification, notification provider boundary + synthetic contract tests (migration 027).
- 6fd6f16 Phases B+H: plans, entitlements, subscriptions, manual billing, platform console, support grants, platform audit (028).
- 7740f7b Phases C+D: tenant storefront, branding, validated asset store, custom-domain table (no DNS) (029).
- 509885c Phase E: branches, branch-scoped staff, leave, holidays, workforce availability (030).
- 82083a6 Phase F: inventory, purchasing, stock ledger, weighted-average valuation, job consumption (031).
- b31693c/34cad8c Phase G: analytics. e729626/025ab4b Phase I: browser journey, frontend syntax guard, defects found by it.
Migrations 027-031 each have a rollback script in migrations/rollback/ (tested: rollback 031-020 and re-apply).
Defects found during M03 integration and fixed: missing parenthesis in public/branches.js that broke the app shell (now guarded by test/frontend-syntax.test.js); register slug pattern invalid under Chrome v-flag; sidebar hid items below the fold; tenant export unreachable in BLOCKED mode (rule pointed at a non-existent path); analytics bar widths blocked by the CSP; test that assumed an empty global plan table; opposite-direction stock transfers could deadlock (per-item transfer lock added).
Independent review REQUIRED (highest risk first): 028 and platform context (cross-tenant definer functions, entitlement enforcement in the route wrapper, platform sessions); 031 (stock_apply, valuation rounding, job-cost posting definer, application-level flag app.stock_fn); 029 (public storefront projection, asset sniffing, CSP, signup scopes); 027/023 (credit notes, tax gate, PDF); 030 (branch scope, leave vs calendar lock); analytics scoping; migrations 027-031.
Backlog (not built, preserved): custom-domain activation and Host routing, anonymous storefront availability, storefront visit/funnel tracking, purchase price history and supplier terms, stock counts, serial/lot tracking, valuation methods other than weighted average, automatic subscription payment collection, tax-document e-Tax integration, external notification adapters, remote CI, real-device mobile, marketplace/FINDFIX_MANAGED/JOB_EXCHANGE activation, Supplier Network.

FINDFIX-M04 | IMPLEMENTED LOCALLY BY CLAUDE CODE 2026-11-29 / INDEPENDENT REVIEW PENDING | Advanced operations and service network. Branch milestone/04-service-network (worktree C:\Projects\FindFix-M04) from M03 94c1779; M01 f9478f4, M02 078d34a and M03 94c1779 untouched. Local synthetic data only; no push, merge, deploy, real message, real payment, real verification or real customer-data projection. Commits:
- 7ff6aac Phase A (032-034): signed context events replace the forgeable app.stock_fn / app.schedule_event flags; plan SELECTION separated from entitlement ACTIVATION (payment / approved trial / reasoned grant; owner UPDATE policy on subscriptions removed; DB state machine); anonymous storefront availability on the existing scheduling engine in a rolled-back guest context.
- f8a4984 Phase B (035): corporate customers, representatives, approved-template agreements with frozen terms, contract pricing through createBooking, recurring maintenance, SLA evidence and escalation, consolidated statements, contract profitability and corporate report.
- be6a5a8 Phase C (036): skills, service skill requirements enforced inside the scheduling engine (environment()/fits()), manually verified certifications with expiry, teams, workload, factual performance evidence, membership history.
- ef78b24 Phases D-G (037-040): provider network (BUSINESS owned by a tenant, INDEPENDENT owned by a user with no tenant), network and consumer sessions, verification gates, suspension and appeal, marketplace request/quotation/comparison/award, managed assignment/monitoring/replacement, gated job exchange with consent, hop limit and lineage, immutable engagement origin, append-only responsibility snapshots, shared person calendar (allocations and independent commitments exclude each other).
- e2f1e91 Phase H (041): one claims engine (complaint, warranty, damage) on tenant jobs and network engagements with evidence, responses, investigation, recorded resolution, appeal, review moderation and provider accountability.
- 66653d6 Phase I (042): platform profile with hashed identifiers, verified/reviewed linking, consent history, withdrawal, suppression, send-time eligibility, requests (export/deletion), CRM import without platform rights, attribution events, inactive projection.
- a75cc47 + 893e71d Phase J: UI (agreements, workforce, claims, provider network, consumer/independent portal, platform console tabs), browser journey, four-channel calendar test, fixes found by integration.
Migrations 032-042 each have a rollback script in migrations/rollback/ (tested with rollback.test.js: 042-020 and re-apply).
Gated and inactive by design: network_active, kyc_process_approved, synthetic_verification_allowed, max_transfer_hops and cdp_projection_active are owner-only platform settings (no API can change them). While network_active is false, no marketplace, managed or exchange transaction can start; provider onboarding can be prepared.
Independent review REQUIRED (highest risk first): 037/038/039/040 network RLS, helper functions and SECURITY DEFINER projections (net_providers, net_visible_engagements, network_* functions), signed-event writes, disclosure function; 032 context events and removal of the plain flags; 033 activation guard and the removal of the tenant UPDATE policy; 034/storefront anonymous availability (guest context, rate limits); 035 agreement freezing and createBooking refactor; 036 skill gating inside scheduling; 041 claims RLS and guards; 042 identity, consent and erasure logic; migrations 032-042.
Backlog (not built, preserved): representative portal login (representatives are records with authority limits today), automatic transfer/offer expiry worker (expiry is enforced on read and by explicit sweep), real identity verification (KYC), OTP delivery, external notification adapters, platform marketing campaigns and referral rewards, real projection of tenant data, payment/escrow/settlement of claim remedies, multi-hop transfers, geographic matching beyond region codes, review publication rules beyond moderation, remote CI, real-device mobile, load and penetration testing.
