# UI-001 screen inventory (derived from the actual routes in `public/app.js`, `public/platform.js`, server-rendered pages)

Status legend: **V2** = redesigned page layout on the v2 design system; **DS** = shares the v2 design-system layer (tokens, buttons, inputs, tables, chips, dialogs/bottom sheets, toasts, focus, reduced motion) but its page layout is the earlier one; **TODO** = not yet touched. Evidence = `docs/evidence/ui-001/<product>/`. Founder visual acceptance: PENDING for every row.

| Product | Route (view key) | Roles | Status | Notes |
|---|---|---|---|---|
| Auth | login / register / invitation (`/`) | all | DS | two-panel layout kept, fields/buttons on v2 |
| Partner | `techhome` หน้าแรกช่าง | technician | **V2** | greeting, derived status chip, real counts, current/next job with next workflow step, offers banner, today timeline, bell with unread count |
| Partner | `jobs` งานบริการ (+ job dialog: accept, travel, check-in, evidence, completion) | technician, staff, customer | DS | workflow logic untouched; dialogs are bottom sheets on mobile |
| Partner | `techcalendar` ปฏิทิน | technician | **V2** | 14 days, grouped by day |
| Partner | `techprofile` โปรไฟล์ | technician | **V2** | profile, leave, history, secondary menu |
| Partner | `offers` งานด่วนที่เสนอ (+ readiness, work days) | technician | DS | reachable from home banner and profile |
| Partner | `leave`, `workforce` (skills, certificates), `inventory`, `notifications` | technician | DS | reachable from profile menu |
| Customer app (Marketplace role) | `custhome` หน้าหลัก | customer | **V2** | real services and prices, own bookings, after-sales links |
| Customer app | `booking` จองบริการ (3 steps) | customer, staff | DS | availability and price stay server-side; stepper and cards restyled |
| Customer app | `jobs`, `locations`, `documents`, `service`, `claims`, `notifications` | customer | DS | |
| Business | `dashboard` ภาพรวม | owner, admin, dispatcher | **V2** | KPI row, today list with filters, team availability, dispatch day-board (real start time and duration) |
| Business | `calendar`, `jobs`, `automation`, `insights` | staff | DS | dispatch logic untouched |
| Business | `business` (CRM, sites, assets), `service`, `claims`, `b2b`, `corporate`, `rep*` | staff, representative | DS | |
| Business | `team`, `branches`, `workforce`, `leave` | staff | DS | |
| Business | `finance`, `inventory`, `analytics` | owner, admin, accountant | DS | values stay backend values |
| Growth | `growth` (segments, campaigns, templates, consent) | owner, admin | DS | no external delivery |
| Pay | `finance` documents and `subscription` | owner, admin, accountant | DS | no live payments, no wallet/escrow |
| Pro | `b2b`, `corporate`, `rep`, `repjobs`, `repassets`, `repbilling`, `repactivity` | owner, admin, representative | DS | |
| Settings | `catalog`, `settings`, `subscription`, `storefront`, `integrations`, `network`, `notifications` | owner, admin | DS | |
| Storefront | `/s/:slug` (server-rendered) | public | **V2** | hero, service cards, hours, two-column availability/booking |
| Platform Admin | `/platform.html` | platform staff | **V2 nav**, DS content | navigation grouped into six sections; tabs unchanged |
| Landing / waitlist / directory | `/join.html` | public | DS | collection stays OFF by default |
| Tracking | `/track.html` | public | DS | |
| Commercial website | `FindFix-UI-Web` (Astro) | public | see HANDOFF | owned by the website worktree; not merged |
| Flash Job Exchange | `offers` (+ network pages) | technician, owner | DS | network features inactive unless gates are open |
