# Release gates
See docs/BLUEPRINT/V3_OVERLAY/04_RELEASE_SECURITY_AND_GATES.md and applicable V2 legal/security gates. All unverified. No production authorization.

M01-LOCAL | AUTHORIZED 2026-11-26 by Founder in current conversation | Local Milestone 01 phases A–G, synthetic data, local tests and checkpoint commits; see DECISIONS.md. Per-task approval not required. This replaces the local implementation block only. G0/G1 business validation remains UNVERIFIED; G2/G3, external pilots, production, real data, billing/PSP/custody remain NOT AUTHORIZED. Security, tenant isolation, calendar concurrency and migration changes require independent review before acceptance.

M01-VERIFY | LOCAL EVIDENCE RECORDED, ACCEPTANCE PENDING | Unit, real PostgreSQL/API, credential-misuse/isolation/concurrency, migration/restore and browser workflows executed; see TEST_EVIDENCE.md. Independent reviewer signoff NOT RUN. Full CWF parity reconciliation incomplete. Remote CI NOT RUN. These local results do not satisfy or waive G0/G1 business, legal, identity, PSP, external-pilot or production gates.

M01-VERIFY update 2026-11-26 | Local unit 5/5, PostgreSQL/API 20/20, migration/restore and both browser workflows PASS. Independent review pending. Historical CWF coverage and remaining differences are mapped in docs/FF004_REGRESSION_MAP.md. Production and business gates unchanged.

M01-LOCAL delivery 2026-11-27 | Local verification PASS. Founder designated Claude Code for later independent review. Final acceptance PENDING. G0/G1 business validation UNVERIFIED and production remains unauthorized.


DOC-002 V3.4 (2026-11-27): overlay 04 now carries T13–T35. T13–T35 are NOT RUN; documentation acceptance is not feature acceptance. Tenant transactional/retention gates and platform campaign/CDP activation gates are separate. Real customer data, projection, messaging channels and campaigns need privacy/legal/channel approval and actual delivery evidence. Existing T01–T12 wording is unchanged, and the V2 security/legal/PSP gates and M01 local authorization stay as recorded above.


M02 (2026-11-28): local build and synthetic verification only. Gates still closed: independent review of migrations 020-026; legal/PDPA review (consent, retention, messaging basis); accounting/legal review of tax documents; provider contracts and credentials for any external channel; PSP/custody (not started); production deployment; real customer data. NOT RUN: remote CI, T13-T35, real-device mobile testing. Public tracking and notification privacy need focused independent review before any pilot use.

M03 (2026-11-28): local build and synthetic verification only. Gates still closed: independent review of migrations 027-031 and the platform/entitlement, storefront, inventory and financial areas listed in TASKS.md; accounting/legal review before tax-document issuance; PDPA/legal review of reminder classification and consent; provider contracts and credentials for any external channel; PSP/custody (none built); subscription pricing and trial/grace policy (unconfigured by design); custom-domain activation; remote CI; real-device mobile; production deployment and a backup/restore rehearsal on production-like infrastructure. No production authorization.
