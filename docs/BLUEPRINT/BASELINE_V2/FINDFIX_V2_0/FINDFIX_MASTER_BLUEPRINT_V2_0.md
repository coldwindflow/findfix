# FINDFIX MASTER BLUEPRINT V2.0

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

วันที่ตัดสินใจ 12 พฤศจิกายน 2569 (Asia/Bangkok) • เจ้าของข้อกำหนด: Architecture Lead • สถานะ: ข้อกำหนดสำหรับวางแผน ยังไม่อนุมัติสร้างหรือเปิดบริการ

## 1. ข้อบังคับและลำดับเอกสาร

DECISION: เอกสารนี้และ ADR Final แทนข้อเสนอทางเทคนิค V1/R1/R2/R3 เมื่อขัดกัน ใช้ข้อกำหนด V2 นี้; ราคา งบ เขต และการเปิดบริการยังต้องผ่าน FND-01–05 ใน [Founder Decisions](FINDFIX_OPEN_DECISIONS_FOR_FOUNDER.md) การเปลี่ยนข้อกำหนดหลังอนุมัติใช้ ADR ใหม่พร้อมผลกระทบ ไม่เปิด debate ทั้งระบบอีก

ป้ายกำกับทั้งชุด: **FACT-DOC** = ข้อความที่พบในเอกสารต้นทาง ไม่ใช่ข้อเท็จจริงตลาด; **VERIFIED-EXTERNAL** = ตรวจเอกสารทางการแล้วตาม [Evidence Pack](FINDFIX_LEGAL_PSP_EVIDENCE_PACK.md); **ASSUMPTION** = ค่าจำลองหรือสิ่งต้องทดลอง; **DECISION** = ข้อกำหนดที่เลือก; **BLOCKER** = หลักฐานยังขาดและ gate ที่ต้องหยุด

DECISION: Marketplace-led fulfillment core, dual-track concierge discovery, optional Provider OS ภายหลัง เป้าหมายแรกคือบริการจบจริงและร้านยอมจ่าย ไม่ใช่ ERP ครบชุดหรือจำนวนผู้สมัคร

## 2. ขอบเขต pilot ที่ใช้วางแผน

ASSUMPTION รอ FND-01: แขวงบางจาก เขตพระโขนง กรุงเทพฯ เขตเดียว ตรวจที่อยู่ตามเขตปกครองด้วยคนก่อน ไม่มีพิกัด polygon ที่อ้างว่าได้รับการรับรอง; ร้านภายนอก 3–5 ร้าน ไม่รวม CWF ในเกณฑ์ความต้องการตลาด

บริการ: ล้างแอร์ผนังบ้านพัก 9,000–24,000 BTU สูงสุด 2 เครื่อง/งาน เข้าถึงปลอดภัย ไม่รับงานไฟฟ้า ติดตั้ง เติมสารทำความเย็น ซ่อม หรือทำงานบนที่สูงที่ต้องอุปกรณ์เฉพาะ แพ็กเกจต้องระบุสิ่งรวม/ไม่รวม/ข้อจำกัด/ราคาสุทธิที่ลูกค้าจะจ่าย ร้านตั้งราคาเอง แพลตฟอร์มไม่บังคับราคาขายร่วมกัน

ลูกค้าจ่ายร้านหลังบริการ ไม่มีเงินล่วงหน้าและไม่มีค่าจองลูกค้าใน pilot ข้อยกเว้นต้องผ่าน FND-04 และบันทึกเงื่อนไขที่อนุมัติก่อนเสนอ ไม่สร้างปุ่ม escrow, wallet, payout หรือข้อความคุ้มครองเงินที่ไม่มีสัญญารองรับ

ASSUMPTION รอ FND-03: ค่าความสำเร็จร้าน 150 บาท/งาน ไม่รวม VAT หากมีหน้าที่เรียกเก็บ ออกบิลรายเดือน due 7 วัน; ไม่ใช่ค่าบริการ 150 บาทที่หักจากเงินลูกค้า รายได้ SaaS ยังไม่ build

## 3. System topology และ runtime

```mermaid
flowchart TD
 U[Customer / Provider / Technician] --> W[Responsive Web]
 W --> A[Modular Monolith API]
 A --> I[Managed Identity]
 A --> P[(Managed PostgreSQL 17)]
 A --> O[Private Object Store]
 P --> K[Worker / Outbox]
 K --> N[LINE / Email]
 K --> B[Own Billing Adapter]
 S[Separate Admin Entry] --> A
 X[External Dispatch Control] --> K
```

DECISION: Next.js/TypeScript แบบ portable container หนึ่ง web service และ worker deployment แยก process แต่ใช้โมดูลเดียวกัน; PostgreSQL 17 managed primary + standby/PITR, pgcrypto และ btree_gist ต้องรองรับ; ไม่มี Redis เป็นแหล่งความจริงของเวลา ไม่มี Kafka/Kubernetes และไม่แยก microservices ใน MVP การจัดซื้อ host เป็น bounded procurement task ต้องผ่าน capability checklist G1 ไม่เปลี่ยน logical architecture

เลือก region ใกล้กรุงเทพฯ ตาม latency/สัญญาประมวลผลข้อมูลที่ผ่าน FND-04 ทดสอบ p95 จากไทยก่อนซื้อจริง ไม่อ้างว่าต้องเก็บข้อมูลในไทยทุกประเภทโดยกฎหมาย Managed auth ต้องมี OIDC, MFA, session revocation, export identities และ webhook audit; หาก vendor ไม่มี feature ให้ไม่ผ่าน procurement gate

สภาพแวดล้อม dev/test/staging/prod แยก DB, bucket, identity client, key, messaging recipient, PSP account/mode ทั้งหมด ไม่มี DB หรือ secret ร่วม CWF Production DB ไม่เปิด public ingress; CI และ runtime ใช้ identity คนละตัว

## 4. Domain boundaries และ ownership

| Domain / schema | Aggregate และผู้มีอำนาจเขียน | อ่านที่อนุญาต / ขอบเขตข้อมูล |
|---|---|---|
| identity | User, verified credential, Session, Membership; identity service | ลูกค้าอ่านตนเอง; org manager อ่าน roster ที่จำเป็น ไม่อ่านตัวตนข้ามร้าน |
| organizations | Organization, ProviderVerification, verification version; verifier | public projection มีสถานะตรวจและวันหมดอายุ ไม่เผยเลขบัตร/เอกสาร |
| catalog | CategoryPolicy, PackageVersion; ร้านเสนอ, platform approve policy | public package เฉพาะ published version; ราคา/เงื่อนไข snapshot ลง order |
| provider_os | PrivateContact, DirectJob, private note; org owner | เฉพาะร้าน; commerce/support/search ไม่มี SELECT ตาราง CRM |
| commerce | Lead, Booking, QuoteVersion, Order, ChangeOrder; scoped command service | ผู้จองและร้านคู่สัญญา; tech อ่านเฉพาะ assignment ที่ยังมีผล |
| resource_calendar | PersonResource, OrgResourceGrant, Allocation | command จองกลาง; requester เห็นเพียง available/unavailable ของผู้เกี่ยวข้อง |
| fulfillment | Visit, Checklist, EvidenceAsset, acceptance | คู่สัญญาและ case reviewer เท่าที่จำเป็น; original immutable |
| trust | Case, Decision, Appeal, ReviewEligibility, Review, RiskSignal | public เฉพาะ approved review; internal risk ไม่ให้ร้านเห็นคู่แข่ง |
| messaging | Thread, Participant, Message, Delivery | เฉพาะ participant; LINE เป็น notification ไม่เป็น state authority |
| finance | FeeAccrual, Invoice, CreditNote, PaymentAllocation, Reconciliation | ร้านอ่านบัญชีตน; finance operator + reviewer; ไม่มี customer service funds |
| platform | Outbox, Inbox, Job, AuditEvent, PolicyVersion | service roles ตามงาน; audit reader อ่าน ไม่แก้ |
| privacy | PurposeRecord, NoticeVersion, Consent, RetentionRule, DeletionRequest | privacy officer; tombstone ไม่เก็บเนื้อหาที่ลบ |
| analytics | Purpose-scoped aggregate snapshot | ไม่มี raw CRM, exact address, phone; group size <10 ไม่เผยแก่ร้าน |

หลัก ownership เป็นการควบคุมสิทธิ์และวัตถุประสงค์ ไม่อ้างกรรมสิทธิ์เหนือข้อมูลบุคคล ร้านเป็น controller ของ CRM ส่วนตัวตามวัตถุประสงค์ที่ตัดสินเอง; FindFix อาจเป็น processor ส่วนนั้นและเป็น controller ของ marketplace/fraud/billing ต้องให้ counsel ยืนยัน purpose matrix ไม่ใช้คำว่า processor ครอบทั้งบริษัท

ทุก tenant table มี org_id NOT NULL; FK ที่สัมพันธ์ในร้านต้องจับคู่ org_id กับ id เพื่อกัน cross-tenant reference; marketplace order มี customer_user_id และ provider_org_id ที่เปลี่ยนร้านไม่ได้หลังยืนยัน ต้อง cancel/rebook อย่างมี audit Identity ใช้ UUID ที่ไม่เดาได้ แต่ UUID ไม่ทดแทน authorization เงินเป็นจำนวนเต็มหน่วยสตางค์ currency THB, เวลาจัดเก็บ UTC แสดง Asia/Bangkok, policy version และ optimistic version บังคับทุก mutable aggregate

ห้าม merge บุคคลจากเบอร์ตรงกันโดยอัตโนมัติ เบอร์รีไซเคิลต้องยืนยันตัวตน/บัญชีเดิมและ recovery process; ค้นรายชื่อลูกค้าเดิมจากเบอร์อย่างเดียวไม่ได้ การลบสมาชิก org ยกเลิกสิทธิ์ org นั้นทันที ไม่จำเป็นต้องลบบัญชี/สมาชิกของร้านอื่น

## 5. Tenant authorization ที่ต้อง implement

1. Backend ตรวจ identity token, session version, active membership แล้วสร้าง actor context ผูก user/org/role/scope/requestId/nonce/expiry กับ transaction และ backend database identity ที่เพิ่งเปิด
2. Context มี HMAC ที่ middleware เชื่อถือได้ลงนาม; key ไม่อยู่ใน business DB credential และไม่ส่ง browser DB helper ตรวจลายเซ็นด้วย pgcrypto อ่าน verification key จาก private relation ที่ runtime อ่านไม่ได้ ตรวจ membership ที่ยัง active และ session version ทุกคำสั่งสำคัญ อายุ context สูงสุด 120 วินาที
3. DB runtime ตั้งค่าบริบทได้ แต่การแก้ org_id/GUC อย่างเดียวไม่มีลายเซ็นที่ถูกต้องจึง fail closed ใช้ transaction-local context; pool reset และ rollback เมื่อ error ห้าม context ค้างข้าม request
4. Runtime ไม่เป็น table owner, ไม่ BYPASSRLS, ไม่มี CREATE/TRUNCATE/role management; tenant tables ENABLE และ FORCE RLS โดย role migration แยก ไม่ใช้ใน app
5. View ใช้ security_invoker และ underlying least privileges; ถ้า commerce ไม่มีสิทธิ์อ่าน CRM ก็ไม่สร้าง view เพื่อทะลุข้อจำกัด ใช้ public allowlisted projection ที่มีข้อมูลจากความยินยอมเผยแพร่ของร้าน
6. อนุญาต SECURITY DEFINER เฉพาะ narrow helper ตรวจ context/จอง calendar/อ่าน secretภายใน ตรวจ arguments, fixed search_path, ไม่มี dynamic SQL, revoke public execute, owner role login ไม่ได้ ทุก helper อยู่ใน security review list
7. ระบบนี้กัน credential/SQL misuse ภายใต้ runtime role ที่ไม่ถือ signing key ไม่ได้กัน full application compromise หรือ superuser ต้องมี secret isolation, query restrictions, audit และ DB access monitoring ประกอบ

Worker รับ event ID ไม่เชื่อ actor ที่แนบจาก client; โหลด policy + object ownership ใหม่ ใช้ service context จำกัด job type/org/object scope ห้าม universal all-tenant worker role Support ไม่มี switch-tenant แบบไม่มีเหตุผล ใช้ case-scoped time-limited grant สูงสุด 30 นาที approval และ audit ผู้ใช้ทุก role รวม admin ต้องผ่าน object authorization

## 6. Resource calendar: แหล่งความจริงเดียว

Allocation มี resource_person_id, organization_id, source_kind, source_id, starts_at, service_end_at, busy_end_at, status, hold_expires_at, version. PersonResource แทนช่างคนจริงหนึ่งคนทั่วระบบ เชื่อมหลาย org ด้วย verified identity ไม่ให้ร้านสร้าง person ซ้ำเพื่อ bypass; pending identity ต้อง review ก่อนเปิดรับงานข้ามร้าน ทุกคนในทีมถูก allocate ไม่ใช่จองแค่ team label

DECISION: GiST exclusion บน resource_person_id และช่วง tstzrange `[starts_at,busy_end_at)` สำหรับ HELD/CONFIRMED/IN_PROGRESS/BUFFER; constraint ไม่ใช้ now() ใน predicate เวลาหมด hold ต้องเปลี่ยน status ภายใต้ lock จริง ใช้ sweeper ทุกนาทีและ lazy expiry ใน command การตายของ sweeper ทำให้ capacity ค้างชั่วคราว ไม่ทำให้ double booking

ASSUMPTION: hold 10 นาที, งานเครื่องแรก 90 นาที +เครื่องสอง 60 นาที, trailing travel buffer 30 นาที (ด้านเดียว), เปิด 09:00–17:00 รวม buffer; ร้านบอกข้ามเขตหรือเดินทางนานให้ manual unavailable ไม่ใช้ buffer30อย่างมั่นใจทั่วกรุงเทพฯ

จอง: lock resource IDs เรียงลำดับคงที่ → expire eligible holds → validate policy/version/roster → insert allocation ทั้งทีม → booking/order/outbox commit transaction เดียว Constraint conflict คืน 409 พร้อมให้เลือกเวลาใหม่ ไม่ส่งข้อความยืนยันก่อน commit

Reschedule: proposal ไม่ปล่อยเวลาจริงเดิม ลูกค้ายอมรับ version ใหม่แล้วทำ transaction release old + acquire new + update booking; ถ้า conflict rollback ทั้งหมด oldslot ยังอยู่ เสนอเวลาใหม่มีอายุ 24 ชม. ไม่มีสิทธิ์ยึด capacity ใหม่ตลอด24ชม. ขั้นยืนยันอาจพบเวลาไม่ว่างและต้องเลือกใหม่

Overrun: technician แจ้งก่อนปลายเวลา Ops ขยาย slot ภายใต้ constraint หากชนงานถัดไปเปิด schedule-conflict case ติดต่อผู้เกี่ยวข้องและ assign resource ใหม่/เลื่อนโดยความยินยอม ห้าม bypass constraint เพื่อทำ dashboard ดูดี

Private DirectJob ใช้ calendar command เดียวกัน synchronous งาน Marketplace กับงานส่วนตัวไม่ส่ง async projection มาตัดสิน capacity งานส่วนตัวเผยเพียง busy bit ไม่มีชื่อลูกค้า/ราคา/สถานที่ข้ามร้าน

## 7. State machines และ command contract

ทุก command ต้องมี authenticated actor, target ID, expected_version, idempotency_key, payload_hash, policy_version. Key scope = actor + operation + object, retention 30 วัน; same key/same payload คืนผลเดิม; same key/different payload 409; business unique constraint ยังป้องกันซ้ำหลัง key หมดอายุ Audit append-only เก็บ actor/action/object/version/reason/request correlation และ hash ของ evidence ไม่เก็บ token/ข้อมูลบัตร

ตารางด้านล่างใช้ **A** = immutable audit+transactional outbox ทุก transition, **K** = key ตาม command contract. Side effects ภายนอก worker ทำหลัง commit และ deduplicate ไม่ rollbackธุรกิจเพราะ LINE ล่ม

### 7.1 Booking

```mermaid
stateDiagram-v2
 [*] --> REQUESTED
 REQUESTED --> HELD: provider offers slot
 HELD --> CONFIRMED: customer accepts quote
 HELD --> EXPIRED: hold expires
 REQUESTED --> CANCELLED
 CONFIRMED --> COMPLETED: service evidence submitted
 HELD --> CANCELLED: authorized cancellation
 CONFIRMED --> CANCELLED: no-show or aborted visit
 ```

| Command / actor | Preconditions | Key / side effects | Failure / recovery / audit |
|---|---|---|---|
| request / customer | in-zone, published package, verified contact, rate limit | K; REQUESTED, no reserved capacity; A | validation 422; retry same key |
| offer / provider dispatcher | active member, valid quote, all resources free | K; HELD allocation 10min; A | conflict409, no partial allocation |
| confirm / customer | matching quote/version, hold live under lock | K; CONFIRMED + Order CONFIRMED + allocation CONFIRMED; A | expired410; late worker cannot resurrect |
| expire / system | HELD and expires_at <= DB time under lock | booking+holdversion; release; A | retry safe; hold stale conservatively blocks |
| reschedule / both | accepted proposed version, not completed | K; atomic calendar swap; A | rollback restores oldslot |
| cancel / participant/support | policy-specific deadline/reason; after arrival use case | K; cancel/release, no fee by default; A | falsecancel afterservice flagged review; not erase order |
| complete / fulfillment service | order enters COMPLETION_SUBMITTED | order+serviceversion; Booking COMPLETED, allocation BUFFER until protected busy_end_at; A | case/payment status unchanged; ห้ามปล่อย travel buffer ตอนกดจบงาน |

### 7.2 Service order

```mermaid
stateDiagram-v2
 [*] --> CONFIRMED
 CONFIRMED --> EN_ROUTE
 EN_ROUTE --> IN_PROGRESS
 IN_PROGRESS --> PAUSED: safety or access issue
 PAUSED --> IN_PROGRESS: safe resume approved
 PAUSED --> ABORTED: visit cannot continue
 IN_PROGRESS --> COMPLETION_SUBMITTED
 COMPLETION_SUBMITTED --> ACCEPTED
 COMPLETED_UNCONFIRMED --> ACCEPTED: later customer acceptance
 COMPLETION_SUBMITTED --> COMPLETED_UNCONFIRMED
 CONFIRMED --> CANCELLED
 EN_ROUTE --> CANCELLED
 CONFIRMED --> NO_SHOW
 EN_ROUTE --> NO_SHOW
```

| Transition / actor | Preconditions | Key / effects | Recovery / audit |
|---|---|---|---|
| en_route / assigned tech | grant active; scheduled date; no suspension for safety | K; notify minimal ETA; A | no automaticarrival from GPS alone |
| start / tech | scope/quote accepted; arrival evidence customer acknowledgement or alternate reviewed evidence | K; IN_PROGRESS; A | customer unavailable → no-show case; no forcedstart |
| submit / tech | required before/after/checklist; final authorized price | K; COMPLETION_SUBMITTED; A | incomplete evidence422; media quarantine prevents submit |
| accept / customer | inspect summary, correct order, explicit action | K; ACCEPTED; fee eligibility review; A | disputed items → case, not delete completion |
| no response / system | 48h after notice with delivery/attempt record | order+deadline; COMPLETED_UNCONFIRMED; A | **not** payment success or automatic verified review; Ops verify independent evidence |
| cancel / authorized actor | no service started; scope defined in policy | K; CANCELLED calendar release; A | startedjob cannot cancel to suppress fee; case outcome handles adjustments |

Case open/closed and payment proof are orthogonal to order. ACCEPTED does not remove statutory rights; warranty/complaint policy needs legal approved wording. No silent timer that means customer waived rights.

### 7.3 Quote / change order

QuoteVersion เป็น immutable snapshot: items/quantity/unitprice/taxdisplay/travel/discount/exclusions/cancelpolicy/expiry/policyversion/hash. ลูกค้ายอมรับ exact version ก่อนยืนยันงาน

```mermaid
stateDiagram-v2
 [*] --> DRAFT
 DRAFT --> PROPOSED
 PROPOSED --> ACCEPTED
 PROPOSED --> REJECTED
 PROPOSED --> EXPIRED
 ACCEPTED --> APPLIED
 ACCEPTED --> SUPERSEDED: capacity failed or proposal replaced
```

| Transition / actor | Preconditions | Key / effects | Failure / recovery / audit |
|---|---|---|---|
| propose / provider | change within allowed category; reason and priced delta; explicit new total | K; freeze version; A | excluded repair rejected; no freeform escape to licensed work |
| accept / customer | latest version not expired, strong authenticated confirmation | K; ACCEPTED; A | offline no approval: stop extra work, retain original scope |
| apply / service | accepted version, calendar capacity for extra duration | change_id unique; new order amount/version+allocation atomically; A | conflict rollback, renegotiate; no charge without capacity/consent |
| reject/expire / customer/system | not applied | K or versiondeadline; original contract unchanged; A | provider cannot edit accepted snapshot; propose new version |

### 7.4 Case / dispute / appeal

```mermaid
stateDiagram-v2
 [*] --> OPEN
 OPEN --> TRIAGED
 TRIAGED --> EVIDENCE_PENDING
 EVIDENCE_PENDING --> DECIDED
 DECIDED --> APPEALED
 APPEALED --> REVIEWED
 CLOSED --> APPEALED: timely or justified appeal
 DECIDED --> CLOSED
 REVIEWED --> CLOSED
```

| Transition / actor | Preconditions | Key / effects | Failure / recovery / audit |
|---|---|---|---|
| open / either party/support | related transaction or safety report; no payment prerequisite | K; preserve evidence, severity, owner; A | duplicate linked to existingcase rather than erase |
| triage / support | severity/potential conflict recorded | K; narrow holds on review/fee only as justified; A | serious safety immediate human escalation, no AI finaldecision |
| evidence / parties | signed participant scope; 7day response target, extension for reasonable cause | K; evidence hash/timestamps/source; A | malware quarantine; original retained under justified hold |
| decide / neutral reviewer | reasons, evidence, contract version, conflict check | K; nonmonetary action / proposed feecredit; A | cannot debit customer/card or force bank transfer; external legal rights intact |
| appeal / affected party | within policy target14days or justified exception | K; different reviewer; A | founder/CWF conflict must use external reviewer; no independent person → moneyaction waits |
| close / reviewer | notice and action status recorded | K; retention/legal hold decision; A | unresolved provider refund remains tracked obligation, not falselypaid |

SLA targets (ASSUMPTION staffing-dependent): staffed09–18ทุกวัน; safety acknowledgement15min during staffedhours, routine4businesshours, initialdecision3businessdays after sufficient evidence. Outside hours display emergency guidance and nextresponse time; not promise24/7 dispatch. Immediate danger user contacts local emergency service; do not pretend app is emergency service.

### 7.5 Direct service payment proof

```mermaid
stateDiagram-v2
 [*] --> UNREPORTED
 UNREPORTED --> CONTESTED: refusal reported
 UNREPORTED --> PROVIDER_REPORTED
 PROVIDER_REPORTED --> CUSTOMER_CONFIRMED
 PROVIDER_REPORTED --> CONTESTED
 CUSTOMER_CONFIRMED --> CONTESTED
 CONTESTED --> RESOLVED
```

Independent verification เป็น provenance attribute ที่เพิ่มได้เฉพาะหลักฐานจากธนาคาร/PSP ที่มีสิทธิ์เข้าถึงและ reconcile แล้ว ไม่ใช่สถานะที่ได้จากรูปสลิป

| Command / actor | Preconditions | Key / effects | Recovery / audit |
|---|---|---|---|
| report / provider | actual amount/rail/time; cash explicitly marked | K; provider_claim only; A | duplicate proof hashes risk flag not automaticfraud |
| confirm / customer | correct payee/amount; acknowledge evidence classification | K; two-party corroboration; A | collusion remainspossible; no platform settlement posting |
| contest / either | reason mismatch/refusal/refund | K; case link; A | support cannot mark bankverified from screenshot |
| resolve / reviewer | documented outcome and evidence | K; append correction; A | never rewrite original claim; providerrefund pendinguntilproof |

### 7.6 FindFix fee invoice

```mermaid
stateDiagram-v2
 [*] --> DRAFT
 DRAFT --> ISSUED
 ISSUED --> PARTIALLY_PAID
 ISSUED --> PAID
 PARTIALLY_PAID --> PAID
 PARTIALLY_PAID --> CREDITED
 OVERDUE --> PARTIALLY_PAID: due date extended by approved terms
 ISSUED --> OVERDUE
 PARTIALLY_PAID --> OVERDUE
 OVERDUE --> PAID
 ISSUED --> CREDITED
 OVERDUE --> CREDITED
```

PARTIALLY_PAID/OVERDUE display derives from paid/credited/remaining amounts and due_at; partial credit can coexist overdue—canonical amounts trump single display label. CREDITED means the full issued amount has been credited and payment allocations have been moved to refund or unapplied credit. PAID means net invoice due is settled by matched payment allocations. Partial credit with remaining debt preserves PARTIALLY_PAID or OVERDUE as appropriate.

| Command / actor | Preconditions | Key / effects | Recovery / audit |
|---|---|---|---|
| accrue / finance worker | service verified by customer or independent review; fee policy agreed before booking | order_id+fee_policy unique; append accrual; A | fakecompletion held; no fee on mere request |
| issue / billing | period closed; legalentity/tax approved; immutable numbered document | org+period+documenttype unique; invoice snapshot; A | resend same document not issue duplicate |
| allocate / finance | bank/ownPSP record unique; exact reference amountcurrency | paymentref+allocation unique; remaining updated; A | unknown payment suspense, manualchecker; no guessingbyamountalone |
| credit / maker+checker | dispute/correction cause; no sameperson approval | requestid unique; append creditnote; A | cannot delete invoice or alter original issued amount |
| overdue / system | residual>0, pastdue | invoice+deadline; notify, exposurepolicy; A | pause **newleads** if >7days pastdue or exposure incltax>1500; existingjobs/cases accessible |
| refund ownfee / finance pair | matched actual overpayment/approvedcredit and liquidity | refundrequest unique; external status UNKNOWN supported; A | timeout → reconcile sameoperation, nevernewrefundkey |

Fee due is triggered by actual service, not claim cash received. Genuine service nonpayment/quality case can justify credit under reviewer policy; no automatic forgiveness from provider clicking unpaid. Accountancy recognition/tax point remains accountant-approved configuration.

## 8. Event and integration contracts

Envelope fields: event_id UUID, event_type, aggregate_id, aggregate_version, org_scope, occurred_at UTC, schema_version, correlation_id, causation_id, payload_allowlist; PII excluded unless consumerpurpose needs it. Domain event inserted in same transaction; transport at-least-once; consumer inbox unique `(consumer,event_id)` plus business-effect unique keys. Ordering only peraggregate via version; gap → retry/reload currentstate, never globalordering assumption.

Core events: BookingConfirmed, BookingCancelled, AllocationChanged, QuoteAccepted, CompletionSubmitted, ServiceVerified, CaseOpened, CaseDecided, FeeAccrued, InvoiceIssued, FeePaymentMatched, CreditIssued, MembershipRevoked, DeletionRequested. Notifications have `recipient + event + template_version` unique effect; duplicateproviderwebhook and duplicateoutbox are normal.

Retry: exponentialbackoff jitter 1min→1h max12attempts/24h then DLQ; billing UNKNOWN stays reconciliation queue, not markedfailed simplybecause retrybudget exhausted. Monitor oldestpending; operator replay samebusinesskey with audit. Retain processed events 90days minimalpayload, financial reference retention perlegalpolicy.

Own billing webhook: rawbody verification + signature timestamp tolerance5min where provider supports; env/account/event identity; durable inbox before ACK; async API fetch canonical state for moneyaffects, cached dedup permitted; stale signed event quarantine + providerlookup/polling, not silentlydrop. Provider outage must not prevent durable receipt after signaturevalidation. Omise retry not guaranteed → Events polling catchup. Unknown event/amount/payee mismatches suspend matching and alert. Redirectbrowser never marks PAID.

## 9. Finance architecture and Stage3 boundary

Stage1 owns fee receivable, invoice, paymentallocation, creditnote, export and three-way ownbilling reconciliation. It never records customer service cash as FindFix asset or provider payable. Daily compare invoice/paymentallocation ↔ PSP/bankrecords ↔ banksettlement; manual banktransfer acceptable with maker-checker and unique bankreference before PSP procurement finishes. Bank balance is not invoice revenue.

Stage3 gated later: counsel confirms legalrole/moneyflow; PSP signed contract confirms account/industry/country, KYC/AML allocation, settlement, split/delay ifany, chargebackandnegativebalance responsibility, refunds afterpayout, reserves and reconciliation export. Then implement immutable double-entry ledger with percurrency debit=credit, reversalentries, pending/available/held/providerreceivable balances; payoutintent unique and UNKNOWN state; atomic reserve before submission; refundafterpayout charged against lawful reserve/receivable or FindFix fundedloss, never invent recoveredmoney. Doublepayout, deficit, latechargeback tests mandatory in [Test Plan](FINDFIX_SECURITY_FINANCE_TEST_PLAN.md). This is a boundary decision, not account approval or permission to build Stage3 now.

## 10. Trust, fraud and neutral governance

| Threat | Prevent / detect | Action and limits |
|---|---|---|
| Fake orders / account takeover | verifiedcontact, rate limits, MFA admin/provider finance, session revoke, device anomalies | risk review; no blacklist solely sharedIP |
| Fake provider | business/person/bank identity checks proportionate, credential expiry, paidtrial observation | no leads until verified; avoid storing full ID unnecessarily |
| Fake reviews / collusion | one review perverified order, no self/affiliated review, graph signals shareddevice/account, random callback | quarantine suspiciousreview, human appeal; two-party confirmation not proof of independence |
| Falsecancel / fee leakage | serviceevidence + customer followup, cancelratio/cohort comparison, evidenceimmutability | documented fee review; no covert access privateCRM; waive only with credit |
| Price manipulation | package snapshot and acceptedchange; finaltotal mandatory | suspend unauthorized upsell; safety abort rather than perform unapprovedwork |
| Customer refuses pay / false dispute | agreed scope, price and completionevidence; postservice pay clearlydirect | mediation/documentation; FindFix cannot force debit; provider bears collection perterms subjectlaw |
| Provider no-show | confirmavailability/reminder/attendance proof, complaintchannels | assist rebook; no automaticmoney guarantee or punitivefeewithoutterms |
| Payment fraud / chargeback | ownfees verifycanonicalbank/PSP, limits, reconcile | directservice chargeback mainly providerrail; ownfee chargeback FindFix exposure exists |
| Adminfraud / fundabuse | distinct makerchecker, independent CWFcases, case-scoped grants, externalaudit | freeze sensitiveactions if secondperson absent; founder cannot selfapprove |
| Evidence tamper | immutableobjectversion/hash, uploader/time, signed scoped download | correction is newversion; GPS/photo not conclusive alone |
| Refund after payout / doublepayout | disabled Stage1; Stage3 reserve +intentunique +reconcileUNKNOWN | no auto retry withnewkey; fundedloss route if recovery impossible |
| Collusion for recoveryfund | no public entitlement, relatedparty checks, independent reviewer, aggregate cap | recovery currently0/off pending FND05; never limit statutoryliability byfundcap |

Suspension must distinguish newleadpause, temporarysafetylock, payoutfreeze(Stage3), reviewhide and accounttermination. Give reason category, proportional scope, evidence retention, appeal and access to existingrecords. Severe safety risk may suspend first with promptreview; suspected cancellationleakage alone not automaticpermanentban.

## 11. Storage, privacy and data lifecycle

Privatebucket only; uploadintent binds actor/order/type/maxsize and one-time token10min. Image max10MB PDF20MB, allowed MIME+magicbytes, antivirus and quarantine; EXIF stripped from derivative, original restricted if needed for evidentiarypurpose. Download link TTL60sec, scoped authorization beforeissuance, redact logs; presignedlinks remain bearer capabilities untilexpiry so revoke byobjectkeyrotation onurgentincident. Do notputlinks in analytics or publicLINEpreviews.

Proposed retention defaults **not legal conclusions**, counsel signs beforerealdata: abandonedlead90days; chat/order operationaldetail24months afterclosure; identityverificationrawdocuments delete30days afterdecision if nojustifiedhold, keepverificationresult; privilegedaudit24months; securitylogs180days; billing/taxrecords provisional5years pendingaccountant; backups35days rolling. Legalhold purpose/owner/reviewdate required, not indefiniteblanket. Reviewpublictext removal/anonymization assessed for rights and lawfulneed.

Deletion workflow verifyrequester → inventorypurpose → decide delete/restrict/retainwithreason → erase DB/objects/search/export queues → write minimal saltedsubjecttombstone to separatecontrolstore → receipts and usernotice. Backups cannotpromiseimmediateperrecorderase; expirewithin35days, restoreisolated then replay tombstones before access. Controlstore notrestoredfrom samebackup; purge oldsalts onlyafterallrecoverablecopiesexpire. Providerexport excludes otherstores and internalriskcases; respond undercounselapproved deadlines (policytarget acknowledge7days and decidewithin30days subjectlaw).

## 12. Reliability, operational readiness and exit design

ASSUMPTION targets invitepilot: availability99.5% monthly excluding documentedplannedmaintenance; criticalbooking p95<1.5sec at20concurrentclients, publicreadp95<800ms excludingexternalnetwork; API5xx<1%; queueoldest<5min; holdsweep<2min. Test200simultaneousrequests for same resource mustyieldonewinner evenifexpectedloadsmall. Moneyintegrity and tenantisolation are zero-tolerance invariants rather than latencySLO.

RPO≤15min and RTO≤4h target after timed restore exercise; PITR+dailybackup, separate account copies wherefeasible, restoremonthly and beforelaunch. No claim achieved until testresults recorded. Dispatch control external to restoredDB defaultoff: messaging, billing, webhookoutbound, scheduledreminders, searchsync. Restored env has egressdeny and no productioncredentials; restoredata first, replaydeletions, validate balances/invariants, then explicittwo-personenable. Failover unknownmoney operations frozenuntilreconciled.

Metrics: bookingconflicts (normalvsbugs), uniqueviolations, orphanallocations, outboxlag, failedwebhooks, reconciliationdifferenceamount/age, feeARaging, opsminutes/order, complaintsafetyseverity, privacyexports, adminbreakglass. Logs carry correlationID and maskedobjectIDs noaccess tokens/phones/fulladdresses. Alertsev1 cross-tenantread/doublemoney/safety uncontrolled → disableaffectedfeature, preserveevidence, incidentlead notifyprivacy/finance; legalnotifications assessed underlaw, not blanketpromise.

CI: dependencylock and scanning, secret scan, unitdomain/securityintegration withrealPostgres17, migrationdryrun, restoretest, contracttests auth/LINE/PSPstub, accessibility/mobileQA. Migrations expand→backfill→verify→switch→contract inlaterrelease; reversibleappdeploy image digest, destructiveDBrollback prohibited; forwardfix schema and restoreonlyunderincidentcommand. A deploy cannotimplicitlyenablebilling or fundsflow.

Vendor exit: dailyexport logicalDB and objectmanifest, identitysubject mapping separatefromvendorID, domainadapters for auth/messages/ownbilling, infra documented portablecontainers. PostgreSQL extensions acceptable lock-in, managedauth migrationcost real; do notbuildgenericproviderframework prematurely. No autoscalingargument thatpretendsops/providerverification can scale withoutpeople.

## 13. Invariants and acceptance references

| ID | Invariant | Tests |
|---|---|---|
| INV-01 | No unauthorized cross-tenant or privateCRM read/write | SEC-01–08 |
| INV-02 | Signed context cannot be changed/replayed acrosstransaction | SEC-04–05 |
| INV-03 | No overlapping active allocation for any physicalperson | CAL-01–06 |
| INV-04 | Quote/change acceptedversion governs price andscope | DOM-01–03 |
| INV-05 | Completion, paymentproof and fee settlement independent | DOM-04–06 |
| INV-06 | Each service accrues at mostone agreed fee | FIN-01–02 |
| INV-07 | Issued financialrecords append-only corrections | FIN-03–04 |
| INV-08 | Externalunknown never triggers new moneyoperation | FIN-05–07 |
| INV-09 | No platformcustomerfunds Stage1 | FIN-08 |
| INV-10 | Every moneyadjustment has independentchecker | SEC-09, FIN-04 |
| INV-11 | Events at-least-once yield onebusiness effect | EVT-01–04 |
| INV-12 | Revokedgrant immediatelydenied atcommand boundary | SEC-06 |
| INV-13 | Evidence original not silentlymodified | SEC-10, DOM-07 |
| INV-14 | Review requires independenteligibility, not timeralone | FRD-01–03 |
| INV-15 | Restore cannotdispatch or resurrectdeleteddata | OPS-01–03 |
| INV-16 | No unsafe/unlicensed upsell outsidepilot | DOM-03, OPS-06 |
| INV-17 | No CWF privilegedranking/data/casedecision | SEC-11, FRD-04 |
| INV-18 | Ownfees reconciled to bank with explaineddifferences | FIN-06–07 |
| INV-19 | Policychange versioned, existingcontracts stable | DOM-08 |
| INV-20 | Stage3 ledgerbalanced and payoutreserved once beforeenable | S3-01–06 |

Exact tests: [Security & Finance Test Plan](FINDFIX_SECURITY_FINANCE_TEST_PLAN.md). Remaining evidence and release gates: [Build Plan](FINDFIX_BUILD_AND_RELEASE_PLAN.md). Architecture fixed for planning; gates do not imply the system has been implemented or verified.

## 14. Implementation contract supplement

### RBAC + ABAC matrix

| Actor | Allowed commands | Required attributes / denied scope |
|---|---|---|
| Customer | ownrequest/confirm/changeaccept/case/review/privacy | subject=ordercustomer; cannotwriteprovidercompletion/bankverification |
| Providerowner/dispatcher | ownpackages/quotes/roster/assignment/case/evidence | activeorgmembership, verifiedprovider; cannotacceptonbehalfcustomer |
| Technician | enroute/start/checklist/upload/submit | activeassignment, currentgrant; noinvoice/bank/wholeCRMexport |
| Support | casequery/triage/contactassist | assignedcase+purpose+temporarygrant; nofeecreditapproval |
| Finance maker | issueproposal/paymentmatchproposal/creditrequest | ownfinancepurpose; cannotapproveownproposal |
| Finance checker | approvevalidatedpayment/credit/refund | distinctperson, MFA, originalreceiptreference; noarbitrarypayee |
| Trust reviewer | casedecision/reviewmoderation | nonconflicted, explicitreason/evidence; appealrequiresdifferentperson |
| Security breakglass | emergencyboundedaccess | MFA, incidentID, expiry≤30min, alert+postreview; noquietrootaccess |
| Worker | namedjobcommands | verifiedservicecontext/objectscope; cannotreadalltenantsbydefault |

### Aggregate relations and uniqueness

User1:NMembership; Organization1:NMembership/PackageVersion; PersonResource1:NOrgResourceGrant; Booking1:1Orderafterconfirmation; Order1:NQuoteVersions/ChangeOrders/Evidence/Cases; Order1:0..1FeeAccrual peragreedfeepolicy; Invoice1:NInvoiceLines referencingaccrual; PaymentN:MInvoice throughPaymentAllocation; Case1:NDecisions/Appeals; Order1:0..1publiccustomerreview. ProviderprivateDirectJob is not commerceOrder and never grantsrevieweligibility automatically

Unique constraints: verifiedidentitysubject+issuer; activeorgmembership(user,org); allocation(source,resource,activeversion); acceptedchange(order,changeversion); feeaccrual(order,policy); invoiceline(accrual) whereissued; paymentexternalref(account,env,providerref); paymentallocation(payment,invoice,operation); eventinbox(consumer,event); review(order,reviewer). Monetaryallocationtotalcannotexceedverifiedpaymentlessrefund; accountcreditcannotexceedapprovedentitlement; enforceundertransactionlock notonlyUI

### API surface for backlog handoff

เส้นทางเป็นcontractdesign ไม่ใช่โค้ดที่สร้างแล้ว. JSON UTF-8, versionprefix /v1, moneyintegerssatang, timestampsISO8601UTC, requestcorrelationID; commandrequiresidempotencykey+expectedversion. Lists cursorpaginationmax50; customer-facingerrorsไม่เผยforeignobjectexistence. GETเป็นread-only ไม่สร้างholdหรือส่งข้อความ

| Surface | Commands / transaction boundary |
|---|---|
| /v1/packages, /v1/providers | GET publishedallowlist; privatewritesผ่านorgscopedcommands |
| /v1/bookings | POSTrequest; /{id}/offer, /confirm, /reschedule, /cancel ใช้calendartransaction |
| /v1/orders/{id} | GETscopedsummary; /en-route, /start, /completion, /accept แยกactor |
| /v1/orders/{id}/changes | POSTproposal; /{changeId}/accept, /reject, /apply withversion |
| /v1/orders/{id}/payment-claims | POSTproviderclaim; /{claimId}/confirmหรือcontest ไม่มีpaidflagPATCH |
| /v1/cases | POSTopen; /{id}/evidence, /decision, /appeal; decisionmoneyproposalไม่executeเอง |
| /v1/orgs/{orgId}/calendar | GETownavailability; /busy-blocks createcancelผ่านcentralallocator |
| /v1/orgs/{orgId}/invoices | GET; billingcommandsissue/credit/allocateผ่านfinanceroles |
| /v1/assets | POSTuploadintent; GETauthorizeddownloadintent; no publicbucketpath |
| /v1/privacy/requests | POSTexport/delete; requesterproofและpurposeworkflow |
| /v1/integrations/{adapter}/webhooks | rawsignaturevalidation+durableinbox; no browserauth, isolatedratelimit |

Statuscodes:401unauthenticated,403knownauthorizedobjectแต่actiondenied,404foreign/unavailableobject,409version/capacity/idempotencypayloadconflict,410expiredhold,422invalidpolicy/scope,429ratelimit,503temporaryfailurewithretryhint. ExternalpaymentUNKNOWNใช้operationstatusไม่ส่ง503แล้วชวนสร้างoperationใหม่

CategoryPolicy v1กำหนดservicecode, supportedBTUrange, maxquantity, requiredchecklist/evidence, safetyexclusions, durationformula, bufferminutes, businesshours, cancellationrules, quoteexpiry, acceptancewindow, revieweligibility. Policyeditต้องProduct+Legalเฉพาะส่วนrights/fees, effective_atfutureและcontractsnapshot; ไม่มีgenericruleengineที่executeusercode


## 15. ข้อกำหนดปิดช่องว่างจากการตรวจทาน 15 พฤศจิกายน 2569

ส่วนนี้เป็นข้อกำหนดบังคับเพิ่มเติมสำหรับ Stage 1 และเป็นเกณฑ์ของ CAL-07, DOM-10–12, FIN-10 และ EVT-05

### ปฏิทินหลังจบงานและการหยุดงาน

เมื่อช่างส่งงาน Allocation เปลี่ยนเป็น BUFFER ซึ่งยังอยู่ใน exclusion constraint และคง busy_end_at เดิมอย่างน้อยจนพ้นเวลาพักเดินทาง ถ้างานจบช้ากว่าแผนให้ขยายถึง actual_end_at + 30 นาทีภายใต้ lock และ constraint หากชนงานถัดไป เปิด schedule-conflict case และระงับการรับงานใหม่ของคนที่เกี่ยวข้องจนจัดคิวใหม่แล้ว การกดจบก่อนกำหนดไม่คืนเวลาที่กันไว้โดยอัตโนมัติ การลดช่วงเวลาต้องเป็นคำสั่ง dispatcher ที่ผ่านการตรวจระยะเดินทางและบันทึกเหตุผล

BUFFER → RELEASED ทำได้หลัง DB time ถึง busy_end_at ภายใต้ lock โดย job ที่มี idempotency key allocation_id + version การล่มของ job ทำให้ capacity ค้างอย่างปลอดภัย คำสั่งจองใหม่ตรวจและปลด BUFFER ที่หมดอายุได้ใน transaction เดียวกัน

| Transition / actor | Preconditions | Idempotency / effects / recovery / audit |
|---|---|---|
| IN_PROGRESS → PAUSED / tech หรือ support | เหตุอันตราย การเข้าพื้นที่ไม่ได้ หรือขอบเขตขัดแย้ง | K+A, เปิด case, เก็บหลักฐาน, ยังกัน allocation และหยุดงานเพิ่ม การ retry คืนผลเดิม |
| PAUSED → IN_PROGRESS / dispatcher + tech | บันทึกว่าแก้เหตุได้ ลูกค้ายืนยันเวลาที่กระทบ และ allocation ยังรองรับ | K+A, ตรวจ quote และ capacity ใหม่ หากชนคิวคง PAUSED และจัดคิวก่อน |
| PAUSED → ABORTED / support | หยุดบริการถาวรใน visit นี้ พร้อมเหตุผลและรายการที่ทำจริง | K+A, Booking CANCELLED พร้อม reason aborted, allocation BUFFER ถึง safe departure + travel buffer, ไม่สร้าง completed-service fee อัตโนมัติ |
| CONFIRMED/EN_ROUTE → NO_SHOW / support | ถึงเวลานัด+15นาที มีความพยายามติดต่ออย่างน้อย2ครั้ง และระบุฝ่ายที่ขาดนัด | K+A, Booking CANCELLED reason no_show, ปลด future capacity หลังตรวจการเดินทาง, ไม่มีค่าปรับหรือ success fee อัตโนมัติ |
| COMPLETED_UNCONFIRMED → ACCEPTED / customer | งานเดียวกันและ exact completion version | K+A, ตรวจ fee eligibility ที่ยังไม่เคยสร้าง ไม่ออก fee ซ้ำ |

ASSUMPTION ค่า grace15นาทีใช้กับ pilot และต้องอยู่ในเงื่อนไขที่ลูกค้าและร้านเห็นก่อนจอง งานที่ ABORTED ต้องเปิด booking ใหม่หากกลับมาทำอีก เพื่อคงประวัติ visit เดิม ผู้ตรวจเคสพิจารณาค่าบริการส่วนที่ทำจริงตามสัญญาและหลักฐานโดยไม่อ้างว่าลูกค้าต้องจ่ายเต็มเสมอ

### Quote และ Change Order ที่ไม่มีสถานะค้าง

Quote เริ่มต้นมีอายุเท่ากับ hold10นาที ส่วน change proposal ระหว่างงานมีอายุ15นาทีตามค่าเริ่มต้น การยอมรับของลูกค้าและการ apply ราคา/เวลาให้สำเร็จอยู่ใน transaction เดียวกันเมื่อไม่มีเหตุขัดข้อง หาก capacity ไม่พอ ห้ามแสดงว่าเปลี่ยนสัญญาเรียบร้อยแล้ว บันทึก consent attempt พร้อมเหตุไม่สำเร็จและสร้าง proposal version ใหม่ สถานะ ACCEPTED ที่มีไว้เก็บ consent ก่อน apply ต้องเปลี่ยนเป็น APPLIED หรือ SUPERSEDED ภายใน transaction ของการตัดสินผล ไม่ให้ worker มา apply เงียบในภายหลังหลังลูกค้าออกจากหน้าจอ

### Fee eligibility และ review eligibility

ServiceVerified มีแหล่งยืนยันเป็น customer_acceptance หรือ independent_case_review พร้อม evidence IDs เท่านั้น COMPLETED_UNCONFIRMED เปิดคิว follow-up ภายในวันทำการถัดไป เมื่อครบ7วันยังยืนยันไม่ได้ให้เป็น unresolved verification และไม่นับรายได้คาดหวังเป็นเงินเก็บได้จริง การสุ่ม callback ต้องได้รับสิทธิ์ใช้ข้อมูลติดต่อเพื่อวัตถุประสงค์บริการ

ReviewEligibility อนุญาตเฉพาะ marketplace order ที่มี ServiceVerified และไม่อยู่ระหว่างตรวจ collusion งาน private DirectJob ไม่สร้างสิทธิ์รีวิว ลูกค้าที่ไม่ได้ชำระหรือมีข้อร้องเรียนยังส่งรีวิวตามบริการที่พิสูจน์แล้วได้ การเปิด dispute เพียงอย่างเดียวไม่ใช่เหตุซ่อนคำวิจารณ์ การปฏิเสธหรือซ่อน review ต้องมีเหตุ moderation และช่องอุทธรณ์

### Financial corrections และข้อจำกัด exactly-once

เอกสารที่ PAID แล้วสามารถออก credit note ได้ด้วย maker-checker ยอด payment allocation ที่เกิน net invoice due ต้องย้ายเป็น unapplied customer credit หรือ refund payable พร้อมรายการเชื่อมโยงต้นฉบับ ห้ามแสดงว่า refund สำเร็จจนมีหลักฐานภายนอก Statement เงินเข้าอาจรวมหลาย invoice จึงต้องรองรับ partial allocation และ residual แบบตรวจยอดรวมภายใต้ lock

Dedup ภายในทำให้ผลทางธุรกิจเกิดครั้งเดียวได้ภายใต้ transaction/unique constraints แต่การส่ง email/LINE มีช่วง crash หลังผู้ให้บริการรับข้อความก่อนบันทึก ACK หากผู้ให้บริการไม่มี idempotency หรือ lookup อาจส่งซ้ำได้ ระบุ duplicate-risk และใช้ notification ID เดิม ไม่อ้าง exactly-once delivery สำหรับช่องทางดังกล่าว ผลการจองและการเงินต้องคงถูกต้องแม้ข้อความส่งซ้ำ
