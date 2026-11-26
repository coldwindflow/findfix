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
