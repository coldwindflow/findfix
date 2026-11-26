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
