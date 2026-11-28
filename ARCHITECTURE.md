# Architecture
Local M01 authorized: Node.js 22, Express, PostgreSQL with explicit SQL migrations; modular monolith and responsive vanilla JS interfaces, reusing inspected CWF pure scheduling logic and UX patterns. See DECISIONS.md M01-LOCAL. Blueprint architecture: docs/BLUEPRINT/V3_OVERLAY/01_PRODUCT_AND_ARCHITECTURE.md. CWF evidence and reuse map: docs/CWF_REUSE_ASSESSMENT.md. Production architecture and external service procurement remain gated.

Implemented local boundaries: `server/auth.js` authenticates DB-backed sessions and memberships. `security-context.js` signs tenant/actor/session/kind/scope/transaction/expiry with a key unavailable to runtime SQL. RLS helpers independently validate signatures and active membership; identity mutations require narrowly scoped signed bootstrap contexts. Helpers have a NOLOGIN owner and fixed search paths with pg_temp last. Runtime cannot read the key, create schema objects, truncate tables, impersonate another audit actor, mint sessions without a signed authorization, or alter tenant billing status.

Business data uses composite tenant keys/FKs and integer satang. A global person allocation exclusion constraint plus tenant command locking protects one calendar for every source. Cross-tenant availability returns a boolean, never competitor job details. Catalog quotes are fingerprinted and snapshot on booking. Mutating existing-job commands require expected_version and actor-scoped idempotency. Audit/outbox persist atomically; completing a job retains its travel buffer. Reschedule proposals retain the original allocation until customer acceptance atomically replaces it.

Local account/password verification identifies a synthetic shared person for tests. Real cross-business identity verification, legal policies and production provisioning are still gated.

Migrations 012–014 add tenant employment groups, optional published-day and zone requirements, and technician time proposals. Tenant staff classify service sites. Urgent eligibility checks current membership, skills, daily permission, the complete service and buffer window, zone and capacity. Rechecks use the job's saved group. Tenant administrators may require published work days or use recurring hours with daily overrides. Unassigned technician offers expose only service names, quantities and scheduling information.

Customer confirmation of an admin-selected alternate time locks the calendar, rechecks the proposing technician and allocates in one transaction. Failure preserves the unassigned job. Confirmed jobs retain their existing slot through the separate reschedule flow. See DECISIONS.md.

Migrations 015–016 add per-day work windows and tenant geographic regions. Availability merges touching windows, preserves breaks, and checks each existing allocation on day edits. Region boundaries and their unique priorities belong to one tenant. Dispatch resolves the stored site coordinate pair against active regions, with explicit staff classification taking precedence. Assigned job detail includes the site address and stored coordinates. Local tests use synthetic coordinates.


M01-R1 effective scheduling (migration 017, `server/scheduling/policy.js`, `settings.js`, `core.prepare()`): one versioned policy per tenant (`scheduling_policies`, RLS: tenant members read, owner/admin write) with layers tenant/branch/team/technician/service. Each layer has weekday (w0–w6) or date rules with regular and overtime windows in local minutes; an end ≤ start (stored as end+1440) continues into the next day. Effective availability = intersection of all layers (regular = ∩regular, allowed = ∩(regular∪overtime)). Date rules and technician day overrides are hard and cut the previous night's spill. The technician layer falls back to the technician profile and `work_days` overrides. Layers are compiled once into merged intervals on a 4-day local timeline; placement is interval containment, with exact per-minute mapping only for jobs crossing a UTC-offset change. The same `fits()` decides availability, customer/staff booking, reschedule, assignment, dispatch, urgent confirmation and `allocate()` re-validation inside the booking transaction. `prepare()` loads slot instants, technicians, same-day jobs and busy allocations once per date; only the cross-tenant busy bit is per candidate. Overtime approvals (`overtime_approvals`) are per technician/date, granted by the owner or by admins when the policy allows. Policy saves require a fresh impact preview (receipt over policy, version and affected jobs). They take the tenant calendar lock and never move or cancel existing jobs. Affected jobs are listed and recorded as audit/outbox `schedule.manager_attention`.


V3.4 (DOC-002, 2026-11-27): the canonical contracts now live in overlay 01 (V3.1–V3.4 sections) and cover:
- the CDP as a logical authorized projection, identity/provenance and consent/preferences;
- shared notification/retention infrastructure on the existing S02/S06/S10/S13;
- finance and attribution in 03, and T13–T35 in 04.
Repository evidence (2026-11-27): no CDP, notification, retention, campaign or attribution engine exists yet. Only audit/outbox rows (`server/lib.js` audit()) and the scheduling/booking core exist. Future work must extend those, not add parallel engines. No physical schema is approved.


M01-R1 remediation (2026-11-27):
- **Rate limits and compute gate.** `rateLimit()` limits availability to 60/min per actor and 600/min per tenant, and policy preview/save to 30/min per actor. Counters are hashed and kept outside the request transaction. Heavy scheduling routes take a per-process slot (6) before acquiring a DB connection; excess requests get 429 SCHEDULER_BUSY with Retry-After.
- **Signing-key rotation.** Migration 018 adds `authz.signature_valid()`: the current key, or the previous key until `previous_valid_until`. Rotation runs through `scripts/rotate-context-key.js`.
- **Backups.** `scripts/backup.js` excludes the key data, then verifies a disposable restore: content hashes, definer ownership, RLS without context and key unreadability.
- **Technician deactivation** is refused while the technician holds assigned or future work; pending offers are released and jobs left without offers fall back to the admin queue.
- **Quote extensions.** Proposals are validated against the effective schedule and calendar. Any after-hours fee change is stored on the quote (migration 019) and applied only when the customer accepts it explicitly.


M02 business operations (2026-11-28, branch milestone/02-business-operations). Mapped to existing backlog, no new epics: DOC-002-F1 -> S04 channel contract; notifications -> V3.4 shared notification/retention on S10/S13; ticket/tracking -> S05; map links -> S04 intake; finance/costs -> S07 (S05-S08 reconciliation); warranty -> S08; retention -> S02/S06/S10/S13.
- **Job source (migration 020):** canonical channels, immutable source, platform-controlled tenant_channels (runtime role SELECT-only), OWN fee zero by check.
- **Notifications (021):** planning inside the business transaction via audit(); send-time eligibility; honest states (in-app delivered, sandbox sent, external inactive); append-only evidence; worker scope 'notify' in authenticated_tenant().
- **Tracking (022):** capability token, hash stored, SECURITY DEFINER projection owned by findfix_authz with fixed minimal output.
- **Finance (023):** immutable issued documents, DB-enforced arithmetic and payment limits, per-year gapless numbering, manual payments and refunds as records.
- **Costs (024):** append-only costs/compensation with bounded reversals; profit from the live invoice net of VAT.
- **Warranty (025):** policy snapshot at issuance, forward-only requests, bounded audited adjustments.
- **Retention (026):** schedules per customer/asset/service, versioned reminder planning, OWN-only repeat bookings, quote follow-up.
Invariants: money is integer satang; no secret in the database; no destructive edit of financial history; no external send without a configured adapter; the notification worker cannot read financial documents (follow-ups are cancelled at decision time).
Known application-level (not RLS-hard) invariant: service_schedules updates by non-staff require the transaction-local flag app.schedule_event, set only by the job-event handlers.

## M03 additions (2026-11-28)
- **PDF (027):** server/pdf.js renders documents with Noto Sans Thai (OFL), multi-page, tenant logo; download via /api/documents/:id/pdf (inline or attachment, tenant-scoped).
- **Entitlements (028):** server/subscription.js enforce() runs in the route wrapper for every tenant request: state (TRIAL/ACTIVE/PAST_DUE/EXPIRED/SUSPENDED/CANCELLED), feature by exact path prefix, usage limits on create. The platform console (server/platform.js, public/platform.html) has its own identity and session; platform context never passes tenant RLS.
- **Storefront/branding (029):** public pages are rendered server-side from storefront_public(slug); per-tenant theme.css; tenant_assets with content sniffing; signup through dedicated auth scopes.
- **Branches (030):** branchScope helper; leave and holidays feed the existing scheduling policy and calendar lock.
- **Inventory (031):** stock_apply() is the only writer of stock_balances/stock_movements; inventory_post_cost definer trigger posts job costs once per movement; a per-item advisory lock serializes transfers.
- **Analytics:** server/analytics.js reuses the finance summary (single definition of revenue/profit) and adds branch filters.
Invariants: money is integer satang; entitlements are enforced on the backend; no cross-tenant read except audited definer functions; no external send without an adapter; inventory history is append-only.

## M04 additions (2026-11-29)
- **Signed context events (032):** protected writes need a signed `event` claim added by server code that holds the signing key (stock, schedule, network). Plain GUCs authorise nothing; the runtime DB role cannot read the key.
- **Activation (033):** subscriptions.activation_basis/ref/reason; subscriptions_guard enforces transitions and a recorded basis for plan, period and revival changes; tenants only create plan_change_requests.
- **B2B (035):** service_agreements (frozen terms), agreement_prices, sla_policies, sla_breaches (append-only evidence), billing_statements (records, not tax documents). Contract bookings use createBooking(); jobs carry the agreement and SLA due times.
- **Workforce (036):** skills/requirements enter scheduling through environment()/fits(); certifications are manual-review only.
- **Network (037-040):** explicit ownership (BUSINESS: tenant, INDEPENDENT: user). Network sessions (kind 'network'), platform and tenant contexts all feed one set of policies through definer helpers (net_actor, net_providers, net_visible_engagements). Cross-party reads are minimal projections; contact data only via network_engagement_contact after acceptance, logged. engagements/awards/snapshots/transfers are written only under the signed 'network' event and guarded by triggers. One live award per engagement; original channel immutable; JOB_EXCHANGE is the receiving channel with lineage (job_lineage). allocations and provider_commitments exclude each other per person.
- **Claims (041):** one engine, explicit scope (tenant job or network engagement), resolutions append-only with versions, appeals decide whether a new version may be recorded.
- **Privacy (042):** cdp_* tables hold hashes, consents (append-only), suppressions, requests and audit; cdp_eligible is the single send-time check; attribution_events are separate facts recorded by trigger.
Invariants: money integer satang; no fee on any channel; entitlements enforced server-side; network inactive by default; no cross-tenant read except through audited definer functions.

V3.5 (DOC-003, 2026-11-29): Network-first acquisition mapped onto existing modules, no new engine. Pre-launch/waitlist/founding cohort extend the attribution and notification modules (S13n); verified public profiles and storefronts extend M04 provider_profiles/verification and M03 storefront with an explicit public/private projection (S11n); monetization control extends M03/M04 plans, subscriptions and the activation guard into versioned, effective-dated policy with usage metering, price snapshots and grandfathering (S09n). One calendar, one entitlement path (route wrapper), one notification pipeline, one attribution model. Not built: see overlay 02 V3.5 table.
