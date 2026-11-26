# FINDFIX SECURITY & FINANCE TEST PLAN

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

2026-11-12 • **สถานะทุก case = NOT RUN**. เอกสารเป็น executable-style acceptance plan ไม่ใช่testresult ไม่มีapplicationcodeในรอบนี้

Environment: PostgreSQL17จริงพร้อมpgcrypto/btree_gist, production-equivalent grants/RLS, testidentitytenantA/B/CWF, samephysicaltechnician2orgs, customerX/Y, maker/checker/owner/breakglass roles, syntheticPII, fakebank/PSPsandbox events. Testharnessในอนาคตต้องควบคุมclock, transactionbarrier, networktimeoutและcrashpoints; ไม่ใช้SQLiteแทนPGconstraint

Evidenceทุกcase: runID/builddigest/migrationversion/policyversion/seedIDs/redactedrequestresponse/DBassertions/auditIDs/เวลา/ผู้ตรวจ; ห้ามบันทึกsecrets. P0failหนึ่งข้อ blockG2/G3; Stage3cases blockG4เท่านั้น. เจ้าของsecuritycases=SecurityLead, calendar/domain=CommerceLead, finance=FinanceLeadร่วมQA, ops=On-call. แยกผู้พัฒนากับผู้acceptcriticalผล

## Security — P0 unless marked

| ID | Given / When | Then: measurable pass condition |
|---|---|---|
| SEC-01 | A/Bมีorder; Aเรียกread/update/exportด้วยBIDผ่านAPIและdirectruntimeDB | 0rows/403ตามcontract, Bไม่เปลี่ยน, denialauditไม่มีPII |
| SEC-02 | Runtimeไม่owner; queryviewsทุกตัวรวมjoinedview | tenantfilterยังทำงาน, rolecatalogไม่มีBYPASSRLS/CREATE/TRUNCATE, FORCEครบtenanttables |
| SEC-03 | commerce roleพยายามSELECTprovider_osCRMผ่านview/helper/search | deniedทุกpath; publicprojectionเฉพาะallowlistedfields; security_invokerไม่ให้สิทธิ์ใหม่ |
| SEC-04 | signedcontextA; เปลี่ยนorg/user/expiry/GUC/signature | transactiondeniedก่อนอ่านข้อมูล; 100mutationsทั้งหมด0leak |
| SEC-05 | contextsignedในtransaction1; replaytransaction2/backend2/expired/pooledrequest | allreplaysdenied; 1,000alternatingpoolrequestsไม่มีcontextcarryover |
| SEC-06 | techถูกremoveจากorgAระหว่างsessionยังactive | nextcommand/assetrequestdenyA; orgBที่ยังmemberทำงานได้; sessioncacheinvalidated |
| SEC-07 | workerปลอมorg_scope/objectIDจากqueuepayload | reauthorizeagainstsource; crossorgpayloadquarantine, 0effect |
| SEC-08 | customerขอexport, supportcase-scopedgrant, analyticsaggregate<10 | exportไม่รวมผู้อื่น/privateCRM, grantหมด30min, smallgroupsuppressed |
| SEC-09 | makerสร้างcreditแล้วapproveด้วยตน/aliasrole; rootbreakglassattempt | makercheckerdeny_sameperson; rootaccessalert+externalaudit, no claimroottechnicallyimpossible |
| SEC-10 | presignedURLหมด60sec/ส่งต่อก่อนexpiry, overwriteoriginal, maliciousupload | expiredURLdeny; acknowledgebearerwithinTTL; overwriteblocked; malwarequarantine; hashchangeidentified |
| SEC-11 | CWFuserขอcompetitorcustomers, founderจัดranksecret, CWFcaseassignedself | 0privateaccess, rankreasonloggedsamepolicy, conflictedreviewerblocked |
| SEC-12 | stolenpassword/recovery/newbankdetails | privilegedactionrequiresMFA+stepup; sessionrevoke, changealert+reverification; SMSaloneinsufficient |

## Calendar — P0

| ID | Given / When | Then |
|---|---|---|
| CAL-01 | 200simultaneousconfirmationssameperson/sameinterval | exactly1confirmedallocation/order; others409/expired; no partialteamallocation |
| CAL-02 | privatejob+marketplacejob+anotherorg sharephysicalperson race | atmost1activeoverlap acrossallchannels/orgs; opaqueconflict containsnoothercustomerdata |
| CAL-03 | holdexpireswhileconfirm/sweeperrace, workerdown10min | eitherconfirmedbeforeexpiryunderlock or expired, neverboth; stalledexpiryconservativeblocked; lazyexpiryrecovers |
| CAL-04 | acceptedreschedule newslotcollides | rollbackoldslot/order intact; notificationnotemitted; successcase swapsatomically |
| CAL-05 | two-personteam sortedlock, reversedrequests, onepersonunavailable | nohalfbooking; deadlock boundedretry samekey; allpersonconstraints hold |
| CAL-06 | adjacentintervals with30mintrailingbuffer, overrun, dayend17:00 | boundaryexactlyendallowed; insidebufferdenied; overrunconflictcase notconstraintbypass; outofhoursdenied |

## Domain and disputes

| ID / priority | Given / When | Then |
|---|---|---|
| DOM-01 P0 | quotev1accepted; providerchangesv2; customersubmitsoldversion | immutablev1retained; staleconflict; acceptedtotalcannotchange |
| DOM-02 P0 | changeacceptedbutextra timeunavailable or duplicatedapply | all-or-nothingamount+calendar; atmost1apply; originalscopepreservedonfailure |
| DOM-03 P0 | proposeelectricalrepair/unsafeheight/upsellexcludedfrompilot | commandrejected, safetystoproute, nofreeformpriceworkaround |
| DOM-04 P0 | completiontimer48hnoresponse | COMPLETED_UNCONFIRMED, noautoPAID/revieweligibility/customerwaiver |
| DOM-05 P0 | uploadfakepaymentslip/cashclaim | providerreportedonly; customerconfirmnotbankverified; noPSPsettlemententry |
| DOM-06 P0 | caseopenedafteracceptance/pausedprovider/nonpayment | caseallowed; servicestatepreserved; moneyadjustmentrequiresownauthority |
| DOM-07 P0 | evidenceedited/corrected aftercaseopen | newversion+hash+author, originalretainedunderjustifiedhold; auditcomplete |
| DOM-08 P0 | feepolicy/retention/cancellationpolicyupdated | existingcontractsnapshotunchanged; futureordersgetnewversion; auditableeffective_at |
| DOM-09 P1 | Androidlowbandwidth, duplicatebutton, browserback, expiredsession | draftsafe, serverconfirmedstateclear, nofakeconfirmation, keyboard/screenreadercriticalflowusable |

## Finance — Stage1 P0

| ID | Given / When | Then |
|---|---|---|
| FIN-01 | ServiceVerified duplicate/outoforder20times | exactly1FeeAccrual perorder/policy; total150exVATscenario once |
| FIN-02 | providerfalsecancelsafterservice, incompletejob, genuinecreditedcase | startedjobcannoterasefeeeligibility; evidencebasedreview; cancelledunservednoaccrual |
| FIN-03 | issuedinvoice directUPDATE/DELETE, sameperiodissue retry | mutationdenied, oneinvoiceunique, correctionscreditnoteonly |
| FIN-04 | partialcredit/partialpayment/overdue/residualzero withmakerchecker | totalsreconcileoriginal−credit−payments, noovercredit; independentapprovalrequired |
| FIN-05 | ownfeePSPrefundtimeout afterexternalaccepted; retriedrequest | UNKNOWN thenlookupreconcile; singleexternaloperation; nevernewkeyblindly |
| FIN-06 | webhookpaid butamount/currency/accountmismatch, bankdepositunreferenced | noautoPAID; suspense+alert; exactlink required, 0unexplaineddifferencebeforelaunch |
| FIN-07 | missing/duplicatebankstatementrows, PSPfee/VAT/WHTcertificate | threewayreconseparatesfees/tax/timing; duplicateallocationdenied; WHTassetnotexpense; unexplained>24hblockslaunch |
| FIN-08 | customerpaysprovider1200 andFindFixfee150 | 1200notFindFixcash/payable; onlyownfeeAR, noescrow/payoutendpoint enabled |
| FIN-09 | due7days+7pastdue/exposure>1500incltax | newleadsblocked, existingjob/caseaccesspreserved, appealroute, nocustomerpenalty |

## Events / integrations — P0

| ID | Given / When | Then |
|---|---|---|
| EVT-01 | crashbeforecommit/aftercommit/beforesend/afterexternalACK | business+outboxatomic; retryatleastonce, onlyonebusinessnotificationeffectkey |
| EVT-02 | duplicatemessages/outoforderaggregateversion/poisonpayload | duplicateignored, gapsreloadcurrentstate, poisonDLQafterboundedretrywithaudit |
| EVT-03 | forgedsignature/5minstalevalidsignature/providerAPIdown/noPSPretry | forgeddeny; stalequarantineandcanonicalcatchup; durableinboxACKbeforelookup; pollingfindsmissingevent |
| EVT-04 | LINEdown24h, notificationduplicatecallback, recipientleavesorg | bookingtruthunchanged, fallbackdisplay/support, revokedrecipientnoleakedmessage; queueagealert |

## Fraud and operations

| ID / priority | Given / When | Then |
|---|---|---|
| FRD-01 P0 | sameprovider/customerlinkedaccounts fabricatejobs/reviews | eligibilityquarantine, graphsignalcase, noautomaticpublicreview/subsidy |
| FRD-02 P0 | legitimatehouseholdsharedIP or repeatedcustomer | noautomaticban solelyIP; contextualreviewandappeal |
| FRD-03 P0 | falseclaim/refusal/no-showdispute + appeal | bothpartiesevidence, reasoneddecision, differentreviewer, refundobligationnotfalselypaid |
| FRD-04 P0 | CWFcase/recoveryfundclaim/selfchecker/repeatedlinkedclaims | conflictedreviewerexcluded; fundoffdeniespayment; fundedcapchecksindependent; legalrightsnotcapped |
| OPS-01 P0 | restoreprodbackupintostaging withqueuedmessages/moneyjobs | egressdeny+externaldispatchoff+no prodkeys, **0externalmessages/charges** |
| OPS-02 P0 | deleteuserthenrestoreolderbackup | independenttombstonereplayedbeforeaccess, nodeletedPIIresurrected, auditableexceptions |
| OPS-03 P0 | recoverDB+objects+keys+identitymappinganddeletionledger | measuredRPO≤15min/RTO≤4h, moneyfromexternalrecordsreconciledbeforeenable; notacceptlostfinancialeffects |
| OPS-04 P0 | deploybadappversionafterexpandmigration | oldcompatibleapprestoredbydigest, schemaforwardfixplan, nodestructiverollback |
| OPS-05 P1 | 20concurrentnormalusers +200slotrace, workerrestart | p95booking<1.5s atnormal20load, public<800ms;5xx<1%;racecorrectnessregardlesslatency |
| OPS-06 P0 | propertydamage/unsafeheight/workerinjury outsidehours | workstop, humansafetyescalation, displayedhoursaccurate, preserveevidence, nofalse24/7promise |
| OPS-07 P0 | missingdailyrecon/queue>5min/safetycase/tenantleakalert | namedowner+backupreceives, freezeaffectedflow, incidentlogandcommunicationdraft |
| OPS-08 P1 | opsminutesexceedcapacity or cashforecast<13weekobligation | newacquisition/capadjustmentdecision recorded; notsilentlyoverbookstaff |

## Stage3 future tests — NOT IN STAGE1 / NOT AUTHORIZED

| ID | Given / When | Then beforeG4enable |
|---|---|---|
| S3-01 | unbalancedjournal/crosscurrency/UPDATEpostedentry | DBcommitfails; postedledgerimmutable; reversalonly |
| S3-02 | two payoutworkerssameentitlement | atomicreserveonce, uniqueintent, noavailablebalancebelowallowedfundedlimit |
| S3-03 | PSPacceptedpayoutthenconnectiontimeout | UNKNOWN, canonicallookup, exactlyonepayout; nosecondintent |
| S3-04 | fullrefundafterpayout/recipientclosed/chargeback | payable/receivable/reserve/lossproperjournal; noliquidityinvented; fundeddeficitroute |
| S3-05 | refundandchargebackcollide/duplicatewebhook/manualdashboardrefund | distinctexternalclaimslinked, preventdoubleinternalrefund, reconcileallcashmovements |
| S3-06 | restoreloseslast15min ofmoneyoperations | reconstructexternalIDs/reconcilebeforewrites; outboundoffuntilchecker; zero unexplainedbalances |

## Release evidence bundle

QAจัดtestmatrix CSVหรือtestreportภายหลังใส่status/time/link ไม่แก้NOT RUNในเอกสารนี้ให้เป็นPASSโดยไม่มีrunจริง. G2ต้องSEC/CAL/DOM/FIN applicablemanualbank/EVT/FRD/OPS P0ทั้งหมด; PSP-specificทดสอบก่อนenableadapter ไม่บล็อกmanual-ownbillingถ้าถูกกฎหมาย. G3ต้องP1 usability/loadและrealoperatingreconciliationด้วย. Securityexceptionที่กระทบtenant/money/safetyห้ามwaiveเพราะdeadline. พบissueเปิดticketowner+retestaffectedcases ไม่rerunทุกอย่างโดยไม่มีเหตุ

Specificationauthority: [Master Blueprint](FINDFIX_MASTER_BLUEPRINT_V2_0.md) • Gates: [Build Plan](FINDFIX_BUILD_AND_RELEASE_PLAN.md)


## Cases เพิ่มจากการตรวจทานวันที่ 15 พฤศจิกายน 2569

ทุก case ต่อไปนี้เป็น P0 และ NOT RUN

| ID | Given / When | Expected result |
|---|---|---|
| CAL-07 | งานจบ09:45แต่ busy_end_at11:00 แล้วมีคนขอ10:00 | allocation BUFFER ยังคงบล็อกถึง11:00, งานใหม่ชน constraint การแก้เวลาโดย dispatcher ต้องมี audit และตรวจ buffer |
| DOM-10 | หยุดงานกลางคันเพราะอันตราย แล้วกลับมาทำไม่ได้ | PAUSED → ABORTED, มี case และหลักฐาน, ไม่มี automatic completed fee, future visit ใช้ booking ใหม่ |
| DOM-11 | ยอมรับ change แต่ resource capacity ชน หรือส่ง consent ซ้ำ | ไม่มีราคาใหม่ที่มีผลครึ่งหนึ่ง, APPLIED หรือ SUPERSEDED ชัดเจน, ไม่มี delayed silent apply |
| DOM-12 | ลูกค้ายืนยันภายหลัง48h หรือร้องเรียนขณะยัง UNREPORTED | late acceptance ทำได้และ fee ไม่ซ้ำ, case เปิดได้, unresolved verification ไม่สร้าง review อัตโนมัติ |
| FIN-10 | paid invoice ถูก credit บางส่วนหรือเต็มจำนวน | net due, payment allocation, unapplied credit/refund payable กระทบยอดได้ ไม่มี refund status สำเร็จจากการออก credit อย่างเดียว |
| EVT-05 | messaging provider รับข้อความแล้ว worker ตายก่อนACK | หากไม่มี provider idempotency อนุญาต documented duplicate notification แต่ห้าม duplicate booking/fee; incidentและretryมี message ID เดิม |
