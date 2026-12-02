# FINDFIX-M08 product completion record

Written for: Founder, HQ and the independent reviewer. Treat each claim as a claim to verify. The command for every item is listed.

**Branch:** `milestone/08-product-completion` (worktree `C:\Projects\FindFix-M08`). It starts from the latest full-product candidate, `hq/handoff` 9f46f12, which is rc-001 plus documents.
**Data:** synthetic only. Tests use disposable `findfix_test_*` databases. The development database is `findfix_m08`, and the UAT preview database is `findfix_uat_m08`.
**Not touched:** N0 files and the N0 worktrees (`FindFix-N0H`, `FindFix-N0R`), the website, CWF, and the existing UAT database `findfix_uat`. Nothing was pushed, merged or deployed, and no gate was opened.

## A. Core remediation (SEC-FINAL-001 findings)
| Finding | Before (evidence) | Fix | Regression |
|---|---|---|---|
| P2-1 CRM import | `rows:[null]` returned 500. Junk e-mail and phone values were stored. 5 parallel requests with one Idempotency-Key created 5 rows. Duplicates were created. Reproduced on 9f46f12: the new test fails with `expected 400, actual 500`. | `server/cdp.js`: wrapped in `idempotent()`. Rows are validated as all-or-nothing (`INVALID_ROW`, `INVALID_EMAIL`, `INVALID_PHONE`, `INVALID_TEXT`). Duplicates are matched on phone digits (+66 is normalised) or on case-insensitive e-mail, inside the file and against existing customers. Matching runs under a per-tenant advisory lock, and the response reports `skipped_duplicates`. | `test/integration/m08-core-remediation.test.js` (ported from probe-a A3–A5, plus a race test with different keys) |
| P2-2 Secure cookie | `ff_session`, `ff_network` and `ff_platform` cookies had no `Secure` attribute. | `server/config.js` `sessionCookie()` is used by `auth.js`, `network.js` and `platform.js`. `Secure` is added whenever the configuration is https (the staging mode). | `test/isolated/m08-staging.test.js` (the Set-Cookie header on register and on logout) |
| P3-1 Accountant compensation | `GET /api/technicians` returned 403 for accountants, so the technician select in the compensation dialog was empty. | `GET /api/compensation-records/payees` (finance roles only; returns id, name and employment type) is used by `public/finance.js`. | core-remediation test (B1), browser journey |
| P3-2 Foreign ids | `GET /api/customers/:id/history` and `GET /api/job-costs?job_id=` returned 200 with empty data. | Both return 404 for an id outside the tenant. | core-remediation test |
| Secure staging configuration | The application ran only on a loopback http origin and had no staging mode. | `NODE_ENV=staging` is fail-closed. It requires an https origin with no port or path, `FINDFIX_STAGING_SYNTHETIC_ONLY=true`, the loopback listener, `STAGING_TRUSTED_PROXY=loopback` (X-Forwarded-For is trusted from loopback only), a loopback `findfix_staging*` database, and a separate `TRACKING_LINK_KEY`. It sets Secure cookies, `X-Robots-Tag: noindex`, HSTS and a `robots.txt` that disallows everything. Production is still refused. | `test/isolated/m08-staging.test.js` (19 refused configurations; the real app over a staging Host and Origin) |
| Debug leftover | `MP_DEBUG` printed stack fragments to the console. | Removed. | marketplace isolated tests |

Staging mode is code only. No tunnel, DNS record, host or database was created. Exposing staging still needs the Founder decisions in `docs/STAGING_READINESS.md` §B and an independent review of this change.

## B. CWF functional parity
Reference: the read-only clone `C:\Projects\cwf-reference-readonly` at ab78cae, with the mapping in `docs/CWF_REUSE_ASSESSMENT.md`. Engines that were proven earlier were not rewritten.

| Area | CWF behaviour | FindFix | Status | Evidence |
|---|---|---|---|---|
| Booking and availability | Collision kernel, strict window fit, 30-minute grid, buffer, reservation lock with re-check | CWF interval and collision code reused (`server/scheduling/cwf/*`). One calendar lock per tenant. Hours, buffer and time zone are per tenant. | PARITY | `test/scheduling*.test.js`, `availability.test.js`; M08 lifecycle: 4 parallel bookings of one slot → 1 created, 3 refused with 409 |
| Service pricing and duration | Hard-coded AC durations (first + per-unit) and an admin duration override | Tenant-configured `first_min`/`additional_min` and staff-only `duration_override`. Prices are snapshotted in integer satang. | PARITY (CWF values become tenant data) | M08 lifecycle: 2 units = 60 + 30 = 90 min and 2 × ฿600 |
| Scheduling and dispatch | Assign, dispatch v2, rebroadcast, admin fallback | `/assign`, `/dispatch`, `/offer`, rebroadcast and the ADMIN_FALLBACK state | PARITY | `workflow.test.js`, `browser-scheduling-test.js` |
| Technician assignment and urgent jobs | Offers (accept/decline/expire), time proposals, urgent finaliser | Offers, `allow_time_proposal` and the Flash Job exchange | PARITY | `workflow.test.js`, network and exchange tests |
| Customer and equipment history | Job history per customer and equipment | Before M08: staff saw customer history only, there was no equipment-history screen, and the customer had no history screen (`/api/my/history` and `/api/assets/:id/history` had no UI). **M08 closed this:** equipment history (staff and customer) and the customer's own service history. | CLOSED IN M08 | lifecycle "9-10"; browser journey; `asset-history-*`, `customer-history-*` |
| Job execution and evidence | The technician checks in directly. The admin closes jobs for phone customers. | Check-in required the customer's in-app arrival acknowledgement, and acceptance required the customer's in-app approval. **A customer booked by phone with no app account was a dead end at EN_ROUTE** (reproduced: `checkin` → 409 `CUSTOMER_ARRIVAL_ACK_REQUIRED`, and no other actor could acknowledge). **M08:** Blueprint V2 §7.2 "alternate reviewed evidence". Owner, admin or dispatcher (never the technician) record arrival and acceptance with a mandatory evidence note, and only for customers without an app account. It is audited (`method: STAFF_RECORDED`), enforced by a DB constraint (migration 057, with rollback), and uses the normal acceptance path (warranty, schedule, notice). | CLOSED IN M08 | lifecycle "5", "6" and the app-customer subtest; browser journey; `record-*.png` |
| Return or rework (CWF ตีกลับ / งานแก้ไข) | The admin returns a submitted job to the technician | Blueprint V2: "disputed items → case, not delete completion". FindFix uses claims plus a warranty request with a revisit job. | DIFFERENT BY DESIGN (documented) | `claims.test.js`, `warranty.test.js`, lifecycle "9-10" |
| Completed-unconfirmed after no response | Not applicable (CWF has no customer acceptance step) | Blueprint V2 defines `COMPLETED_UNCONFIRMED` after 48 hours with a delivery record. It is not built: it needs a Founder decision on the notice and deadline wording (the Blueprint marks it ASSUMPTION). | DOCUMENTED GAP | none |
| Financial documents, costs, profit | No server-side PDF; prepaid packages | Quotations, invoices, receipts, credit notes, PDF, payments and refunds, job costs, compensation, and the per-job profit identity. Prepaid and custody are out of scope (no escrow before legal/PSP approval). | PARITY+ / GATED (prepaid) | `finance*.test.js`, `costs.test.js`; lifecycle "7", "8" |
| Warranty and repeat service | Not in the CWF server | Warranty issued from a policy snapshot, warranty requests, recurrence schedules, and repeat booking (`rebook_of`, OWN only) | PARITY+ | `warranty.test.js`, `retention.test.js`; lifecycle "6", "9-10" |
| GPS check-in, LINE messaging, payroll deductions | CWF features | GPS is disabled by decision (DECISIONS.md). No provider adapter is active. No automatic wage deductions (AGENTS.md). | GATED / OUT OF SCOPE | DECISIONS.md |

## C. Product completion: 73-screen inventory
The visual classification is unchanged at 17 COMPLETE, 43 PARTIAL and 13 DESIGN SYSTEM ONLY: no row is promoted by a cosmetic change. The functional changes made in M08 are listed per row. Founder visual acceptance is still PENDING for every row.

No dead control was found: the UI was searched for placeholder, "coming soon" and alert-only handlers, and none were found. The controls added in M08 call real endpoints and are exercised by the browser journey. Gated features stay explicitly gated: Marketplace switches, payments, external delivery, OTP, social sign-in.

| Screen | Product | Name | Visual class (unchanged) | M08 functional change | Known limitation (UAT-001 record) |
|---|---|---|---|---|---|
| business/calendar-day-today | Business | ปฏิทินงาน (มุมมองวัน) | COMPLETE |  |  |
| business/calendar-week | Business | ปฏิทินงาน (มุมมองสัปดาห์) | COMPLETE |  |  |
| business/jobs | Business | งานบริการ | COMPLETE | M08: job dialog records arrival/acceptance for customers without an app account (owner/admin/dispatcher, evidence note, audited); record-*.png |  |
| business/crm-customers | Business | ลูกค้าและสถานที่ (รวมนำเข้ารายชื่อ) | COMPLETE | M08: equipment chips open the equipment history (jobs, warranties, service schedule); evidence docs/evidence/m08/asset-history-staff-*.png |  |
| business/catalog | Business | บริการและราคา | COMPLETE |  |  |
| business/team | Business | ทีมช่าง | COMPLETE |  |  |
| business/branches | Business | สาขาและกำลังคน | PARTIAL |  | ฟอร์มภายในแท็บยังเป็นคอมโพเนนต์รุ่นก่อน |
| business/workforce | Business | ทักษะและทีมช่าง | PARTIAL |  | ตารางข้อมูลหนาแน่นยังไม่ออกแบบใหม่รายหน้า |
| pay/finance | Pay | การเงินและเอกสาร (รวมแท็บค่าตอบแทนช่าง) | PARTIAL | M08: accountant compensation uses /compensation-records/payees (technician list was empty for accountants); accountant-compensation-*.png | ไม่มีการรับชำระออนไลน์จริง ไม่มี escrow |
| pay/inventory | Inventory | คลังและจัดซื้อ (รวมการคืนวัสดุจากงาน) | PARTIAL |  |  |
| growth/growth | Growth | การเติบโตและลูกค้าสัมพันธ์ (รวมวงจรลูกค้า) | PARTIAL |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| pro/contracts | Pro | สัญญาองค์กรและ SLA | PARTIAL |  |  |
| business/analytics | Business | รายงานและวิเคราะห์ | PARTIAL |  | สูตรจาก API แสดงเป็นไทยเฉพาะการแสดงผล |
| business/quality | Business | คุณภาพบริการและ SLA | PARTIAL |  |  |
| business/after-sales | Business | หลังการขาย (รับประกัน) | PARTIAL |  |  |
| business/subscription | Business | แพ็กเกจและบิล | PARTIAL |  | ไม่มีการเก็บเงินจริง |
| network/network | Network | เครือข่ายผู้ให้บริการและแลกเปลี่ยนงาน | PARTIAL |  | สวิตช์เครือข่ายเปิดเฉพาะฐาน UAT ส่วนโค้ดค่าเริ่มต้นคือปิด |
| business/settings | Business | ตั้งค่ากิจการ | PARTIAL |  |  |
| business/automation | Business | งานอัตโนมัติและแจ้งเตือนงานค้าง | PARTIAL |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| partner/jobs | Partner | งานของช่าง | COMPLETE | M08: technician hint explains staff-recorded arrival for customers without the app (technician cannot record it) |  |
| partner/calendar | Partner | ปฏิทินช่าง | COMPLETE |  |  |
| partner/offers | Flash Job | งานด่วนที่เสนอ (Flash Job) | PARTIAL |  | การรับงานด่วนจริงต้องทำในวันที่ของงาน |
| partner/leave | Partner | การลา | COMPLETE |  |  |
| partner/notifications | Partner | การแจ้งเตือนของช่าง | DESIGN SYSTEM ONLY |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| marketplace/home | Customer App | หน้าหลักลูกค้า | COMPLETE |  |  |
| marketplace/provider | Customer App | โปรไฟล์ร้านของลูกค้า | COMPLETE |  |  |
| marketplace/bookings | Customer App | การจองของฉัน | COMPLETE |  |  |
| marketplace/after-sales | Customer App | หลังการขาย | PARTIAL |  |  |
| marketplace/documents | Customer App | เอกสารของฉัน | COMPLETE |  |  |
| business/integrations | Business | การเชื่อมต่อภายนอก | DESIGN SYSTEM ONLY |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| business/storefront | Business | แบรนด์ หน้าร้านออนไลน์ และโดเมน | PARTIAL |  | โดเมนของตัวเองยังไม่เปิดใช้ |
| business/claims | Business | เคลมของกิจการ | DESIGN SYSTEM ONLY |  |  |
| business/notifications | Business | การแจ้งเตือน | DESIGN SYSTEM ONLY |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| pro/corporate | Pro | พอร์ทัลผู้แทนองค์กร | DESIGN SYSTEM ONLY |  |  |
| partner/workforce-own | Partner | ทักษะของตัวเอง | DESIGN SYSTEM ONLY |  |  |
| partner/inventory | Partner | คลังรถช่าง | DESIGN SYSTEM ONLY |  |  |
| partner/profile | Partner | โปรไฟล์ช่าง | COMPLETE |  |  |
| partner/home | Partner | หน้าหลักช่าง | COMPLETE |  |  |
| marketplace/locations | Customer App | ข้อมูลและสถานที่ | DESIGN SYSTEM ONLY | M08: customer service history card and per-equipment history (own data only); customer-history-*.png, asset-history-customer-*.png |  |
| marketplace/claims | Customer App | เคลมของลูกค้า | DESIGN SYSTEM ONLY |  |  |
| marketplace/notifications | Customer App | การแจ้งเตือนของลูกค้า | DESIGN SYSTEM ONLY |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| public/join | Onboarding | หน้าแนะนำและลงทะเบียนล่วงหน้า (/join.html) | DESIGN SYSTEM ONLY |  | เป็นงานของ agent เว็บไซต์ (ไม่ได้ออกแบบใหม่ที่นี่) และการเก็บรายชื่อปิดอยู่ |
| public/track | Public Tracking | ติดตามงานสาธารณะ | DESIGN SYSTEM ONLY |  |  |
| public/portal | Public Tracking | พอร์ทัลผู้แทนองค์กร (/portal.html) | DESIGN SYSTEM ONLY |  |  |
| platform/login | Platform Admin | เข้าสู่ระบบแพลตฟอร์ม | PARTIAL |  |  |
| business-mobile/finance | Pay | การเงินและเอกสาร (รวมแท็บค่าตอบแทนช่าง) (มือถือ) | PARTIAL | M08: same payee fix on phones | ไม่มีการรับชำระออนไลน์จริง ไม่มี escrow |
| business-mobile/inventory | Inventory | คลังและจัดซื้อ (รวมการคืนวัสดุจากงาน) (มือถือ) | PARTIAL |  |  |
| business-mobile/branches | Business | สาขาและกำลังคน (มือถือ) | PARTIAL |  | ฟอร์มภายในแท็บยังเป็นคอมโพเนนต์รุ่นก่อน |
| business-mobile/network | Network | เครือข่ายผู้ให้บริการและแลกเปลี่ยนงาน (มือถือ) | PARTIAL |  | สวิตช์เครือข่ายเปิดเฉพาะฐาน UAT ส่วนโค้ดค่าเริ่มต้นคือปิด |
| business-mobile/growth | Growth | การเติบโตและลูกค้าสัมพันธ์ (รวมวงจรลูกค้า) (มือถือ) | PARTIAL |  | ช่องทางส่งภายนอกยังไม่เปิดใช้ ไม่มีการส่งจริง |
| business-mobile/contracts | Pro | สัญญาองค์กรและ SLA (มือถือ) | PARTIAL |  |  |
| business-mobile/catalog | Business | บริการและราคา (มือถือ) | COMPLETE |  |  |
| business-mobile/settings | Business | ตั้งค่ากิจการ (มือถือ) | PARTIAL |  |  |
| business-mobile/customers | Business | ลูกค้าและสถานที่ (รวมนำเข้ารายชื่อ) (มือถือ) | COMPLETE | M08: same equipment history on phones; asset-history-staff-phone.png |  |
| business-mobile/analytics | Business | รายงานและวิเคราะห์ (มือถือ) | PARTIAL |  | สูตรจาก API แสดงเป็นไทยเฉพาะการแสดงผล |
| platform/analytics | Platform Admin | ภาพรวมแพลตฟอร์ม | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/health | Platform Admin | สุขภาพระบบ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/tenants | Platform Admin | กิจการ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/plans | Platform Admin | แพ็กเกจ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/planreq | Platform Admin | คำขอเปลี่ยนแพ็กเกจ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/billing | Platform Admin | บิลแพลตฟอร์ม | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/providers | Platform Admin | ผู้ให้บริการเครือข่าย | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/moderation | Platform Admin | ตรวจสอบโปรไฟล์ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/managed | Platform Admin | บริการที่ FindFix ดูแล | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/netclaims | Platform Admin | เคลมเครือข่าย | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/waitlist | Platform Admin | รายชื่อรอ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/founding | Platform Admin | Founding | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/policies | Platform Admin | นโยบาย | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/settings | Platform Admin | ตั้งค่าและสวิตช์ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/privacy | Platform Admin | ความเป็นส่วนตัว | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/audit | Platform Admin | บันทึกตรวจสอบ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/worker | Platform Admin | แจ้งเตือนงานค้างรายกิจการ | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |
| platform/integrations | Platform Admin | การเชื่อมต่อภายนอก (แพลตฟอร์ม) | PARTIAL |  | โครงเมนูออกแบบใหม่ เนื้อหาภายในแผงเป็นคอมโพเนนต์ design system |

## D. End-to-end verification
`test/integration/m08-lifecycle.test.js` runs one continuous synthetic workflow: tenant registration → configuration (booking controls, finance identity, branch, priced per-unit service, warranty policy, recurrence, team) → booking by phone, with concurrency → dispatch → technician execution → staff-recorded arrival → evidence → completion → staff-recorded acceptance (warranty and schedule) → invoice, payment, receipt and PDF → job cost, compensation and profit identity → warranty request (state machine) → repeat booking linked to the original → customer and equipment history. It also covers an app customer who confirms in the app, where staff are refused (`CUSTOMER_APP_ACTION_REQUIRED`). Role refusals are checked at every step. Another tenant gets 404 on the job, the documents, the customer history and the asset history.

The browser journey `scripts/browser-m08-test.js` runs on a real browser at desktop 1440×900 and phone 390×844. Every dialog is checked by the accessibility audit, and any page error fails the run. Screenshots are in `docs/evidence/m08/`.

Audit tool correction: `scripts/lib/browser-audit.js` required focus inside every open dialog. With stacked native modal dialogs that is impossible: the lower dialog is inert. It now requires focus inside the top-most dialog, and still requires a heading in every open dialog.

## Results
| Suite | Command (Node 22, `--env-file=.env`, free PORT/APP_ORIGIN) | Result |
|---|---|---|
| Unit | `node --test test/*.test.js` | PASS 37/37 |
| Integration (all) | `node scripts/test-integration.js` (integration then isolated) | PASS 366/366 integration, PASS 29/29 isolated |
| M08 core remediation | `scripts/test-files.js test/integration/m08-core-remediation.test.js` | PASS. It FAILS on 9f46f12 (null row → 500): this is the before evidence. |
| M08 staging and cookies | `scripts/test-files.js test/isolated/m08-staging.test.js` | PASS 2/2 |
| M08 lifecycle | `scripts/test-files.js test/integration/m08-lifecycle.test.js` | PASS 8/8 |
| Rollback 057 → 020 and re-apply | inside the integration suite (`rollback.test.js`) | PASS |
| Browser journeys | `node scripts/browser-{acc001,m05,m06,m08}-test.js` | PASS acc001, m05 (34 audits, 0 issues), m06 (14 audits incl. contrast, 0 issues), m08 (desktop + phone) |
| UAT seed on `findfix_uat_m08` | `uat:setup` + `uat:seed` | PASS, no gaps |
| Other browser journeys (m02, m03, m04, m07, mp001, mp003, r3, ui001, scheduling) | | NOT RUN in M08 (unaffected screens; last PASS at rc-001) |

## Founder UAT entry points
This is a separate synthetic preview of the M08 code. The existing UAT preview (`findfix_uat`, ports 3285 and 3290) is unchanged and still runs rc-001 code.
- Setup, run once: `UAT_DB_NAME=findfix_uat_m08 npm run uat:setup`, then `UAT_DB_NAME=findfix_uat_m08 UAT_SEED_PORT=3305 npm run uat:seed`. The seed refuses a database that is not empty.
- Start: `UAT_DB_NAME=findfix_uat_m08 UAT_APP_PORT=3306 UAT_CENTER_PORT=3307 npm run uat:start`.
- Acceptance center: http://127.0.0.1:3307/ (accounts, gallery, scenarios). Application: http://127.0.0.1:3306/. Both are loopback only.
- New scenarios 17–19:
  - walk-in confirmation, logged in as `uat-dispatcher@example.test`. The customers คุณวิชัย and คุณมาลี (ลูกค้าหน้าร้าน) have jobs today: one on the way, one submitted, one already accepted.
  - equipment and customer history, logged in as the dispatcher or `uat-customer1@example.test`.
  - accountant payees, logged in as `uat-accountant@example.test`.
- Seed result: tenants 4, jobs 21, documents 17, warranties 6. No seed gaps.

## Remaining blockers and open items
- Independent review is required for: the staging mode and the cookie change; migration 057 and the staff-recorded confirmation rule; the CRM import concurrency. It is also still required for SEC-001, the V3 login, MP-002/003 and M01–M07.
- Founder decisions: staging exposure (STAGING_READINESS §B); `COMPLETED_UNCONFIRMED` notice and deadline wording; whether staff-recorded confirmation should also be allowed for customers who have the app (currently refused by design).
- Not run: real devices, screen reader, remote CI, staging on a real TLS proxy, POSIX host.
- Gated and unchanged: payments and PSP, prepaid and escrow, external message delivery, real OTP, social sign-in, Marketplace and network switches, N0 (under independent review, not touched).
