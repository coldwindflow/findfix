# FINDFIX MVP PRD & IMPLEMENTATION BACKLOG

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

Version2.0 • 2026-11-12 • Product ownerต้องตั้งชื่อก่อนG1 • สถานะplanning only

## Product contract

DECISION: ลูกค้าหาช่างล้างแอร์ในเขตเดียว เห็นราคาขอบเขตชัด ร้านรับเวลาที่ทำได้จริง ลูกค้าอนุมัติงานเพิ่มก่อนทำ มีหลักฐานจบงานและร้องเรียนได้ ร้านจ่ายFindFixตามงานที่เกิดขึ้นจริงหลังตกลงfeeล่วงหน้า CWFไม่มีสิทธิ์พิเศษ

ASSUMPTION persona: ลูกค้าบ้าน/คอนโดหนึ่งที่อยู่ 1–2เครื่อง; ร้านเล็กเจ้าของจัดคิว ช่างใช้มือถือ ผู้ดูแลหนึ่งคนมีbackup ไม่สร้างnationalmatchingหรือERPก่อนพิสูจน์usecase

## Journeys

Customer: browsepackage→checkzone→requestslot→receivequote/slot→acceptwithinhold→trackvisit→approvechangeถ้ามี→inspectcompletion→payproviderdirect→confirmหรือcase→eligible review. ไม่มีบังคับให้ยืนยันชำระเพื่อเปิดcase

Provider: invitedverification→publishpackage→assignverifiedpeople/calendar→offerquote→fulfill→submitproof→answercase→viewfeeaccrual/invoice→payFindFix→downloadreceipt. Privatebusyblocksป้องกันชนงานเดิมแต่ไม่ต้องนำCRMทั้งหมดเข้ามา

Technician: login→todayassignedjobs→minimalcontact/addressเฉพาะช่วงงาน→enroute/start/checklist/photos→proposechangeส่งให้provider/customer→submit. Offlineบันทึกdraftได้ในหน่วยความจำที่ปลอดภัยตามUX แต่ไม่commitbooking/price/paymentจนserverack; pilotไม่เก็บPII offlineถาวร

Support: casequeue→severity/conflictcheck→time-limitedaccess→collectevidence→decision→checkerfeecreditถ้าจำเป็น→appealexternalreview. ปุ่มadminไม่แก้bankstatusหรือacceptedpriceโดยตรง

## Screen inventory

| ID / screen | Stage / priority | Acceptance behavior |
|---|---|---|
| C01 Service listing/package | S1 MUST | ราคาscopeexclusions/provideridentityชัด, CWFaffiliationdisclosed |
| C02 Address/zone/contact | S1 MUST | outsidezone rejected; verifiedcontact; addressprivate |
| C03 Request/quoteconfirmation | S1 MUST | exactversion/expiry/total; lostslot409เลือกใหม่ |
| C04 Orderdetail/timeline | S1 MUST | service/payment/caseแยกlabel; nofakeescrowstatus |
| C05 Changeapproval | S1 MUST | delta+newtotal+timeimpact, declineคงscopeเดิม |
| C06 Completion/paymentclaim | S1 MUST | แยกผู้รายงานเงินกับcustomerconfirm; cashไม่bankverified |
| C07 Complaint/evidence/appeal | S1 MUST | เข้าถึงแม้งานจบ/ร้านถูกpause; nocreditcardrequired |
| C08 Review | S2 MUST | eligibilityverified, one/order, moderationappeal |
| C09 Profile/privacyrequest | S1 MUST | noautoaccountmerge, requestexport/delete |
| P01 Verification/profile | S1 MUST | inviteonly, docaccessrestricted, expiryblocksnewleads |
| P02 Packages/versions | S1 MUST | publishsnapshot, versionaffectnewordersเท่านั้น |
| P03 Calendar/roster/busyblock | S1 MUST | allphysicalpeople, directbusyatomic, noforeignjobdetails |
| P04 Incomingrequests/quote | S1 MUST | accept/decline/expire audit andcapacity |
| P05 Job/evidence/cases | S1 MUST | scopedmemberaccess; noerasefalsecancelhistory |
| P06 Fees/invoices/credits | S1 MUST | itemizedservicebasis, disputeandARaging |
| T01 Today/job/checklist | S1 MUST | assignedjobs only; revokegrantdeniedimmediately |
| A01 Verification/casequeue | S1 MUST | severity, conflict, SLA, independentreview |
| A02 Ownbilling/reconciliation | S1 MUST | unknown/suspense, checker, noeditablepaidflag |
| A03 Audit/access/policy | S1 MUST | immutablelog, temporarygrant, versionedconfig |
| A04 Metrics/opsworkload | S1 MUST | cohorts andminutes, no rawCRM export |
| OS01 Privatebusy/directjobminimum | S1 MUST | privatebusylabel/time only; optional limitedownnote |
| OS02 CRM/cost/profit/repeatmarketing | LATER | separateWTPandpurposeapproval |
| OS03 Subscriptioncheckout | LATER | ≥3externalpaidOStrials+renewal beforebuild |

NEVER-IN-MVP: wallet/escrow/automaticpayout; multiregion/multicategory; nativeapps; AI-finaldisputedecisions; dynamicbidding; publicrankingforsale; providerprivateCRM crosssell; insuranceclaimsprocessing; deepinventory/payroll; triprouteoptimization. PublicnativepaymentsStage3ไม่รวมงบMVP

## Backlog พร้อม dependencies และ estimate

ทุก estimate เป็น **ASSUMPTION engineer-person-days** รวมimplementation+automatedverificationในstory ไม่ใช่elapsedcalendar; 2engineersมีcapacityรวม60–80daysใน6–8weeksก่อนวันลา/interruptions. QA/UXแยกอยู่fixedbudget. ปรับscopeไม่กดtestออกเพื่อให้ทัน

| Story / priority | Deliverable / acceptance | Depends | Days | Test refs |
|---|---|---|---:|---|
| B01 MUST | Envisolation, repo/CI/secrets, lockedartifacts; stagingไม่มีprodcredentials | G1 | 3–4 | OPS-01/04 |
| B02 MUST | identity/membership/MFA/revoke/context; forgedcontextdenied | B01 | 4–5 | SEC-01/04/05/06 |
| B03 MUST | schemas/grants/RLS/privateobjects; rolematrixnegativecases | B02 | 4–5 | SEC-02/03/07/08/10 |
| B04 MUST | inviteverification+policy/packageversions+zone | B02 | 2–3 | DOM-03/08 |
| B05 MUST | authoritativecalendar/hold/reschedule/expiry/directbusy | B03 | 5–6 | CAL-01–06 |
| B06 MUST | customerrequest/quoteconfirm/ordertransition | B04/B05 | 3–4 | DOM-01/04 |
| B07 MUST | versionedchangeprice+capacityatomicapply | B06 | 2–3 | DOM-02/03 |
| B08 MUST | technicianchecklist/evidence/acceptance/paymentclaim | B03/B06 | 3–4 | DOM-04–07 |
| B09 MUST | case/SLA/appeal/CWFreviewer/suspension | B08 | 3–4 | FRD-03/04,OPS-06 |
| B10 MUST | feeaccrual/invoice/credit/ARcap+manualbankreconcile | B08/B09, taxspec | 4–5 | FIN-01–04/06–08 |
| B11 MUST | transactionaloutbox/inbox/retry/DLQ/notifications | B01/B03 | 3–4 | EVT-01–04 |
| B12 MUST | privacyrequest/retention/deletionledger/export | B03/B09 | 3–4 | OPS-02/03,SEC-08 |
| B13 MUST | audit/makerchecker/breakglass/adminviews | B02/B09/B10 | 3–4 | SEC-09/11 |
| B14 MUST | metrics/opsminutes/cashreport/alerts | B10/B11 | 2–3 | OPS-07/08 |
| B15 MUST | responsiveaccessibility/lowbandwidth/recoveryUX | B06–B10 | 3–4 | DOM-09 |
| B16 MUST | restore/egressswitch/load/securityintegration/releasedrill | allabove | 4–5 | OPS-01–05 |
| B17 S2 MUST | revieweligibility/moderation/rankingreason | B08/B09 | 2–3 | FRD-01–04 |
| B18 S2 CONDITIONAL | ownfeePSPadapter/webhook/poll/reconcile, onlyifaccountapproved | B10/B11,E02 | 3–4 | FIN-05–07,EVT-03 |

S1 B01–16 =51–67 engineer-days; reserve integration/defect9–13 =60–80 days →6–8weeks with2engineers as capacityassumption. B17–18 Stage2 add5–7days plus2–4weeks monitoredpilot/legal/readiness/bugbuffer. หากsourceauditหรือvendorprocurementล่าช้าให้เลื่อนcalendar ไม่ข้ามgate ไม่รวมlegacyCWFmigration

## Acceptance and learning gates

Stage0 3–5weeks: ≥30nonCWF completedjobs, ≥3externalconditionalletters specifyprice/deliverables/startdate/cancelterms, ≥2providers repeat≥3jobs. Paidreceiptsมีน้ำหนักกว่าlettersถ้ากฎหมายพร้อม; shadowinvoiceไม่ใช่WTP และคืนเงินcommitmentตามtermsถ้าไม่build. ไม่ขอprepayเป็นเงื่อนไขเดียว

Stage1 privatealpha≤5providers, ≤10newbookings/day และไม่เกิน70%staffcapacityจากmeasuredminutes (ใช้ค่าต่ำกว่า). Syntheticendtoendก่อนข้อมูลจริง. Exit: allP0 security/integrity testsผ่าน, restoredrill, no unresolvedcritical/high exploitablefindings, namedchecker, realdata/legalclearance, complete10supervisedordersหลังG2

Stage2 invite: ≥50completed nonCWF orders forlearning (not statisticalproof), ≥3providersactuallypay firstinvoice, ≥2continue secondcycle, grossfee leakage≤10%, baddebt≤5%, medianops≤15min/order andp90≤30min, economicCM2>0 measuredcohort, no unexplainedreconciliationdifference>24h. Thresholdsเป็นmanagementtargetsไม่observedfacts. ถ้าfails2consecutivecohorts/months pausepaidacquisition andreprice/reducecost; noexpandzone/category

0seriousincidentsใน50งานไม่พิสูจน์risk<3%; สถิติ0/50 two-sided95%upperประมาณ7.1%, ต้องอย่างน้อย122independentobservationsที่ไม่มีเหตุจึงupper≤3%; dependence/underreportingทำให้ข้อสรุปอ่อนลง. Safetycaseเดียวร้ายแรงยังหยุดตามseverityได้

## Completion definition

Storydone = reviewedartifact + positive/negative integrationresults + audit/metrics + accessiblemobileflow + recoveryprocedure + policytextapprovedwhereapplicable. Featureflagdefaultoff untilgate; acceptancebyProductไม่overrideSecurity/Financezerotolerance. [Blueprint](FINDFIX_MASTER_BLUEPRINT_V2_0.md) เป็นbehaviorcontract และ [Test Plan](FINDFIX_SECURITY_FINANCE_TEST_PLAN.md) เป็นหลักฐานก่อนเปิด ไม่ใช่งานที่ทำแล้ว


## Acceptance clarification 2026-11-15

B05 รวม travel BUFFER หลังจบงานและ CAL-07, B07 รวม change ที่ apply ไม่สำเร็จและ DOM-11, B08/B09 รวม PAUSED/ABORTED/NO_SHOW กับ late acceptance ตาม DOM-10/12, B10 รวม credit หลัง paid ตาม FIN-10 และ B11 รวม provider notification ambiguity ตาม EVT-05 ทั้งหมดเป็นความครบถ้วนของ stories เดิม Estimate ยังเป็นช่วงสมมติที่ทีมต้องยืนยันก่อนผูกพันวันส่งมอบ
