# FINDFIX ADR REGISTER — FINAL

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

วันที่ตัดสินใจทุก ADR: **2026-11-12 Asia/Bangkok**. Owner ในตารางเป็นตำแหน่งรับผิดชอบ ต้องตั้งชื่อบุคคลจริงก่อน G1; Architecture Lead ปิดทางเลือกเชิงเทคนิค ไม่ได้ลงนามแทน Founder/Legal หรือรับรองว่าทดสอบผ่าน

ACCEPT = รับหลักการเดิม, AMEND = รับโดยแก้ข้อกำหนด, REJECT = ไม่ใช้ทางเลือกนั้น, DEFER = ห้าม build จน gate ที่ระบุ ไม่มี ADR ที่รอ AI debate อีก

| ADR / disposition | Decision และเหตุผล | ข้อเสีย / consequence | Owner / validation | Change trigger |
|---|---|---|---|---|
| ADR-001 AMEND Product | Marketplace-led fulfillment core + dual-track concierge discovery; ไม่ build full OSก่อนหลักฐาน | ต้องขายทั้ง demand และ supply; conciergeไม่ใช่scalabilityproof | Product; G1 commitment cohort | ≥3 external paid OS trials+renewal ไม่มีleadsubsidy และmarketplaceไม่ผ่าน → ownerอนุมัติpivot |
| ADR-002 ACCEPT Scope | Standard wall AC cleaning 9–24k, max2units, แขวงบางจาก | ตลาดเล็กและตัดงานมูลค่าสูง; ลดsafetyvariance | Ops; DOM-03, zonecheck | margin/support/qualityผ่าน2cohortsจึงเสนอเพิ่มหมวด |
| ADR-003 AMEND Moneyflow | Customer pays provider afterservice; noadvance/default, noescrow | providerรับcollectionrisk; UXคืนเงินแยก | Legal/Finance; FIN-08, E01/E02 | PSPcontract+legal+positiveeconomics G4 |
| ADR-004 ACCEPT Booking | Request-confirm, versionedquote, atomicresourceallocation | ขั้นตอนเพิ่ม; confirmationอาจแพ้concurrency | Commerce; CAL-01–06, DOM-01 | evidencecapacityaccuracyดีพอจึงเพิ่มinstantในADRใหม่ |
| ADR-005 AMEND Lifecycles | แยก order/case/paymentproof/fee; timerไม่แปลว่าacceptance | stateมาก ต้องดีไซน์UIชัด | Trust/Finance; DOM-04–06 | category-specificpolicyและกฎหมายเปลี่ยน |
| ADR-006 ACCEPT Verification | Invite/manualriskreview+expiry+appeal | คนเป็นbottleneckและยังพลาดได้ | Trust; FRD-01–04 | queueเกินstaffcapหรือfraudpatternใหม่ |
| ADR-007 AMEND Tenancy | Schema/role isolation+FORCE RLS+signedtransactioncontext; noCRMSELECTcrossplane | complexityและtestingcost; rootยังbypass | Security; SEC-01–08 | threatmodelเปลี่ยน/regulatedtenantต้องphysicalseparation |
| ADR-008 ACCEPT Runtime | Modularmonolith+worker+managedPG17+privateobjects | DBblast radiusและmanagedvendorcost | Tech; OPS-01–05 | sustainedcontentionไม่แก้ด้วยindex/queue/scalevertical |
| ADR-009 AMEND CWF reuse | Reuseเฉพาะpattern/assetsที่ผ่านlicense/securityaudit; isolatedrepo/DB/keys | initialeffortสูงกว่าคัดลอกทั้งระบบ | Tech; SEC-11, codeinventoryก่อนreuse | reuseauditล้มเหลว →สร้างใหม่ส่วนที่จำเป็น |
| ADR-010 ACCEPT Stages | Stage0 no-code →privatealpha→invite→optionalpayments; gated | ไม่เปิดทุกfeatureพร้อมกัน | Product; G0–G4 | scope/budgetเปลี่ยนต้องrebaselineไม่silentexpand |
| ADR-011 AMEND Revenue | Pilot provider-invoiced successfee150exVAT; SaaS990later; reject3billingengines | leakage/baddebt; smallfeeอาจไม่คุ้มคน | Finance/Product; FIN-01–07, economicgate | baseCM2หลังops≤0 หรือfeeacceptanceต่ำ; pivotpricing/SaaSด้วยowner |
| ADR-012 ACCEPT Channels | Responsiveweb/PWA primary, LINEnotification only | offlinecommitไม่ได้; dependencydeliveryไม่แน่นอน | UX; DOM-09, EVT-04 | demonstratednativeROIหลังrepeatuse |
| ADR-013 AMEND Protection | Providerwarranty+mediation; discretionaryfund offจนlegal/fundedapproved | conversionอาจต่ำ; contingentliabilityยังมี | Legal/Founder; FRD-04, E03 | insuranceหรือfundedguaranteecontractพร้อมและราคาcover |
| ADR-014 ACCEPT Privacy | Purpose-specificcontroller/processor+retention/deletionledger | datareuseจำกัด, compliancecost | Privacy; OPS-02–03, E04 | newpurpose/vendor/country/legalchange |
| ADR-015 AMEND Operations | Namedops+backup+independentreviewer, boundedhoursandcaps | ไม่24/7; growthจำกัดโดยคน | Ops; OPS-06–08 | backlog/SLA breach2weeks →ลดcap/เพิ่มคนก่อนgrowth |
| ADR-016 AMEND Events | Transactionaloutbox/inbox, timestamp/signature, asynccanonicallookup+poll+reconcile | APIcost, DLQops, at-least-oncecomplexity | Tech/Finance; EVT-01–04 | providercontractchanges, measuredqueuepressure |
| ADR-017 AMEND Finance | Stage1 immutablefeeaccrual/invoice/credits+reconcile; double-entrysettlement DEFER Stage3 | ไม่ได้สร้างwalletล่วงหน้า; futuremigrationneeded | Finance; FIN-01–08, S3-01–06 | G4ผ่านเท่านั้น |
| ADR-018 ACCEPT Neutrality | CWF ordinaryprovider, disclosedaffiliation, noCRM/rankingprivilege, externalcasechecker | founderเสียอำนาจจัดการตามใจ; costindependence | Founder/Trust; SEC-11, FRD-04 | ownerเลือกmanagednetwork →rebrand/recontractก่อนเปิด |
| ADR-019 AMEND DR/CI | PITR+testedrestore+externaldispatchdeny+expandcontract | recurringdrillcost; restoreช้ากว่าเปิดbackupตรงๆ | On-call; OPS-01–05 | SLO/scaleเปลี่ยนแล้วbudgetapproved |
| ADR-020 ACCEPT Provenance/exit | Immutablecontract/evidence+correction; portableexports | storagecostและcorrectionUX | Product/Security; DOM-07–08, SEC-10 | legalretention/exportneedsเปลี่ยน |
| ADR-021 NEW ACCEPT Actorcontext | Signedtransaction-boundcontext120sec, activegrantvalidation | DBhelper/keyrotationcomplexity; appissuercompromiseยังร้ายแรง | Security; SEC-04–06 | DBcapabilityไม่รองรับ →procurementfailไม่ลดsecurityเงียบๆ |
| ADR-022 NEW ACCEPT Calendar | Onephysicalpersonidentity acrossorgs; exclusionconstraint, explicitexpiry, synchronousallocation | identityresolution+opaqueconflictUX; multi-teamjobsล็อกหลายคน | Commerce; CAL-01–06 | realmulti-capacityresourcesต้องnewpolicyไม่reusepersonmodelมั่ว |
| ADR-023 NEW ACCEPT Feecredit | Monthlyinvoice due7days; exposurecap1500incltax; appendcredit; no newleads >7days overdue | ร้านอาจปฏิเสธเครดิตเทอม; debtsเล็กเก็บยาก | Finance; FIN-02–04 | baddebt>10%หรือdebtagingเกินcap →pauseacquisition/reprice |
| ADR-024 NEW ACCEPT Commitment | 3–5weekconcierge; ≥30externaljobs, ≥3conditionalletters, ≥2repeatproviders; no forcedprepay | LOIยังไม่พิสูจน์เงินสด; ต้องvalidatepaidconversionเร็ว | Product; G1 evidence checklist | week5ไม่ผ่าน →stop/pivotไม่autoextend |
| ADR-025 NEW ACCEPT Restorecontrol | Egressdeny+externaldispatchswitch+differentcredentials; deletionledgerseparate | additionalcontrolplane | On-call; OPS-01–03 | failoverarchitecturechangeต้องretest |
| ADR-026 NEW ACCEPT Policies | Versionedcategory/fee/cancel/retentionpolicy with effective_at, existingcontracts snapshot | configgovernanceเพิ่ม | Product/Legal; DOM-08 | newcategoryorlegalchange →reviewversion |

## Rejected alternatives ที่ห้ามตีความว่าเปิดไว้

- Shared CWF database/customer identity merge by phone: REJECT; ไม่ตรง neutrality/privacy.
- Async calendar projection เป็นตัวตัดสินเวลาว่าง: REJECT; two writers race even if consumersfast.
- `security_invoker` view ให้ commerce อ่าน privateCRMได้: REJECT; invokerไม่สร้างprivacyboundaryเอง.
- Frontend tenant_id + plain GUC เป็นauthorization: REJECT; SQL injection/role misuseปลอมบริบทได้.
- Three monetization enginesในMVP: REJECT; unprovenconversion ไม่คุ้มimplementation+taxsupport.
- Escrow/split/delayedpayout จาก publicAPI page: REJECT as evidence; ต้อง accountcontractและlegalflow.
- Prepaid commitmentเป็นทางผ่านเดียว: REJECT; nonexistentsoftwareprepayอาจวัดความสัมพันธ์มากกว่าคุณค่า.

## Governance หลังปิด

ADR technical decisions มีผลสำหรับแผนทันที; funding/realdata/realbillingต้องผ่าน [Founder Decisions](FINDFIX_OPEN_DECISIONS_FOR_FOUNDER.md), [Evidence Pack](FINDFIX_LEGAL_PSP_EVIDENCE_PACK.md), [Build Plan](FINDFIX_BUILD_AND_RELEASE_PLAN.md). เฉพาะ change trigger ที่เกิดจริงหรือหลักฐานผิดจึงเปิด ADRที่เกี่ยวข้อง ไม่ส่งทั้งโครงการไปdebateรอบใหม่


## Implementation clarification accepted 2026-11-15

ADR-004/022 กำหนด allocation BUFFER ต่อหลังจบงานและทดสอบ CAL-07 ส่วน ADR-005 เพิ่ม PAUSED/ABORTED/NO_SHOW และ late acceptance ตาม DOM-10–12 ADR-016 จำกัด exactly-once เฉพาะ business effects ที่มี transaction และ unique constraints โดย EVT-05 ตรวจข้อจำกัด external notification ADR-017/023 รองรับ credit หลังจ่ายแล้วด้วย FIN-10 Owner และ change trigger คงตามแถว ADR แต่ข้อกำหนด Blueprint §15 มีผลกับ implementation นี้
