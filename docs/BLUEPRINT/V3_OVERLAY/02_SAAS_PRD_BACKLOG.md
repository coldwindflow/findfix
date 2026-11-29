# SaaS PRD & implementation backlog
P0 = first paid pilot; P1 = after renewal evidence; P2 = expansion. Estimates pending technical review.
| ID | Priority | Scope | Acceptance | Dependency |
|---|---|---|---|---|
| S01 | P0 | Tenant, branding, branches, RBAC | two independent tenants cannot access each other | V2 auth |
| S02 | P0 | CRM, sites, assets, import CSV | dedupe preview, history by asset, export | S01 |
| S03 | P0 | catalog, price tiers, promotions | snapshot price; CWF BTU tiers configurable | S01 |
| S04 | P0 | booking, dispatcher, team calendar | own/marketplace jobs never overlap; configurable duration and hours | S02 S03 V2 calendar |
| S05 | P0 | technician mobile web, status, checklist, photos, quote changes | assigned technician only; offline retry idempotent; customer approval before extra work | S04 |
| S06 | P0 | customer portal, tracking, booking link | scoped access; history, quote acceptance, receipt; no cross-customer exposure | S04 S05 |
| S07 | P0 | finance and documents | revenue/payment/expense/labor separated; job margin reconciles; receipt numbering tenant-scoped | S05 |
| S08 | P0 | warranty and claims | service-specific terms snapshot; expiry and claim history | S05 |
| S09 | P0 | subscription and entitlement | trial, invoice, payment proof, renewal, grace, export; manual billing initially | S01 |
| S10 | P0 | basic dashboard and service reminders | revenue vs cash vs profit distinguished; consent/opt-out | S02 S07 |
| S11 | P0 | branded booking storefront | logo, services, contact, booking; verified tenant host | S03 S04 |
| S12 | P1 | inventory and purchasing | stock movement ledger, usage linked to job, no silent negative stock | S07 |
| S13 | P1 | advanced marketing and reporting | segments, opt-out, campaign cost and attribution | S10 |
| S14 | P1 | automated subscription PSP, custom domain | signed webhooks, dedupe, reconciliation, verified DNS | S09 S11 legal gate |
| S15 | P1 | marketplace opt-in and referral | consent, explicit acceptance, calendar reservation, no duplicate fees | S04 V2 trust |
| S16 | P2 | advanced stock, integrations, multi-branch analytics | scoped reports and audit | S12 |
## CWF reference workflow
ลูกค้าจอง/แอดมินสร้างงาน → เลือกสถานที่และเครื่อง → เลือกบริการและราคา → จัดทีม/คิว → แจ้งเดินทาง/ถึงหน้างาน → ตรวจเช็คและหลักฐาน → เสนอราคาเพิ่มเติมให้ลูกค้าอนุมัติ → ส่งมอบ → บันทึกเงินรับ/ต้นทุน/ค่าแรง → ออกเอกสาร → รับประกัน → เตือนรอบบริการ. รองรับหลายเครื่องต่อหนึ่งงาน, ระยะเวลาต่างตามบริการ/จำนวนเครื่อง, ชั่วโมงทำงานและข้อจำกัดคอนโด, มัดจำตรวจเช็คหักจากยอดงานโดยไม่บันทึกรายได้ซ้ำ. ค่าตั้งต้นต้องยืนยันกับ CWF; ไม่ hardcode. ไม่ยืนยัน feature parity เพราะไม่มี source code CWF.

## V3.1 amendments (same IDs, no duplicate backlog)
- S01: tenant admin workspace + platform admin separation; role matrix and scoped support.
- S03: controlled service templates, versioning, tenant settings; fixed/diagnostic/survey pilot templates proposed.
- S04: manual external intake + storefront + marketplace + managed + exchange entry contracts; shared calendar and multi-visit. P0 only OWN/storefront active; other channels gated.
- S05–S08: core workflow guards, acceptance/evidence, quote revision, separate payment/warranty lifecycle; reconcile revenue and costs without duplicate transfer totals.
- S15: split delivery slices S15a exchange referral/subcontract, S15b marketplace storefront discovery, S15c FindFix managed dispatch. All P1 proposed, independent commercial/legal gates; no live custody. Each slice requires consent, provenance, contract/warranty responsibility, atomic acceptance, fee dedupe and calendar tests. Proposed sequence exchange → marketplace → managed; founder approval pending.
- S16: advanced milestone/recurring templates and analytics after pilot evidence. Do not build generic drag-drop workflow editor in P0 without approval.

## V3.2 amendments (extend existing IDs)
- S01: identity/context/membership lifecycle, scoped revocation, tenant/team/person policy and role matrix. S04: shared resource calendar across provider contexts; internal dispatch unaffected by external policy. S05: multi-team workforce and individual assignment; S07: salary/daily/per-job/commission/hybrid labor cost allocation (not statutory payroll).
- S15a: independent onboarding/eligibility and flash exchange; S15c: targeted FindFix assigned offers; S15b unchanged. External channels remain gated P1 proposals; P0 own jobs and workforce must function independently. Define contracts early, implement only approved slice; no parallel engine.
- S16: advanced trust analytics/automation only after pilot. Basic eligibility, expiry, replacement, privacy and appeal procedures required before external activation.

## V3.3 acceptance amendments to existing backlog (no duplicate epics)
S04/S05: provider award → tenant capacity reservation → internal team assignment/reassignment; preserve job identity, SLA, permissions and calendar. S07: provider payable distinct from workforce cost; reconcile reversals. S08: extend warranty/dispute to damage claims, evidence, review, resolution and appeal. S15: managed/exchange business award, approved external transfer/return/replacement, no unauthorized multi-hop; dependency S01/S04/S05/S07/S08 and applicable legal/PSP gates. Work mode, matching, replacement, trust/appeal and authorized export are confirmed product direction; implement in existing relevant modules at approved phase, not separate engines. P0 tenant workflow first; external activation separately gated. No build approval implied.

## V3.4 amendments (existing IDs only)
S02: authorized customer projection, provenance, verified identity linking, import eligibility preview, privacy requests and export; platform CDP logical contract, no unrestricted replication. S06/S10 P0: real transactional notifications and tenant repeat-service reminders, per-service/asset intervals, original storefront rebook, preference/opt-out, delivery evidence and failure handling. S13 P1: tenant segmentation, quote follow-up, win-back, loyalty/coupons/referral, campaign attribution, platform cross-service campaigns and CDP activation only after privacy/legal and channel gates. S01/S04/S05: branch/team/territory scoping, outage fallback and offline-safe retry; S08/S15: partner agreements, quality/SLA and protection; S16: B2B contracts, multi-branch analytics, advanced BI; supplier network future discovery only. Map existing functionality first; no new duplicate epics. P0 tenant retention independent of platform marketing consent; actual messages require applicable lawful basis and approved channel. Pilot measure repeat booking, opt-outs, delivery, partner growth and paid renewal; proposed 5–10 external shops is a planning target, not a replacement for G1–G3 evidence thresholds.

## V3.5 amendments (existing IDs only; sub-slices, no new epics)
"P0 = first paid pilot" above remains the paid-SaaS definition. V3.5 adds a network-acquisition P0 foundation expressed as sub-slices S09n (monetization control), S11n (landing/public profile/storefront), S13n (acquisition: waitlist, source attribution, founding cohort) on existing IDs. Status verified against the repository at DOC-003 (HEAD 5d94e9d on milestone/05-product-completion).
| # | V3.5 P0 | Existing implementation (evidence) | Status | Backlog |
|---|---|---|---|---|
| 1 | Pre-launch landing page | Not in the application repo history. A separate commercial-website worktree exists (branch feat/commercial-website, C:\Projects\FindFix-Web, last 3df16d9); its content approvals, scope and acceptance are not verified by DOC-003 | MISSING in app; external worktree UNVERIFIED | S11n |
| 2 | Waitlist | none (no table, route or UI) | MISSING | S13n / gate N0 |
| 3 | Acquisition attribution | M04 attribution_events (job level, OWN commission-exempt, 042); M05 acquisition_attributions + append-only events, referral codes, partners, conversions, analytics (045, tenant scoped, synthetic tests) | PARTIAL: no pre-launch/waitlist/platform-source attribution | S13 / S13n |
| 4 | Founding member program | none (no cohort, terms or benefit records) | MISSING | S13n / S09n |
| 5 | Verified technician profile | M04 provider_profiles (BUSINESS/INDEPENDENT), participation lifecycle, verification gate (MANUAL_REVIEW only after an approved process; no real KYC), qualification review, suspension/appeal; M05 identity-verification boundary stays inactive | PARTIAL: no ownership proof, public/private field projection, content moderation, reporting or unpublish | S15a / S11n / gate N1 |
| 6 | Public storefront | M03 tenant storefront and branding (029), anonymous availability on the scheduling engine (034); custom domain not activated; no public provider directory | PARTIAL | S11 / S15b |
| 7 | Free OWN booking | OWN channel on the shared calendar, storefront booking, job-source integrity and OWN commission exemption (020, 042); independent provider cannot run an OWN storefront without a tenant today; no free-tier values (plans are unconfigured by design) | PARTIAL | S04 / S11 / S09n / gate N2 |
| 8 | Centralized pricing and entitlement | M03 plans (features, limits, price, trial, grace, single version counter), subscriptions, backend enforcement in the route wrapper (PLAN_FEATURE_REQUIRED, PLAN_LIMIT_REACHED), M04 activation separated from plan selection | PARTIAL: no draft/approved lifecycle, effective dates or policy rollback; unknown-capability denial and concurrent quota enforcement UNVERIFIED | S09 |
| 9 | Usage metering | limit checks count current records at write time; no metering ledger or period usage | PARTIAL / MISSING | S09n |
| 10 | Promotion | M05 tenant campaigns and reward boundaries are customer marketing, not platform pricing promotions | MISSING (platform level) | S09n |
| 11 | Versioned fee policy | none; fee_policy fields are empty by design; no fee engine; OWN jobs carry no fee | MISSING | S09n |
| 12 | Free-to-paid upgrade | plan_change_requests with approval basis (033); no explicit upgrade-consent record, price snapshot or history-preservation test | PARTIAL | S09 / S09n |
| 13 | Grandfathering | none | MISSING | S09n |
| 14 | Audit log | audit_log, platform_audit, subscription_events, cdp_audit, representative_activity, worker_runs with append-only guards | IMPLEMENTED (policy-change audit follows item 15) | S01 / S09 |
| 15 | Platform admin monetization control | platform console: plans, subscriptions, manual billing, plan requests, support grants (028/033) | PARTIAL: no policy lifecycle or scoped monetization roles | S09n |
Reprioritized sequence (shortest path, each step behind its gate): 1 pre-launch acquisition (S13n, N0); 2 Founding Technician onboarding (S15a, S11n); 3 public profiles and storefronts (S11n, S11, N1); 4 free OWN booking (S04, S09n, N2); 5 centralized monetization controls (S09n); 6 network activation after applicable N gates and V2 transactional gates; 7 paid SaaS activation after G0-G3. Previous S12-S16 P1/P2 items keep their priority unless listed above.

### M06 implementation status against the V3.5 P0 table (2026-11-29, local synthetic evidence; not acceptance)
1 landing page: public/join.html IMPLEMENTED (the separate commercial-website worktree was inspected read-only and not modified; its Astro site and proposed endpoint contract informed the honeypot, consent and no-disclosure rules). 2 waitlist: IMPLEMENTED (inactive until the owner switch). 3 attribution: waitlist source/referral IMPLEMENTED; tenant referral credits PARTIAL (table, no API). 4 founding program: IMPLEMENTED. 5 verified profile: IMPLEMENTED for ownership, moderation, real-verification-only display; real KYC inactive. 6 public storefront/directory: IMPLEMENTED (directory page and API; closed until the owner switch). 7 free OWN booking: IMPLEMENTED as configuration plus tests. 8 centralized pricing/entitlement: IMPLEMENTED (versioned policies on S09). 9 usage metering: IMPLEMENTED (idempotent jobs meter; usage charge computation not built). 10 promotion: IMPLEMENTED. 11 versioned fee policy: IMPLEMENTED as configuration (no application engine). 12 free-to-paid upgrade: IMPLEMENTED with consent. 13 grandfathering: IMPLEMENTED (pins, history, consent to adopt). 14 audit log: IMPLEMENTED (policy events, founding history, waitlist events, moderation events). 15 platform monetization control: IMPLEMENTED (scoped tabs, two-person approval).

The control kit assigns S15b.1 to prelaunch recruitment and attribution, S15b.2 to verified profile discovery and S15b.3 to transactional marketplace. The proposed 90-day recruitment experiment stages cumulative technician counts at 100, 300 and 500, with 1,000 campaign registrations as a stretch target. These figures confer no budget, release approval or guaranteed work.
