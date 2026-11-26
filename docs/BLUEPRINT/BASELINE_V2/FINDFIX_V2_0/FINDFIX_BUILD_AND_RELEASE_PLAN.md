# FINDFIX BUILD & RELEASE PLAN

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

2026-11-12 • **ยังไม่เริ่มเขียนapplicationcode ไม่Deploy ไม่ทดสอบlivepayment**. วันที่ด้านล่างนับจากfounderอนุมัติStage0และตั้งowner ไม่ใช่นับจากวันที่สร้างรายงานโดยอัตโนมัติ

## 1. Team and controls

Founder/Product1 accountable scope/budget; Engineers2 fulltime; QA/UXparttime; Ops1+namedbackup; Finance makerกับindependentcheckerคนละคน; externallegal/accountantตามscope; Securityreviewerexternalก่อนrealalpha. บางคนรับหลายตำแหน่งได้แต่ห้ามmakercheckerคนเดียวหรือCWFconflictedreviewer. หากคนไม่พอจำกัดnewbookingsและเลื่อนlaunch ไม่แก้policyให้selfapprove

Monthlyloadedplanning230k ตาม [Financial Model](FINDFIX_FINANCIAL_MODEL_SPEC.md). Stage0cap90k; Stage1cap612k; Stage2cap450k; totalceiling1.152m ยังไม่approved ไม่รวมStage3, insurancepremiumunquoted, majorlegalcaseหรือguaranteeliquidity. ค่าใช้จ่ายผูกพันเป็นphase ไม่เปิดงบทั้งก้อนเพราะลงนามarchitecture

## 2. Gate register

| Gate | Entry / required evidence | Decision / owner | Failure action |
|---|---|---|---|
| G0 Safe discovery / concierge | FND01–02defaultsapprovedforStage0; legal/privacy/safetychecksE01/E03/E04/E07ก่อนrealservice; minimalresearchnotice | Founder+Ops+Legal เปิดเฉพาะscopeที่cleared | interview/syntheticplanningต่อได้; realPII/serviceหยุดจนclear |
| G1 Approve limited build | 30externalcompletedjobs;3externalconditionalletters;2providersrepeat≥3; FND01–05recorded; fundedStage1+13weekcashplan; namedteam/checker; E09capabilityquote | Founderbudget+Productevidence+Techreadiness | week5ไม่ผ่าน→stop/pivot ไม่autoextend; noimplementationauthorization |
| G2 Real private alpha | S1coreimplemented; allapplicableP0tests; restoredrill; E01/E03–09asapplicable; stafftraining+recoveryfundoffunlessapproved | Security+Ops+Finance+Founder | syntheticdemoonly; fixfailures |
| G3 Invite marketplace | 10supervisedorders, P1load/UX; ownbillinglegalE02/E06; dailyrecon; 50orderlearningcohort/3payingproviders/2secondcycle beforeexpansion; positiveCM2measured | Product+Finance+Trust | invitelearningcapmaycontinueifboundedapproved; **noexpansion/paidgrowth** untileconomicgate; safety/moneyfailurestopaffectedflowimmediately |
| G4 Optional integratedpayments | signedlegalflow+accountPSPapproval+fundedreserve+S3tests/reconciliation+unitmodelpositive | Legal+Finance+Security+Founder | remainDirect; noescrow/split/payoutimplementationactivation |

G3แยกเปิดinvitelearningกับอนุญาตขยาย: G3aเปิดinviteเมื่อ10supervisedjobs+readinessครบ; G3bscaleเมื่อ50learningorders+paidcycles+CM2ครบ ทั้งสองยังอยู่Stage2; ห้ามวงจรที่ต้องมี50ordersก่อนเริ่มinviteโดยไม่มีทางเก็บข้อมูล

## 3. Stages and deliverables

| Stage | Duration assumption | Deliverables / exit | Budget |
|---|---|---|---:|
| 0 No-codeconcierge | 3–5weeks | signedterms, consentedspreadsheetlimitedaccess, manualslotmaster, priceletters, jobevidence, opsminutes, feeobjection/cohortlog, stopdecision | ≤90k |
| 1 Privatealpha build | 6–8weeks afterG1 | B01–16 core, threatmodelverified, tests/restore/CI, supervisedpilotafterG2 | 474–612k |
| 2 Inviteonly | 4–6weeks afterS1readiness | review/moderation, billingcollection, 50joblearning,2billingcyclesmayrequirelongerthan6weeks; economicdecision | 312–450k initialphase; extensionrequiresbudget |
| 3 Integratedmoney | notscheduled | onlyifG4business/legalcasewins; separateestimate aftercontract | excluded |

End-to-end13–19weeks plusgatewaits; monthlybilling2cyclesอาจยาวกว่าStage2nominalและต้องแจ้งก่อนผูกพัน. ไม่สัญญาว่าfullproductionภายใน90days. ธุรกรรมfeeจริงของStage0ต้องclearedE02/E06; ถ้าไม่พร้อมใช้priceletter/shadowinvoiceติดป้าย ไม่นับเป็นpaidconversion

## 4. Commitment experiment and stop rule

Evidencehierarchy: verbalinterest<conditionalletterwithprice/date<repeatedrealservice<actualfee/paidtrialreceipt<renewalwithoutsubsidy. วัดทั้งสองโจทย์: customerต้องการmarketplaceและproviderยอมจ่ายfee; OSinterviewแยกจากleadbenefit. Conditionalletterต้องบอกdeliverables, 150exVATassumption, invoiceterms, startcondition, cancellation/refundifany ไม่มีอ้างproductมีแล้ว

Week5 G1ไม่ครบ: ปิดbuildgate บันทึกwhy: demandweak →จำกัดdiscovery/partnerchannel; feeunacceptableแต่OSpaidtrialstrong →เสนอSaaSpivotตามADR001; supplyunsafe/unreliable →หยุดscope. ใช้งบStage0ที่เหลือเท่านั้น ไม่ยืดเรื่อยจนกลายเป็นbuild. Sample30เป็นlearningไม่statisticalmarketproof

## 5. Founder action plan 30/60/90

| Time | Actions / owner | Reviewable output |
|---|---|---|
| Days1–3 | Founderตอบ5decisions, assignrealnames, authorizeStage0only | signeddecisionrecord+cap+roles |
| Days4–10 | Legal/accountantpurposeandterms, Opsrecruit3–5externalproviders, Productinterviews | E01/E03/E04/E07memo, scopedservicechecklist, pricelettersdraft |
| Days11–30 | concierge30nonCWFjobsifcleared, trackminute/cancel/repeat, nocode | cohortsheet/evidence/feeobjections/weeklycash, preliminaryG1review |
| Days31–35 | finalG1stop/go, noautomaticapproval | gatechecklistsignedorstop/pivotmemo |
| Days36–60 | ifG1: B01–07 plusoutbox foundations; security/calendar integrationfirst | syntheticendtoend, forgedcontext/raceevidence, costsreview |
| Days61–90 | B08–16, externalassessment/restore, G2thenlimitedsupervisedjobs | privatealphareadinesspack; mayenterG3aifready, otherwiseboundedreplan |

Stage0foundercostsถูกนับแม้ทำเอง; ทีมวิศวกรไม่ถือว่าได้รับอนุมัติจ้างจากรายงานนี้. Procurementchoicesตัดสินตามchecklist ไม่ต้องarchitecturedebateใหม่; ถ้าextensionPG17/authorizationconstraintsไม่รองรับให้เลือกvendorอื่นในapprovedbudget

## 6. Operational launch checklist

- Namedstaffตาม roster ที่มีงบครอบคลุม โดย09–18ทุกวันเป็นเป้าหมายรอพิสูจน์ coverage และ backupพร้อมวันหยุด; customerUIแสดงhoursจริง; maximum10newbookings/dayและ≤70%measuredopscapacity ใช้ค่าต่ำกว่า
- Providerstandards/credential/accessinstructions; unsafeheight/electricalworkexcluded; incidentdrillpropertydamage/injury/no-show/CWFconflict
- Dailyownbillingreconciliation+ARaging, feeexposurecap1500incltax/provider; overdue>7daysหยุดnewleadsแต่ไม่ตัดexistingcase
- MFA, rootaccesslog, narrowbreakglassmax30min, independentreviewหลังuse; immutableauditและnoPIIlogs
- Backup/PITR/objects/deletionledgerrestoretimed; RPO15min/RTO4htargetผ่านจริงก่อนclaim; externaldispatchswitchoffbydefaultinrestore
- Notifytemplatesapproved, privacynotice/termscurrent, appealrevieweravailable, actualPSPaccountscopeverifiedbeforeadapterenable

## 7. Release / rollback / incident runbook

Releasecandidate immutableimage+dependencylock+migrationversion+testreport →stagingwithsyntheticdata →approvalbyTech+Ops; finance-sensitivechangeFinanceเพิ่ม →deploysmallcohortfeatureoff →smoketestwithoutrealmoneymutation →enableboundedfeature. Configfee/retention/legalcopyต้องversionและapproverเช่นเดียวกับcode

Rollbacktriggers: tenantleak/duplicatefinancialeffect/safetybypass=immediatefeaturefreeze; 5xx>2%5minหรือbookingp95>3s15min=rollbackappifreleasecaused; queue>15min=stopnewaffectedcommandswhileinvestigate. ThresholdsASSUMPTIONต้องtuneแต่integrityไม่waive. Rollbackappไม่ย้อนdestructivemigration; expandcontractcompatibilityrequired, DBforwardfixorincidentrestorewithreconcile

Incident: detect→declareseverity/incidentlead→containaffectedflow→preserveaudit→notifyinternalLegal/Finance/Ops→customer/providerfact-basedupdate→recoverisolated→reconcile→two-personenable→postmortemwithin5businessdays. BreachnotificationตามPDPAassessment ไม่เหมารวมว่าincidentทุกชนิดต้องแจ้งทุกคน. Unknownmoneystatusfreezeและlookup ไม่retrynewoperation

## 8. Release record template

เก็บReleaseID, scope, imagehash, schemaversion, policyversions, evidenceURLs, P0/P1results, knownrisks, rollbackdigest, staffingroster, approvalsname/time, featureflags, exposurelimits, nextreviewdate. Blankapproval=noapproval. ข้อกำหนดนี้พร้อมใช้วางแผน; repository/pipeline/testresultsยังไม่ได้สร้างในรอบนี้

**ARCHITECTURE DECISION: CLOSED FOR PLANNING / BLOCKED FOR BUILD** — ข้อเลือกเทคนิคปิดแล้ว แต่FND01–05, G1commitment/funding/namedteamและหลักฐานก่อนbuildยังไม่มีการลงนามครบ


## Coverage acceptance เพิ่มวันที่ 15 พฤศจิกายน 2569

ก่อน G2 Ops ต้องส่ง roster รายวันแสดงผู้รับผิดชอบและ backup พร้อมต้นทุนชั่วโมงจริง เป้าหมาย09–18ทุกวันต้องครอบคลุม63ชั่วโมงต่อสัปดาห์ ทีมฐาน ops1คนจ่าย156ชั่วโมงต่อเดือนยังครอบคลุมไม่ได้ด้วยตนเอง ให้ Founder ยืนยันค่าแรง/เวลาของผู้ช่วยใน FND-02 หรือเลือกวันทำการที่แคบลงโดยปรับข้อความ SLA ในหน้าจอและสัญญาก่อนรับงาน งบ230kเป็นฐานสมมติและต้องเพิ่ม coverage cost ที่ยังไม่รวมก่อนอนุมัติเปิดทุกวัน

ARCHITECTURE DECISION: CLOSED FOR PLANNING / BLOCKED FOR BUILD
เหตุผลที่ยังไม่อนุมัติ build คือ FND-01–05 และหลักฐาน G1 ยังไม่ครบ ส่วน coverage เป็นเกณฑ์ก่อนเปิดข้อมูลและบริการจริง G2
