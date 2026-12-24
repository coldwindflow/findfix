# Release gates
See docs/BLUEPRINT/V3_OVERLAY/04_RELEASE_SECURITY_AND_GATES.md and applicable V2 legal/security gates. All unverified. No production authorization.

M01-LOCAL | AUTHORIZED 2026-11-26 by Founder in current conversation | Local Milestone 01 phases A–G, synthetic data, local tests and checkpoint commits; see DECISIONS.md. Per-task approval not required. This replaces the local implementation block only. G0/G1 business validation remains UNVERIFIED; G2/G3, external pilots, production, real data, billing/PSP/custody remain NOT AUTHORIZED. Security, tenant isolation, calendar concurrency and migration changes require independent review before acceptance.

M01-VERIFY | LOCAL EVIDENCE RECORDED, ACCEPTANCE PENDING | Unit, real PostgreSQL/API, credential-misuse/isolation/concurrency, migration/restore and browser workflows executed; see TEST_EVIDENCE.md. Independent reviewer signoff NOT RUN. Full CWF parity reconciliation incomplete. Remote CI NOT RUN. These local results do not satisfy or waive G0/G1 business, legal, identity, PSP, external-pilot or production gates.

M01-VERIFY update 2026-11-26 | Local unit 5/5, PostgreSQL/API 20/20, migration/restore and both browser workflows PASS. Independent review pending. Historical CWF coverage and remaining differences are mapped in docs/FF004_REGRESSION_MAP.md. Production and business gates unchanged.

M01-LOCAL delivery 2026-11-27 | Local verification PASS. Founder designated Claude Code for later independent review. Final acceptance PENDING. G0/G1 business validation UNVERIFIED and production remains unauthorized.


DOC-002 V3.4 (2026-11-27): overlay 04 now carries T13–T35. T13–T35 are NOT RUN; documentation acceptance is not feature acceptance. Tenant transactional/retention gates and platform campaign/CDP activation gates are separate. Real customer data, projection, messaging channels and campaigns need privacy/legal/channel approval and actual delivery evidence. Existing T01–T12 wording is unchanged, and the V2 security/legal/PSP gates and M01 local authorization stay as recorded above.


M02 (2026-11-28): local build and synthetic verification only. Gates still closed: independent review of migrations 020-026; legal/PDPA review (consent, retention, messaging basis); accounting/legal review of tax documents; provider contracts and credentials for any external channel; PSP/custody (not started); production deployment; real customer data. NOT RUN: remote CI, T13-T35, real-device mobile testing. Public tracking and notification privacy need focused independent review before any pilot use.

M03 (2026-11-28): local build and synthetic verification only. Gates still closed: independent review of migrations 027-031 and the platform/entitlement, storefront, inventory and financial areas listed in TASKS.md; accounting/legal review before tax-document issuance; PDPA/legal review of reminder classification and consent; provider contracts and credentials for any external channel; PSP/custody (none built); subscription pricing and trial/grace policy (unconfigured by design); custom-domain activation; remote CI; real-device mobile; production deployment and a backup/restore rehearsal on production-like infrastructure. No production authorization.

M04 (2026-11-29): local build and synthetic verification only. Gates still closed: independent review of migrations 032-042 and the areas listed in TASKS.md; activation of Marketplace, Managed Service, Job Exchange (separate Founder/legal/commercial/PSP approval); real provider verification process; PDPA/legal review of purposes, notices, consent wording, identity linking, erasure and any projection; contract and liability wording review; claims remedy settlement and any real refund or compensation (finance/PSP approval); channel provider contracts for messaging; payment/escrow/custody (none built); commission and fee policies (none exist); tax-document go-live review; remote CI; real-device mobile; load/penetration testing; production deployment and restore rehearsal. No production authorization.

DOC-003 V3.5 (2026-11-29): N0 (prelaunch), N1 (public network) and N2 (free tools) are defined in overlay 04 and are distinct from G0-G3 (paid SaaS) and from transactional-marketplace gates; all NOT RUN, none approved. T36-T41 NOT RUN. Public directory activation does not authorize marketplace transactions. Real billing, real waitlist collection, public activation, pricing and production remain NOT AUTHORIZED. Existing M01-M05 local authorizations are unchanged.

M05 (2026-11-29): local build and synthetic verification only. Gates still closed: independent review of migrations 043-047 and the areas listed in DECISIONS.md; PDPA/legal/channel approval for any real message or promotion; provider contracts, credentials and a real verification process; reward/commission/partner economics; approval of any real CWF migration and confirmation of the CWF export shape; production deployment, topology, TLS, secrets and off-host backups; remote CI (configured in .github/workflows/local-milestone.yml, NOT RUN); colour-contrast, screen-reader and real-device testing (NOT RUN); production capacity claims (none made). M01-M04 acceptance remains pending. T13-T41 and N0-N2 are NOT formally accepted.

M06 (2026-11-29): local build and synthetic verification only. N0 (prelaunch), N1 (public network) and N2 (free tools) remain NOT RUN as formal gates: M06 provides local evidence for T36-T41 but no gate is accepted or approved. Still closed: independent review of migrations 048-051 and the areas in DECISIONS.md; Founder-approved privacy notices, legal basis, retention and anti-spam policy before ANY real waitlist collection; moderation/verification policy before the public directory; approved prices, quotas, fees, promotions and consent wording before policy governance is used; accounting/PSP/consent requirements before real billing; G0-G3 for paid SaaS and the separate transactional-marketplace gates (public directory activation does not authorize marketplace transactions); production deployment; remote CI; real-device mobile and screen-reader testing. DOC-003-R1 is blocked on the missing V3.5 kit archive.

M07 readiness matrices (2026-11-29). Legend: IMPL = implemented locally; LOCAL = local synthetic tests passed; INDEP = independently verified; GATE = formal gate accepted; FOUNDER = Founder authorization for activation; PROD = production activated. For every row below INDEP, GATE, FOUNDER and PROD are NO; no approval is invented.
| Track | IMPL | LOCAL | Blocking items before activation |
|---|---|---|---|
| N0 pre-launch (landing, waitlist, Founding application, attribution, manage/export/withdraw/delete, kill switch) | yes | yes | independent security/privacy review of the public waitlist surface (048, server/acquisition.js, join.html); Founder-approved notice texts, legal basis, retention period and anti-spam limits; a WAITLIST_ADMIN holder; hosting, TLS, secrets, alert destinations and an off-host backup target proven by a recovery drill; real-device UAT; screen-reader pass; website design approval; the owner sets waitlist_collection_active in an approved environment. Does NOT depend on N1, N2, paid SaaS or the marketplace. |
| N1 public network (verified directory, moderated profiles and images, reports, takedown) | yes | yes | moderation and verification policy, image policy, fair-exposure choice, independent review of the 051/052 definers and image serving, owner sets public_directory_active. A public directory does not authorize marketplace transactions. |
| N2 free tools (free plan, OWN on the shared calendar, independent provider, upgrade preserves history) | yes | yes | Founder-defined free-plan contents and quotas (a missing quota is denied; "UNLIMITED" must be stated), upgrade/downgrade/grace wording, real-device UAT. |
| G0-G3 paid SaaS | partial (manual billing only) | yes (manual) | prices, tax-document go-live review, PSP/accounting approval and sandbox reconciliation (T40 incomplete), real_billing_enabled, independent review of 028/031/049/052, restore rehearsal in the target environment. |
| Transactional marketplace (awards, managed, job exchange, escrow/custody) | partial (local, inactive) | yes (synthetic) | legal/PSP/contract/labor/consumer approvals, KYC process, network_active, dispatch/award/exchange load tests (NOT RUN), independent review of 037-042; no escrow or custody exists. |
Common blockers: independent review of M01-M07 (none performed), remote CI, production deployment and topology, penetration test, real-device and screen-reader testing, off-host/PITR recovery proof. M07 makes no production-readiness claim.

## SEC-001 release disposition, 2026-11-30

This entry updates the checkpoint-era matrices above. The independent M01–M04 review withheld acceptance. Codex subsequently implemented remediation and reviewed M05–M07 on the combined descendant. Claude Code or another separate reviewer must verify the resulting changes. DOC-003-R1 has been reconciled against the supplied archive. Local dispatch, provider-award and exchange races now have measurements.

| Gate | Status | Still required |
|---|---|---|
| N0 prelaunch | CLOSED | Security retest, Founder privacy/legal basis, minimal fields, retention/deletion, anti-spam, marketing notice, scope/budget and approved contact-verification provider. |
| N1 public network | CLOSED | Independent projection and moderation retest, identity/verification process, image and exposure rules, area readiness. |
| N2 free tools | CLOSED | Free capability and quota decisions, terms, security/calendar sign-off, physical-device UAT and target restore. |
| G0–G3 paid SaaS | CLOSED | Paid validation, prices, quotas, tax/accounting, consent, real PSP sandbox reconciliation at T40 and required operational approvals. |
| Transactional marketplace | CLOSED | Network/security retest, fulfillment, dispute, contract, labor, privacy and PSP approvals. |

Remote CI, off-host restore, PITR, real-device and screen-reader validation remain unverified. The local synthetic evidence does not activate any external channel. Detailed evidence and reviewer handoff are in [SEC001_REMEDIATION.md](docs/SEC001_REMEDIATION.md).

## Public Beta (browse-only) on the Founder's server, 2026-12-05 (FINDFIX-SERVER-DEPLOYMENT-001)
Deployed SHA `5c0db539f5646cfb0599f4d359c3388cba5ac901` (HQ accepted) at https://app.findfix.net. Founder directive: the public may open FindFix without a Cloudflare login.

| Gate | Status | Still required |
|---|---|---|
| Public viewing (pages, FindFix login) | OPEN | - |
| Public self-service sign-up and data entry | CLOSED (`PUBLIC_SIGNUP_NOT_OPEN`, enforced in the backend) | Founder approval of real personal-data collection: PDPA privacy notice and consent text, retention/deletion, approved storage policy value, e-mail verification at sign-up (provider), off-server backup, independent security review of the public exposure. |
| Trial businesses (operator-provisioned, example.test) | OPEN, synthetic only | Beta guard is a risk-reduction measure: names, addresses and photo content are not machine-classified. |
| Real billing, payment collection, marketplace transactions, public network, SMS/LINE | CLOSED | Unchanged from the gates above. |
| Public production (`NODE_ENV=production`) | CLOSED (refused by `server/config.js`) | All gates above. |
| N0 pre-registration | CLOSED, not installed | Its own gate (above). |
| Off-server disaster recovery | NOT MET | Backups are on a second disk of the same physical host (`/backup/findfix-core-uat`). |

Known external issue, not part of this task: the Cloudflare tunnel `n8n-cwf` is reported down (existing CWF infrastructure); recorded only, not modified.

FF-EXEC-V5 — routine release process amended: remove repeated HQ/AI Browser review rounds; Claude owns build, targeted automated verification, applicable independent high-risk review, deploy/recovery, Founder post-deploy product UAT. All actual security/legal/data/money/migration gates retained. Do not mark prior NOT RUN/PENDING as passed. Public Beta synthetic mode only unless explicitly authorized real-data activation. Target verified: app.findfix.net = FindFix Core Public Beta (findfix-core-uat on the Founder server, database findfix_staging_beta, synthetic-only guard), deployed release 9a2d305 at merge time; existing runbooks (docs/SYS02_DEPLOY_RECOVERY.md, docs/OPERATIONS_RUNBOOK.md) and verified rollback remain authoritative.

## FF-V5-03 / migration 067 (2026-12-10)
Additive; deploy with the SYS02 write-freeze pattern (tunnel and app stopped, verified backup with disposable-restore verification, only 067 applied, grant-app, local smoke with the tunnel stopped, data counts unchanged, CWF/AEON snapshot unchanged). Rollback before external traffic: 067 down script (refuses when 067 data exists) + previous release; after traffic: fix forward or restore only with Founder approval. PX (FF-V2-PX-001) is NOT part of this release.
## FF-V2-PX-001 (2026-12-09)
Live deploy of the PX candidate requires the Founder's approval of the product experience (directive R2 §14); then the code-only deploy pattern applies (no migration). No campaign is configured on the live Beta by this task.

## FF-V5-03-R-SERIES-RELEASE-001 (2026-12-11)

HQ accepted `5345fb7143559c05a05c8f3bd8fd132d7abc4f4f` for the scoped Controlled Synthetic Public Beta deployment. CI 48781754412 succeeded. Write freeze, backup, isolated restore, migration rehearsal, live migration 070, Release API, worker health, protected-service comparison and targeted public smoke passed. Public self-service signup remains closed and real billing remains disabled. Marketplace Batch Booking and Single-price Multi-day Project Billing remain open.

## FF-V5-03-R-MP-SERIES-RELEASE-001 (2026-12-12 ICT)

HQ approved `42b51b40243636cde9b2443eb1bce84de65f272e` with successful CI 48797123948. The frozen-write backup, isolated restore and 070-to-071 rehearsal passed before the live migration. Public release, existing-profile worker takeover, Marketplace batch smoke, readiness, and CWF and AEON comparisons passed. Public signup remains closed and the synthetic-data and billing gates remain in force. Migration 071 blocks its down migration after any Marketplace series exists. Use incident backup and forward recovery after public traffic resumes.

## FF-V5-05-BUSINESS-PX-RELEASE-001 (2026-12-12 ICT)

HQ approved code-only release `19b46f82ab87b73aeffe70e0f5a00efbc0f22236` with CI 48900811516. Write freeze, backup integrity, isolated restore, Schema 071 checksums, versioned browser upgrade, public smoke and protected-service comparison passed. Prices, entitlements, fee policies and platform settings matched the pre-cutover backup. Public signup remains closed, the Platform Console remains behind Cloudflare Access, and billing remains disabled. Founder product UAT is pending under the existing synthetic-only gate.

## FF-V5-04-DISPATCH-RELEASE-001 (2026-12-12 ICT)

HQ accepted `7d9e49e232ca232352e5144d44c634a9ab7f5992` in CI 48971277641. The Founder authorized replacing the live UAT release and applying 072. The write freeze, verified restore, isolated migration rehearsal, live migration, release checks, same-profile upgrade and protected-service comparison passed. Public signup is closed, Cloudflare Access protects the Platform Console, and real billing is disabled. Preserve dispatch history and recover forward after traffic has resumed.

FF-V5-04-DISPATCH-LIVE-CLOSE-001 verified all three pending platform-admin cases on 2026-12-13 ICT through the normal Access and FindFix sign-in flow. Fixture cleanup preserved dispatch history and closed the synthetic accounts and open work. The Live SHA, schema and Controlled Synthetic Beta gates remain in force. See TEST_EVIDENCE.md.

## FF-V5-05 / FF-V5-06 — Business workflows (2026-12-16 ICT)

CI 49661752750 passed 45/45 steps. Scoped independent reviews passed. Founder authorized only the dedicated FindFix HTTP/2 tunnel and `bb02922bb67c9d408ca1b0f9b817db0e6a6d0b68` with 074–076 for Controlled Synthetic Beta after public recovery.

The 05:37 ICT public failure (HTTP 530 / 1033) is resolved. Confirmed external health and previous release `ce30a9b` before deployment. Four HTTP/2 connections ready. No change to shared services or Platform Access.

DEPLOYED on 2026-12-16 ICT. Frozen 073 backup and disposable restore matched 197 tables. Rehearsal, 074 → 075 → 076, data and credit authorization comparisons, public SHA, session, service worker and selected Live journeys passed. New payroll and project history exists. Recover forward only. Access-dependent checks completed by 23 December. See the final section for the remaining checkout defect, UAT and launch gates.

074 introduces compensation bases and branch policies. 075 protects one OWN project price. 076 lets the signed notification worker read the current tenant's subscription and associated plan. Rehearsal on local synthetic records cannot replace a frozen server restore. Reverse only before incompatible writes and with verified safeguards. After new payroll or project history, preserve records and recover forward. Do not roll back code alone.

## FF-V5-05-TOOLKIT-RELEASE-001 (2026-12-15 ICT)

Founder authorized Codex to deploy `ce30a9b39b5d1947915b12ffc840b230510a4dfd` only, combining the reviewed Beta Guard fix and Dashboard calculator. Controlled Synthetic Beta released on Schema 073. Write freeze, verified backup and restore, protected history comparison, upgrade and live smoke passed. Prior `55b5e03` retained on the same schema. No commercial activation, public signup, real billing, real top-up or synthetic pilot. This approval excludes later releases.

## FF-V5-04-CREDIT-RELEASE-001 (2026-12-15 ICT)

HQ accepted `55b5e031e1fa6820750364a9643b7ce0089a35c3` and the Founder authorized Codex to deploy only this release and Migration 073 to Controlled Synthetic Beta. Both the frozen 072 restore and post-cleanup 073 restore passed. The synthetic pilot ended with zero active authorizations. Keep real funding, billing, signup and synthetic writes off. Preserve credit history and recover forward with Schema 073. Before reopening after restore, verify ledger reconciliation, revocations, runtime denial and the authorization table fingerprints in TEST_EVIDENCE.md. No code-only or destructive rollback. The single-booking guard limitation remains open.

## FF-V5-06 — ชุดตัดสินใจก่อนเปิดบริการ · 23 ธันวาคม 2569

**สถานะ** Founder อนุมัติเฉพาะ Controlled Synthetic Beta ติดตั้ง `ca52f0beeb892843fc37a65d383773a19afb179a` ต่อจาก `cb688c1` เมื่อ 23 ธ.ค. 2569 บน Schema 076 ไม่มี Migration ปิดงานวิศวกรรม FF-V5-06 ตามเกณฑ์ก่อนและหลังร้านยืนยันแล้ว เริ่ม Founder Product UAT โดยยังไม่อนุมัติ Early Access

| จังหวะตัดสินใจ | เรื่องที่ Founder ต้องยืนยัน | ระหว่างรอ |
|---|---|---|
| ระหว่าง Founder UAT | ตรวจการใช้งานตามบทบาทใน HANDOFF.md และรวบรวมผลรอบเดียว | UAT-01 การยกเลิกหลังยืนยันยังแสดงว่านัดอยู่ ต้องแก้และตรวจรับก่อน Early Access |
| ก่อนรับข้อมูลจริง | ขอบเขตผู้สมัคร นโยบายข้อมูลส่วนบุคคล ข้อความแจ้งและความยินยอม ระยะเก็บและการลบ ผู้ให้บริการ OTP และปลายทางสำรองข้อมูลนอกเครื่องที่อนุญาต | ให้ฝ่ายกฎหมายตรวจเอกสาร ฝ่ายวิศวกรรมตรวจสิทธิ์และซ้อมกู้คืนก่อนเปิดสมัคร |
| ก่อนเปิด Free และ Marketplace | โควตางาน พื้นที่เก็บไฟล์และสื่อต่อแพ็กเกจ เกณฑ์ยืนยันผู้ให้บริการ การกลั่นกรองและเผยแพร่รีวิว SLA การจัดการข้อร้องเรียนและเกณฑ์ระงับสิทธิ์ | ใช้เฉพาะข้อมูลสมมติ ไม่เปิด KYC จริง |
| ก่อนเปิดช่องทางสื่อสาร | ผู้ให้บริการและความยินยอมแยกตามวัตถุประสงค์และช่องทาง อีเมล LINE และ SMS | งดส่งออกภายนอก |
| ก่อนขายแพ็กเกจ | ราคา โควตา ช่วงทดลองและโปรโมชัน ขอบเขตเครื่องมือปรับแต่งร้าน สื่อ ส่วนเสริมและ AI รวมสิทธิ์และเพดานค่าใช้จ่าย | แยกการเปิด Paid ออกจาก Free ไม่มีการเปิดสิทธิ์เก็บเงินจริง |
| ก่อนเปิดธุรกรรม | อัตราค่าธรรมเนียมรายแผน เงื่อนไขเครดิตซื้อและส่งเสริมการขาย การกัน หัก ปรับยอด ลำดับใช้ อายุ คืนเครดิตและยอดไม่พอ รวมข้อกำหนดโครงการ Marketplace ผู้ให้บริการชำระเงิน บัญชีและเอกสารภาษี | รอการตรวจด้านกฎหมายและบัญชี คงปิดการเติมและหักเงินจริง โครงการราคาเดียวใช้ได้เฉพาะ OWN |
| ก่อนเปิดบริการ | Founder ตรวจเส้นทางใน HANDOFF.md บนรุ่นที่ผ่าน Gate แล้วตัดสินใจเปิดเฉพาะส่วนที่พร้อม | ยังไม่มีการอนุมัติเปิดเชิงพาณิชย์ |

**ก่อนรับข้อมูลจริง** ยังต้องตรวจความปลอดภัยการสมัครโดยผู้ตรวจอิสระ ทดสอบอุปกรณ์จริง โปรแกรมอ่านหน้าจอ และการทดสอบความปลอดภัยที่ได้รับอนุญาต ซ้อมกู้คืนจากปลายทางนอกเครื่องเมื่อได้รับอนุมัติ การกู้คืน 197 ตารางบนเครื่องเดียวกันเป็นหลักฐานคนละส่วน

ห้ามเปิดรับสมัครจริง ใช้ข้อมูลลูกค้าจริง เรียกเก็บเงินจริง เติมเครดิต เปิด Pilot ส่งข้อความออกภายนอก หรือเปิด Marketplace Project โดยไม่มีการอนุมัติเฉพาะเรื่อง

### FF-ASTRA-FULL-PRODUCT-UPGRADE-001 · HOLD · 24 Dec 2026 ICT

`3ccac4b41a837577626f32de499208c85e588ce8` is for review only. Keep `ca52f0b` / 076 live. Require independent review of signed cancellation, tenant and calendar boundaries, historical repair, and recovery before requesting Founder release approval. 077 SHA-256 `f861811e7fb4f1021b25053dc9dcced511d21ae00e8eae43b2d4bf00540ee75a` uses the migration runner's LF normalization. At release, verify the actual backup and restore, rehearse on that restore and pair 077 with the matching signed writer while traffic and workers are paused. Stop on unresolved evidence or active allocation. Trigger rollback does not reverse repaired history. Preserve writes and follow the recovery runbook. Public signup, real data, billing, top-up and commercial activation remain closed.

### FF-ASTRA-RELEASE-FIX-001 · Independent review passed · 24 Dec 2026 ICT

Use only `0f666904d1f777af66201fc22331d515e1b0702c` with migration 077 SHA-256 `a3da252742063fffe707784d3342036a0691cce342089a8ed5080057af53d80f`. This supersedes the previous 077 checksum above. Independent reviewer `independent_077` accepted the seven-file correction for Controlled Synthetic Beta. 072 remains unchanged. Verify Live ca52f0b / 076, take a fresh backup and rehearse recovery and upgrade on an isolated restore. Pause writes and workers for the paired migration and backend switch. Stop if audit evidence is missing or any affected slot or offer remains active. Down restores the 072 function and removes the single trigger while retaining repaired history. Follow the recovery runbook. Public signup, real data, billing, top-up and commercial activation stay closed.

### FF-ASTRA-FULL-PRODUCT-RELEASE-001 · DONE-DEPLOYED · 24 Dec 2026 ICT

Founder approved only `0f666904d1f777af66201fc22331d515e1b0702c` with 077 for Controlled Synthetic Beta. Frozen backup, verified restore, rehearsal, migration, public smoke and recovery checks passed. See TEST_EVIDENCE.md. No Live rollback. Keep the matched backend and 077 together. Preserve later writes and repaired history in any recovery. Founder Product UAT open. Public signup, real billing, real top-up and commercial activation OFF.
