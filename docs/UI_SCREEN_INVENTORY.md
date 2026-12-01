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
| Partner | job dialog (accept, travel, check-in, evidence, completion) | technician, staff | PARTIAL (R4) | bottom sheet; workflow actions stay pinned at the bottom for one-handed use; evidence `r4/partner-job-sheet.png`; workflow logic untouched |
| Marketplace (customer app) | `custhome` หน้าหลัก | customer | **COMPLETE** (R4) | hero, search over real services, service tiles with real prices and durations, provider card, booking cards, link rows, bell with unread count; evidence `r4/marketplace/home*.png` |
| Marketplace | `provider` โปรไฟล์ผู้ให้บริการ (new) | customer | **COMPLETE** (R4) | the customer's business: real services list, completed-job count, shop link, sticky book button; no rating or verification claims (none exist in the backend); `r4/marketplace/provider*.png` |
| Marketplace | `booking` จองบริการ | customer, staff | PARTIAL (R4) | 3-step flow kept; step 2 has a 14-day date strip that fills the same date field and searches real availability, slot chips, summary below on phones; equipment, quantity, duration and pricing unchanged; `r4/marketplace/booking-*.png` |
| Marketplace | `jobs` การจองของฉัน (customer) | customer | **COMPLETE** (R4) | booking cards with service icon, status chips (all / waiting / in service / done / cancelled) |
| Marketplace | `locations` | customer | DESIGN SYSTEM ONLY | |
| Marketplace | `documents` เอกสารของฉัน | customer | **COMPLETE** (R4) | document cards with kind chips and outstanding balance; opens the real document |
| Marketplace | `claims`, `service` | customer | DESIGN SYSTEM ONLY / PARTIAL (service tabs) | |
| All roles | `notifications` inbox | all | PARTIAL (R4) | message cards with unread filter; channel/template/queue cards for staff unchanged |
| Storefront | `/s/:slug` | public | **COMPLETE** | hero, services, hours, availability and booking; UI journey |
| Platform Admin | `/platform.html` | platform staff | PARTIAL | six-section navigation; panel contents DESIGN SYSTEM ONLY |
| Auth | login / register / invitation | all | **COMPLETE** | same two-panel design for all three modes; `r4/public/register-*.png`; e-mail + password login still needs independent security acceptance |
| Shell | desktop sidebar, mobile top bar + bottom tab bar, account sheet, "เพิ่มเติม" sheet | all | **COMPLETE** | UI + R3 journeys |
| Public | `/join.html` landing, waitlist (collection OFF), directory | public | DESIGN SYSTEM ONLY | not redesigned in R3 |
| Public | `/track.html` | public | DESIGN SYSTEM ONLY | |
| Commercial website | `FindFix-UI-Web` (Astro) | public | UNTOUCHED in R4 (checkpoint `d97d094`) | exclusive ownership confirmed (worktree clean); build + 67/67 tests PASS; hero reviewed and already professional; pricing and contact pages are release-gated on Founder-supplied facts (PreviewSlot), so they are not filled here |
| Not a screen | Apple / LINE / Google sign-in | — | BLOCKED | needs provider credentials, redirect-URI registration and Founder approval; no buttons added |
| Not a screen | LINE Seed Sans TH font; Growth/Pay/Pro/Partner product logos | — | BLOCKED (assets) | Noto Sans Thai and the FindFix logo are used |

## Marketplace vs the Founder reference (R4)

Material differences and reasons (the reference shows illustrative data; none of it is copied):

1. **Service photography**: reference uses photos. The backend has no service images and none can be invented, so tiles use line icons. Dependency: a service-image upload/storage feature.
2. **Cross-provider search, provider cards with ratings, job counts, "FindFix Verified", favourites (heart), promotions**: not in the backend and release-gated. The app shows only the customer's own business, its real services and the customer's completed-job count. No rating, review count or verification text is shown.
3. **Bottom navigation**: reference has five tabs (home, bookings, favourites, notifications, account). Here four tabs (หน้าหลัก, จองบริการ, งานบริการ, ข้อมูลและสถานที่) plus a notification bell with unread count in the header; no favourites feature exists, and the labels are exercised by existing workflow tests.
4. **Booking**: reference has four steps and a month calendar. Here three steps (services and location, date and time, confirm) with a 14-day date strip plus the native date field, slot chips and a summary; dynamic price, quantity, duration, equipment and validation are the server's.
5. **Hero**: reference carries marketing claims and a photo. Here a text hero with the business name and a booking button; no unverified claims.
6. **Logo**: the original FindFix logo file (assets/findfix-logo.jpeg) is used directly; nothing was redrawn.

## FINDFIX-MP-001: multi-provider Marketplace (customer)

New customer entry: `/marketplace.html` (hash routes). It is a separate product from the tenant customer app: a network session (X-Actor: network), no business membership. All screens are built on existing APIs; nothing was rewritten in the backend and no migration was added.

| Screen | Route | Classification | Data source / behaviour |
|---|---|---|---|
| Discovery home | `#/` | **COMPLETE** | `GET /api/public/providers` (approved public projection): search, region, verified-only, category (client-side), category illustrations, provider cards. Closed notice while the directory switch is off |
| Provider profile | `#/p/:slug` | **COMPLETE** | `GET /api/public/providers/:slug`: categories, moderated portfolio with approved images, review summary only when real reviews exist, manually verified qualifications, report action; request button only for manually verified providers |
| Request a quotation | `#/new` | **COMPLETE** | `POST /api/consumer/requests` (channel MARKETPLACE); requires a consumer network session and the network switch |
| My requests, quotation comparison, selection | `#/requests`, `#/requests/:id` | **COMPLETE** | `/api/consumer/requests`, `/quotes` (lowest price and shortest duration flags, verification, completed and upheld-complaint facts), `/select` (the award) |
| Selected job | `#/e/:id` | **COMPLETE** | `GET /api/consumer/engagements/:id`: status, provider, price, responsibility snapshot count |
| Account, sign-in, sign-up | `#/account` | **COMPLETE** | `/api/network/register|login|logout|session` (existing network identity; authentication code unchanged) |

Reused capabilities (implemented and unchanged): public provider directory and profiles (M06/M07), moderation of profiles and portfolio images, manual-review verification, provider eligibility (only manually verified providers may quote), quotation and award engine, responsibility snapshots, scheduling of an awarded job into the provider's own authoritative calendar with source MARKETPLACE and job lineage, fair exposure (directory ordered by publication time then name; no ranking by payment), the per-tenant Marketplace channel switch, consumer claims in the network portal.

Gated (closed by default, verified closed in the journey): platform `network_active`, platform `public_directory_active`, per-tenant `tenant_channels` MARKETPLACE (scheduling returns CHANNEL_INACTIVE until the tenant switch is on).

Not available and why (exact dependencies):

1. **Price list per provider and service variants / equipment type / capacity / quantity at request time**: the request model (`service_requests`) has only category, title, free-text description, region, preferred date/window and contact. Structured fields need a schema and API change plus a policy decision; prices come only from quotations. The tenant booking engine (variants, equipment, quantity, dynamic duration and price) is unchanged and remains the booking path for a customer's own business.
2. **Live availability and instant booking across providers**: awarded jobs are scheduled by the provider in its own calendar; there is no cross-tenant availability API and none was invented.
3. **Request addressed to one provider**: requests are open to every eligible provider matching category and region; there is no target-provider column.
4. **Favourites**: no persistence exists; no button was added.
5. **Individual review texts**: the public projection exposes count and average only.
6. **Service photography for categories**: original category illustrations are used and labelled as illustrations; provider photos come only from the moderated portfolio. No external images are hot-linked.
7. **Secure tracking links, repeat booking, documents and warranty for network jobs**: those exist for tenant jobs (OWN and tenant-scheduled) but are not exposed to a network consumer; claims are reachable through the network portal.
8. **Entry points**: the page is not linked from the tenant apps or the public website; linking it is a release decision.

## FINDFIX-MP-002: Marketplace service lifecycle (supersedes the "Not available" list of MP-001 where noted)

New in this round (migration 054, backward compatible, nothing published by default; rollback in migrations/rollback/054):

| Capability | Where | Classification |
|---|---|---|
| Tenant-configurable service publication and booking mode (INSTANT_BOOKING, REQUEST_QUOTATION, BOTH), category and headline per service | Business app, บริการและราคา, tab Marketplace; `GET/PUT /api/marketplace/services` | **COMPLETE** |
| Public service listing (published services only, opaque ids, no tenant ids) | `GET /api/public/providers/:slug/services`; provider profile tab "บริการที่เปิดจอง" | **COMPLETE** |
| Instant booking: availability, authoritative price and duration, address, contact, confirmation | `POST /api/consumer/instant/availability`, `/instant/book`; `#/book/:slug/:service` | **COMPLETE** |
| Customer favourites (private, persistent) | `/api/consumer/favorites`; heart on cards and profile; list on the account page | **COMPLETE** |
| Customer lifecycle after an instant booking (my bookings, job status, secure tracking, documents, warranty, claims, notifications, repeat booking) | the existing tenant customer app: the consumer becomes a scoped CUSTOMER of that provider and signs in at `/` with the same e-mail and password | **COMPLETE by reuse** (no new auth code) |

How the existing engines are reused: availability is `availabilityFor`; the quote fingerprint, after-hours fee, slot candidates, collision protection and tenant calendar lock are `createBooking` under `calendarLock`; replay protection is the existing `idempotent`. The only change inside the booking engine is that trusted server code (never the request body) may pass the acquisition channel for a customer context. The job gets source MARKETPLACE; engagement, award, responsibility snapshots and job lineage are the quotation flow's own records, so attribution is identical in both paths and nothing is OWN.

Security-sensitive changes to include in the independent review scope: migration 054 policies (`memberships_marketplace_insert`, `marketplace_instant_lineage`, `marketplace_instant_link`, `marketplace_helper` on tenant_channels / consumer_favorites / marketplace_services, `consumer_favorites own`), the SECURITY DEFINER functions `marketplace_tenant_open`, `marketplace_public_services`, `marketplace_booking_target`, `marketplace_favorites`, the new signed-context scope `marketplace-member`, and server/marketplace.js (context switching inside one transaction).

Still NOT done in MP-002 (exact reasons):

1. **Targeted request to one provider and structured request fields (equipment type, capacity, variants)**: needs a change to the quotation data model (`service_requests`) and a decision on how eligible providers are notified. Not started to avoid a second request engine. Service variants, equipment and dynamic duration already work in the tenant booking engine; instant booking currently supports quantity only because the published service is one catalogue line.
2. **Published individual review texts and review eligibility rules**: the public projection still exposes count and average only. Publishing texts needs a disclosure policy (customer identity, moderation workflow). Reviews remain tied to completed engagements by the existing flow.
3. **Provider and service comparison view beyond quotation comparison**: the quotation comparison exists; a side-by-side comparison of published instant prices across providers was not built.
4. **Marketplace-native documents, warranty, claims and tracking screens inside /marketplace.html**: they are reached through the existing tenant customer app (same e-mail and password) and the network portal for claims; no duplicate screens were built.
5. **Real payments and fee policy**: untouched and closed.
6. **Service imagery from providers**: unchanged (moderated portfolio only; category illustrations are labelled as illustrations).
