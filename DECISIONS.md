# Decisions
Founder direction: SaaS-first, reuse CWF, original brand, token efficiency. Formal blueprint gates, pricing, budget, target segment, legal/PSP and production approvals remain pending.

## M01-LOCAL — Founder authorization, 2026-11-26 (Asia/Bangkok)
Evidence: Founder instruction in the current Codex conversation approving Local Development Milestone 01, phases A–G of the attached Master Prompt, without per-task approval. FF-001/FF-002 accepted within their recorded scope; do not repeat those audits.
Authorized: initialize FindFix Git/application; Node.js 22, Express and PostgreSQL modular monolith; foundation, design system, business management, booking, dispatch/field service, connected interfaces and local verification; synthetic fixtures only; logical checkpoint commits.
This is limited local engineering authorization, NOT evidence that G0/G1 business validation, paid trials, pricing, budget, legal/PSP or production release gates have passed. No production deployment, CWF modifications, real customer data, real payments or custody. Milestone execution continues across tasks; this supersedes the earlier task-boundary stop for this milestone only. Existing security and independent-review requirements remain.

## M01 urgent appointment changes before assignment

On 2026-11-26 the Founder selected “แอดมินคัดเลือก แล้วลูกค้ายืนยันก่อนจอง” for an alternative time offered by an unassigned technician. The owner/admin selects a proposal. Only the job's customer can confirm it. Confirmation must recheck availability and create the allocation atomically. A proposal or admin selection alone reserves no capacity.

On 2026-11-27 the Founder designated Claude Code to review the local milestone after implementation. Independent review is pending. This decision sets the reviewer and timing only.

## M01-R1 — Tenant-owned business hours (Founder, 2026-11-27)
Founder mandate "Tenant-Owned Business Hours & Flexible Scheduling Engine": each business sets its own operating hours, working schedules and job-acceptance policy. FindFix reuses CWF scheduling algorithms and correctness rules, not CWF business restrictions. This overrides conflicting earlier scheduling statements and is part of M01-R1 (not a new milestone).
- Platform rules (not configurable): no overlapping allocation of one person across all tenants, tenant isolation, server-side authorization, transaction re-validation, no duplicate bookings, auditability.
- Tenant-configurable: weekday/date hours, overnight windows, 24h, breaks, holidays, branch/team/technician/service schedules, leave, overtime (finish-late, start-in-OT, emergency, maximum, approval, approver role, after-hours fee), IANA timezone, buffer and step.
- Defaults: strict window fit, no overtime, no after-hours fee. A fee applies only when the tenant configures it.
- Ownership: the Founder transferred M01-R1 Phase A implementation from Codex to Claude Code on 2026-11-27. Codex reviews it independently. Claude Code does not certify its own work.

## V3.4 Founder product direction (DOC-002, 2026-11-27)
Founder Master Directive V3.4 approves the product direction for Customer Growth & Retention and the prior business proposals (see overlay 05, ADR-V3-016–018 *proposed*). V3.4 supersedes conflicting earlier planning instructions; V3.1–V3.3 requirements and the applicable V2 gates remain. This is product direction only. It does not approve pricing, commissions, reward amounts, budget, new build scope, legal contracts or PDPA arrangements, customer data import or platform projection, channel provider activation, real marketing messages, PSP/payments/custody or production deployment.
Terminology: canonical intake channels are OWN | MARKETPLACE | FINDFIX_MANAGED | JOB_EXCHANGE (logical contract). The M01 implementation stores `jobs.source` as OWN | MARKETPLACE | REFERRAL. Mapping legacy REFERRAL requires source inspection and a dedicated task (DOC-002-F1); no code changed under DOC-002.

## PENDING FOUNDER — CWF feature-parity scope (recorded 2026-11-27, M01-R1 phase 7)
These CWF ab78cae behaviours are not reproduced in M01. They are listed in docs/FF004_REGRESSION_MAP.md as intentional differences, but no Founder decision exists for any of them yet. Each needs an explicit accept/defer/build decision. No approval is implied.
1. Public booking ticket and shareable tracking link/short code (CWF bookingTicket, customerBookingTicketUi, customerTrackingFullReadUi). M01 uses authenticated customer access only.
2. Device GPS capture/retry at check-in and tracking (CWF trackingGpsRecovery, customerUrgentPreferredTimeGps). M01 disables geolocation (Permissions-Policy) and uses an explicit customer arrival acknowledgement plus stored site coordinates.
3. CMS page/booking-lane flags (CWF customerAppPageAvailability). M01 uses persisted tenant booking controls only.
4. External LINE/admin notifications (CWF customerBookingAdminNotifications). M01 writes audit/outbox only; channel activation follows the V3.4 notification gates.
5. Prepaid, packages, promotions and store purchase (8 CWF files, 56 historical cases). Outside M01.
6. CWF district zone seeds and map-link parsing (urgentZoneCandidateParity). M01 uses tenant-defined regions and staff classification.
7. Daily caps for a technician shared by several tenants are counted per tenant, not combined (business rule).
8. Customers may cancel while the technician is EN_ROUTE, with no cancellation fee (business rule; fees need pricing approval).

## M02 Founder authorization and implementer design decisions (2026-11-28)
Source: the FINDFIX-M02 mandate. Founder authorized local development and synthetic testing only (no production, real customer data, real messages, payments, pricing, legal contracts or external activation), accepted the eight CWF dispositions proposed by DOC-002-F1-PREP and authorized the bounded DOC-002-F1 implementation.

Accepted CWF dispositions: (1) public ticket/tracking: IMPLEMENTED; (2) device GPS: DEFERRED; (3) CMS page flags: RETAINED persisted tenant controls; (4) LINE/admin notifications: transactional boundary IMPLEMENTED, channels inactive; (5) prepaid/packages: DEFERRED; (6) tenant service zones RETAINED, map-link parsing IMPLEMENTED; (7) per-tenant daily caps RETAINED; (8) no cancellation fee RETAINED, fees DEFERRED.

Implementer decisions made inside that authorization (assumptions; none implies pricing, legal, PDPA or tax approval - each needs CTO/Founder awareness):
1. **VAT:** only VAT-inclusive pricing is supported; VAT is extracted from the customer-approved total so approved prices never change. VAT-exclusive documents are deferred.
2. **Tax documents:** TAX_INVOICE is issued only for a VAT-registered tenant with legal name, address and a valid 13-digit taxpayer id (check digit). The system does NOT claim Revenue Department compliance (mandatory fields, e-Tax, retention). Accounting/legal review is required before any real use.
3. **PDF:** export uses the browser print stylesheet (Save as PDF). Server-side PDF is deferred to avoid a headless-browser runtime dependency; Playwright produced evidence PDFs.
4. **No credit notes in M02:** refunds are explicit payment reversal records; an invoice can be voided only when net payments are zero.
5. **Branding:** legal name, accent colour, footer, number prefixes. No logo upload.
6. **Channels:** EMAIL/SMS/LINE/PUSH have declared boundaries and no adapter, so they stay inactive. The local sandbox captures messages for development only and is refused in production.
7. **Public tracking** is read-only and exposes no contact data, address, price or internal ids. The token is HMAC-derived (TRACKING_LINK_KEY), only its hash is stored, and it travels in the URL fragment. Staff can see links through the ticket and in queued notification bodies.
8. **Retention reminders** are classified transactional (purpose service_recurrence, legal basis contract performance). That classification is an implementer assumption pending PDPA/legal review; promotional delivery is hard-disabled in code.
9. Quote follow-up defaults to 3 days after issue (tenant setting 0-30; 0 disables).
10. **Compensation** records are manual entries; payee kind must match the technician employment type. No wage computation, deduction or commission rate exists.
11. **Warranty issuance** happens when a job is accepted and a per-service policy is active; policy changes never alter issued warranties.

## M03 commercial SaaS & business management (2026-11-28) | implementer: Claude Code | independent reviewer: PENDING
Authorized by the Founder for local implementation only. None of the choices below approves pricing, tax, legal, PDPA, PSP, deployment or marketplace activation. Consolidated Founder decisions needed:
1. **Tax documents** stay gated: a platform admin must record an approval reference per tenant (finance_settings.tax_documents_approved) before TAX_INVOICE or credit-note issuance; the system claims no Revenue Department compliance. Needs accounting/legal review. VAT-exclusive pricing is supported for quotations only; invoices keep customer-approved VAT-inclusive totals.
2. **Reminders:** service reminders are classified service_reminder and need explicit customer consent (contact_preferences.reminders_*); promotional stays inactive. The classification is pending PDPA/legal review. No real message was sent; external channels stay inactive until adapter + provider confirmation + secret exist.
3. **Subscriptions:** no price, trial length or grace period is invented; they are plan/platform settings, null until configured. Tenants without a subscription are UNMANAGED (unrestricted) unless the platform sets require_subscription; expiry is READ_ONLY (default) or BLOCKED; billing, session and /api/export stay reachable. Billing is manual (invoice + platform-confirmed payment); no automatic collection. Plans flagged self_service let owners switch themselves, which can grant features without payment: platform admins must flag plans deliberately.
4. **Storefront:** server-rendered from a SECURITY DEFINER projection; anonymous availability is deferred (customers sign up first); custom domain is a table only (no DNS, no Host routing). Storefront bookings are OWN with zero commission.
5. **Branding:** PNG/JPEG logos validated by content sniffing and size, tenant-scoped, embedded in PDFs; WebP is accepted for the storefront but not embedded in PDFs (pdfkit limitation).
6. **Branches:** branch scope applies to admin/dispatcher memberships through membership_branches (no rows = all branches); leave approval is refused when the technician has jobs in the range; holidays merge into the single scheduling policy; no second calendar.
7. **Inventory:** weighted-average valuation in exact satang (half-up shares, whole value when emptied); stock changes only through stock_apply (append-only movements, idempotency keys, row locks); technicians may only issue to their own job and never see costs; job costs are posted once per issue/return; suppliers are the tenant's own records (no Supplier Network).
8. **Analytics:** revenue, cash, receivables, expenses and profit are separate definitions stated in every response; booking conversion is "not cancelled / created" only (visits are not tracked); money sections are finance roles only.
9. **Platform administration** is a separate identity and session; it reads aggregates, never customer data, and cross-tenant reads go through narrow audited definer functions. Support access needs a tenant-issued, time-boxed grant. MARKETPLACE, FINDFIX_MANAGED and JOB_EXCHANGE remain inactive.
10. The browser journey, not integration tests, found a syntax error in a public module; frontend modules are now syntax-checked in the unit suite.

## M04 advanced operations and service network (2026-11-29) | implementer: Claude Code | independent reviewer: PENDING
Authorized for local implementation and synthetic testing only. Nothing below approves Marketplace, Managed Service, Job Exchange, messaging, payments, escrow, commission, verification, customer-data projection or deployment. Consolidated Founder decisions needed:
1. **Network activation:** the network stays inactive; who may switch it on, in which environment, after which legal/commercial/PSP/PDPA gates. Commission and fee policies are NOT invented: engagements, jobs and snapshots carry no fee (fee_policy is empty; OWN is always commission-free).
2. **Provider verification:** no real KYC exists. VERIFIED needs MANUAL_REVIEW only after the Founder approves a verification process (kyc_process_approved), or SYNTHETIC_FIXTURE in test environments only. Decide the real process, who performs it and what evidence is kept.
3. **Contract wording:** FindFix ships no contract text. Tenants write templates; an owner/admin approval freezes them. Decide whether legal review of tenant-written templates or platform default templates is required.
4. **Responsibility allocations** (contracting party, provider, performer, payee, warranty, liability) are recorded as intended allocations from V3.3, not statutory liability determinations. Decide default allocations per channel and the liability agreement versions (liability_ref is free text today).
5. **Exchange policy:** multi-hop is disabled (max_transfer_hops=1). Subcontract needs a stated basis if customer consent is not collected; referral and transfer always need recorded customer consent. Decide offer/award/acceptance time limits (callers choose today) and any exchange fees (none exist).
6. **Claims:** resolutions and appeals are human decisions; remedy amounts are recommendations with settlement NOT_AUTHORIZED. Decide who may resolve disputes for tenant claims and network claims, appeal windows, and when real refunds/compensation may be wired to the finance engine. No automatic fault, wage deduction or money movement exists.
7. **Reviews:** only after completion and only after moderation. Decide moderation policy and publication rules.
8. **Privacy:** purposes, legal bases, notice versions and consent wording are platform data to be defined with PDPA/legal review. Identity linking is limited to account ownership, user-issued codes and tenant-reviewed candidates; phones/names never merge. Projection of tenant data to the platform exists only as recorded authorization and cannot run. Decide controller/processor roles, retention and erasure scope (platform erasure keeps consent and audit records).
9. **Entitlements:** a tenant can only request a plan; activation is by verified manual payment, approved trial, or a reasoned grant. Decide trial/grace/price policies (none are invented) and who may grant.
10. **Anonymous availability:** the storefront shows start times only; decide whether to show prices/regions and the rate limits (30 per minute per address, 300 per storefront).
11. **Independent technicians** participate without any SaaS purchase; decide their identity assurance, work-policy interplay with employers (employer policy is not applied to personal accounts) and insurance expectations (none claimed).

## V3.5 Network First, SaaS Powered, Grow Together (2026-11-29, DOC-003) | implementer: Claude Code
Founder formally approved V3.5. It supersedes the earlier line "Founder direction: SaaS-first" (above, kept as history) for acquisition strategy, monetization architecture and development sequencing; applicable V2 and V3.1-V3.4 decisions, security controls and gates stay. Approved: marketplace-led network acquisition; SaaS-powered recurring revenue; Founding Technician 1000 program; pre-launch marketing and waitlist; free technician onboarding; verified technician profiles; public storefront; free basic OWN booking; no mandatory SaaS subscription for network participation; OWN commission-free; paid FindFix Business capabilities; monetization-ready foundation without real charging. NOT approved: any price, quota, promotion, fee, budget, program term, build scope beyond the already authorized M01-M05 local work, waitlist collection, public activation, real billing or production. Consolidated open Founder decisions: overlay 05 (FND-08..FND-15).
