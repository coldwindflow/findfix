# UI-001 screen inventory (derived from the routes in `public/app.js`, `public/platform.js`, server-rendered pages)

Classification (FINDFIX-UI-001-R3 contract):

- **COMPLETE REDESIGN**: page layout and interaction rebuilt on the shared kit (`public/kit.js`) or the v2/v3 shells, real data, loading/empty/error states, no horizontal overflow at 320–1440 px, structural + contrast audit clean in a browser journey.
- **PARTIAL REDESIGN**: page restructured (tabs, KPI strips, progressive disclosure, list-detail) but inner forms and tables are the earlier components.
- **DESIGN SYSTEM ONLY**: shares tokens, buttons, inputs, tables, chips, dialogs/bottom sheets, toasts, focus and reduced-motion rules; page layout unchanged.
- **UNTOUCHED** / **BLOCKED**: stated per row.

Founder visual acceptance: **PENDING for every row**. Evidence = `docs/evidence/ui-001/<product>/` and `docs/evidence/ui-001/r3/<product>/` (synthetic data, actual running application). "Journey" = `scripts/browser-ui001-test.js` (UI) or `scripts/browser-r3-test.js` (R3: 27 screens, audit + 5 widths each).

| Product | Route (view key) | Roles | Classification | Notes / evidence |
|---|---|---|---|---|
| Business | `dashboard` ภาพรวม | owner, admin, dispatcher | **COMPLETE** | KPI row, filtered today list, team availability, shared resource board; UI journey |
| Business | `calendar` ปฏิทินงาน | staff, technician | **COMPLETE** | day resource board + agenda, week overview, date jump, technician and status chips, job dialog; R3 journey (`business/calendar-*`) |
| Business | `jobs` งานบริการ | all roles | **COMPLETE** | grouped by day, status chips with counts, search; same component for staff, technician, customer; R3 (`business/jobs`, `partner/jobs`, `marketplace/bookings`) |
| Business | `business` ลูกค้าและสถานที่ | staff | **COMPLETE** | list-detail customer workspace: overview KPIs, sites and assets, job history, documents, warranties, outstanding balance; R3 |
| Business | `catalog` บริการและราคา | owner, admin | **COMPLETE** | service cards, KPI strip, booking-settings tab; R3 |
| Business | `team` ทีมช่าง | owner, admin | **COMPLETE** | technician cards, members and roles, related settings; R3 |
| Business | `branches`, `workforce` | staff | PARTIAL | tabs (branches / workforce / holidays; skills / certificates / teams); R3 |
| Business | `settings` ตั้งค่ากิจการ | owner, admin | PARTIAL | tabs (business, booking and areas, history); R3 |
| Business | `analytics`, `insights`, `automation` | staff | PARTIAL | tabs over existing report cards; R3 |
| Business | `hours`, `leave`, `notifications`, `claims`, `integrations` | staff | DESIGN SYSTEM ONLY | v2 components; claims/notifications audited in M-journeys |
| Pay | `finance` การเงินและเอกสาร | owner, admin, accountant | PARTIAL | KPI overview, tabbed (documents with kind chips + search, receivables, profit, settings); R3 `pay/finance` |
| Pay | `inventory` คลังและจัดซื้อ | owner, admin, dispatcher, technician | PARTIAL | tabs (stock / items and locations / purchasing); R3 `pay/inventory` |
| Pay | `documents` (customer) | customer | DESIGN SYSTEM ONLY | R3 `marketplace/documents` audited |
| Growth | `growth` | owner, admin | PARTIAL | KPI row + tabs (audience and campaigns / results / partners and rewards); delivery limits stay visible; external delivery inactive |
| Pro | `b2b` สัญญาองค์กรและ SLA | owner, admin | PARTIAL | tabs (contracts / SLA / maintenance / reports) |
| Pro | `corporate`, `rep`, `repjobs`, `repassets`, `repbilling`, `repactivity` | owner, admin, representative | DESIGN SYSTEM ONLY | v2 components |
| Network | `network` เครือข่ายผู้ให้บริการ | owner, admin | PARTIAL | tabs (profile and results / network jobs / suspension and appeals); network inactive unless gates open |
| Network | `service` หลังการขาย | staff, customer | PARTIAL | tabs (warranties / schedules / policy); R3 |
| Settings | `subscription` แพ็กเกจและบิล | owner, admin | PARTIAL | tabs (plan and usage / change / invoices / support access) |
| Settings | `storefront` | owner, admin | DESIGN SYSTEM ONLY | |
| Partner | `techhome`, `techcalendar`, `techprofile` | technician | **COMPLETE** | Home/Jobs/Calendar/Profile app, bottom navigation, real counts; UI + R3 journeys |
| Partner | `offers` งานด่วนที่เสนอ | technician | PARTIAL | readiness first, offers as cards, work days disclosed; actions unchanged; R3 `partner/offers` |
| Partner | `leave`, `workforce` (own), `notifications` | technician | DESIGN SYSTEM ONLY | R3 `partner/notifications` audited |
| Partner | job dialog (accept, travel, check-in, evidence, completion) | technician, staff | DESIGN SYSTEM ONLY | bottom sheet on mobile; workflow logic untouched |
| Marketplace (customer app) | `custhome` หน้าหลัก | customer | **COMPLETE** | real services, own bookings; UI + R3 |
| Marketplace | `booking`, `locations` | customer, staff | PARTIAL | stepper/cards restyled (v2); availability and price server-side |
| Marketplace | `claims`, `documents`, `service`, `notifications` | customer | DESIGN SYSTEM ONLY | |
| Storefront | `/s/:slug` | public | **COMPLETE** | hero, services, hours, availability and booking; UI journey |
| Platform Admin | `/platform.html` | platform staff | PARTIAL | six-section navigation; panel contents DESIGN SYSTEM ONLY |
| Auth | login / register / invitation | all | **COMPLETE** (login) / DESIGN SYSTEM ONLY (register, invitation) | e-mail + password login (needs independent security acceptance) |
| Shell | desktop sidebar, mobile top bar + bottom tab bar, account sheet, "เพิ่มเติม" sheet | all | **COMPLETE** | UI + R3 journeys |
| Public | `/join.html` landing, waitlist (collection OFF), directory | public | DESIGN SYSTEM ONLY | not redesigned in R3 |
| Public | `/track.html` | public | DESIGN SYSTEM ONLY | |
| Commercial website | `FindFix-UI-Web` (Astro) | public | UNTOUCHED (Codex CSS checkpoint only) | 67/67 website tests PASS at checkpoint; own design language kept |
| Not a screen | Apple / LINE / Google sign-in | — | BLOCKED | needs provider credentials, redirect-URI registration and Founder approval; no buttons added |
| Not a screen | LINE Seed Sans TH font; Growth/Pay/Pro/Partner product logos | — | BLOCKED (assets) | Noto Sans Thai and the FindFix logo are used |
