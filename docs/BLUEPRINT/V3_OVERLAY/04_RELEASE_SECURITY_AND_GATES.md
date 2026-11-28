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

## V3.1 additional acceptance (NOT RUN)
T13: all four origins share resource capacity; concurrent exchange accept yields one winner; retry idempotent.
T14: tenant admin cannot access platform or other tenant data; support access scoped/audited; private CRM not exposed to marketplace.
T15: OWN/storefront no marketplace fee; transfer preserves provenance; duplicate/retry/refund reconciles platform and tenant ledgers.
T16: referral/subcontract consent, minimum disclosure, contract/warranty responsibility, rejection/expiry/revocation tested.
T17: fixed/diagnostic/survey templates share guards; multi-visit, quote change, cancellation and template version snapshots tested; no bypass via API.
T18: managed job and marketplace attribution distinct; no double count GMV/revenue; legal/PSP/contract approval before activation. P0 test inactive channels are denied; execute channel-specific E2E before each later release.

## V3.2 additional acceptance (NOT RUN)
T19: independent onboarding without tenant/SaaS; explicit context switching; no unauthorized tenant/platform/provider reads including files/cache/events.
T20: targeted assigned accept/decline/expiry; flash eligibility and simultaneous claim one winner, idempotency and shared calendar conflict across contexts; no PII before award.
T21: tenant/team/person deny precedence, approval and work-hours checks at API; policy change blocks pending offers, internal dispatch unaffected, personal context not globally disabled.
T22: authorized create/invite/reset/suspend/remove member; scoped token/session revocation, history preserved, active assignment safely reassigned, unrelated memberships unaffected.
T23: multi-team assignment, labor cost allocation and restricted wage access; provider compensation/fee snapshot and payout/refund reconciliation; no double charge.
T24: cancellation/no-show/expiry replacement preserves job provenance and responsibility; eligibility/trust/appeal and export access tests. External activation requires approved labor/contract/privacy/payment policies and applicable V2 gates. P0 inactive external paths denied; run external E2E before activation.

## V3.3 additional acceptance (NOT RUN)
T25: business accepts managed/flash offer; authorized tenant assigns/reassigns eligible team; atomic capacity hold conversion, expiry and concurrent conflict; no duplicate job or fee; unauthorized cross-tenant access denied.
T26: internal assignment vs external transfer; unauthorized resale/multi-hop denied; return/replacement and approved transfer preserve provenance, consent, contract and audit.
T27: contracting/provider/payee/warranty/liability snapshots survive team change; authorized amendment versioned; customer sees responsible party; scoped evidence access.
T28: damage claim intake, evidence, investigation, review, resolution, appeal and audit; no automatic fault/wage deduction; job/payment state independent; safety escalation.
T29: business payable vs employee cost, independent payable, compensation/refund reversals and idempotent reconciliation; unauthorized payouts denied.
Before managed/exchange activation: approved contracts, consumer/labor/privacy/insurance and applicable legal/PSP gates; verify T25–T29 and applicable prior tests. No coverage claims without verified policy. P0 inactive external routes denied. All NOT RUN.

## V3.4 acceptance (NOT RUN)
T30: tenant CRM isolation; authorized minimal platform projection only; imported/legacy records without verified purpose-specific basis denied; no cross-tenant list leakage.
T31: verified identity linking, ambiguous match review, correction/unlink, provenance and privacy access/export/deletion with audit; no history corruption.
T32: transactional vs promotional classification, channel preferences, consent/basis, withdrawal and suppression checked at send (including queued/retried campaigns); unauthorized export denied.
T33: real booking/status/completion/warranty notifications, service/asset due-date and original-shop rebook, reschedule/cancel, timezone, quiet hours, idempotency, retry and delivery/failure evidence; no fake success.
T34: campaign scope, cross-service eligibility, attribution, OWN fee exemption, reward/reversal dedupe, tenant/platform reporting isolation and campaign kill switch.
T35: branch/territory access, outage recovery/offline retry, B2B/quality/SLA and partner metrics for applicable approved slices.
Before real customer import/projection or marketing activation: approved PDPA roles, purpose/legal basis, notices, agreements, retention and rights workflow, channel provider terms, security review and applicable Founder approval. Separate tenant transactional/retention and platform campaign gates; no production messaging or real data without approval. Existing T01–T29 and V2 gates remain; all new tests NOT RUN.

## V3.5 network gates (distinct from G0-G3 and from transactional marketplace; all NOT RUN)
N0 - Prelaunch: Founder-approved scope and budget, privacy notice, legal basis, minimal waitlist fields, retention/deletion, optional marketing consent, anti-spam and secure storage. No live booking or payment.
N1 - Public Network: verified profile ownership, public/private field isolation, moderation, reporting, unpublish, provider eligibility and area readiness. No unsupported availability claims.
N2 - Free Tools: applicable G2 security, shared calendar, UAT, backup/restore and real workflow evidence before external activation.
N0/N1/N2 do not substitute for paid SaaS validation (G0-G3). G1's paid-trial prerequisite (proposed threshold: at least 3 paid OS trials without lead subsidy; not approved, not achieved) applies to the paid OS build, not to a separately approved minimal acquisition scope. G0-G3 text above is preserved unchanged; the proposed paid-trial and renewal thresholds are neither approved nor achieved. Transactional Marketplace keeps its separate V2 legal, security, PSP, fulfillment and dispute gates; public directory activation does not authorize marketplace transactions. Real billing needs separately approved pricing, notices, explicit consent, accounting/PSP requirements and Founder authorization.

## V3.5 acceptance (NOT RUN)
T36: waitlist consent, source attribution, deduplication, abuse limits, export/deletion and no unintended marketing.
T37: verified profile ownership, public/private isolation, unpublish, moderation and no cross-tenant leakage.
T38: free OWN booking uses the shared calendar, zero commission, independent provider scope; upgrade preserves history.
T39: server entitlement and usage enforcement, concurrent quota, scoped admin, draft/effective-date/rollback, audit and unknown-capability denial.
T40: free-to-paid consent, grandfathering, price snapshots, downgrade/grace/export, no retroactive or duplicate charges, disabled billing path and sandbox reconciliation.
T41: referral/promotion abuse protection, real-review eligibility, fair exposure, attribution and opt-out before activation.
T01-T35 and all applicable V2 requirements are preserved. T36-T41 and N0-N2 stay NOT RUN until separately verified and formally approved; documentation acceptance is not feature acceptance.
