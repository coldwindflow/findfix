# FINDFIX LEGAL & PSP EVIDENCE PACK

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

As-of2026-11-12 Asia/Bangkok. **ไม่มี legal signoff, accountant signoff, PSP account approval หรือ live payment test ในหลักฐานที่ได้รับ**. Publicdocumentationยืนยันเพียงเนื้อหาที่เผยแพร่ ไม่ยืนยันสิทธิ์บัญชีFindFix. เอกสารนี้ไม่ใช่คำรับรองทางกฎหมาย

## 1. Verified source register

| Source | VERIFIED-EXTERNAL ที่จำกัดขอบเขต | ไม่ได้พิสูจน์ |
|---|---|---|
| S01 [PostgreSQL17 CREATE VIEW](https://www.postgresql.org/docs/17/sql-createview.html) | defaultviewใช้สิทธิ์owner; security_invokerเปลี่ยนการตรวจสิทธิ์underlyingrelationsเป็นinvoker | viewเป็นprivacyboundaryอัตโนมัติ หรือผู้เรียกไม่ต้องมีunderlyingprivileges |
| S02 [PG17 Row Security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) | ownerปกติbypass; FORCEใช้กับowner; superuser/BYPASSRLSยังbypass และTRUNCATEไม่อยู่ในRLS | RLSกันcloudrootหรือทุกSQLcommand |
| S03 [PG17 Range Types](https://www.postgresql.org/docs/17/rangetypes.html) | exclusionconstraint+GiST/btree_gistใช้กันoverlapตามresourceได้ | implementationของFindFixถูกต้องแล้ว |
| S04 [Stripe Thailand marketplaces](https://support.stripe.com/questions/stripe-thailand-support-for-marketplaces) | publicpageระบุข้อจำกัดseparatecharges/transfers, topups, Thai-to-Thaiapplicationfees และบางindustryที่Stripeรับlossliability | FindFixสมัครได้/industryapproved/feeallocationหรือescrowรองรับ |
| S05 [Omise webhooks Thailand](https://docs.omise.co/api-webhooks/thailand) | มีsignatureverification; ไม่รับรองretryทุกevent และแนะนำqueryEventsเมื่อพลาด | exactlyonceหรือwebhookจะมาครบเอง |
| S06 [Omise transferring funds](https://docs.omise.co/transferring-funds/thailand) | อธิบายrecipientverification/activationและtransferflow | สิทธิ์ถือเงินแทนลูกค้า, splitescrowหรือdelayตามserviceacceptanceของบัญชีFindFix |
| S07 [Omise hold FAQ](https://docs.omise.co/how-long-does-omise-hold-my-money/thailand) | FAQระบุholdingperiod7daysในบริบทที่หน้าอธิบาย | ทุกrail/ทุกบัญชีใช้7days หรือ7daysเท่ากับescrow |
| S08 [BOT Payment Act oversight](https://www.bot.or.th/th/our-roles/payment-systems/payment-act-oversight.html) | มีการกำกับประเภทบริการชำระเงินภายใต้กฎหมายระบบการชำระเงิน | จัดประเภทFindFixได้จากชื่อfeatureเพียงอย่างเดียว |
| S09 [BOT payment FAQ](https://www.bot.or.th/th/our-roles/payment-systems/payment-act-oversight/payment-faq0.html) | การเป็นตัวแทนต้องพิจารณาขอบเขตแต่งตั้ง/บริการผู้ประกอบธุรกิจ | ใช้PSPแล้วได้รับยกเว้นหน้าที่ทุกเรื่อง |
| S10 [ETDA DPS laws](https://www.etda.or.th/th/regulator/Digitalplatform/law.aspx), [FAQ](https://www.etda.or.th/th/contact/faq/Digital-Platform.aspx) | มีข้อกำหนดแจ้งข้อมูล/หน้าที่แพลตฟอร์มและเงื่อนไขการใช้ | FindFixอยู่นอกscopeเพราะเล็กหรือขายบริการ; ต้องวินิจฉัยentity/scale/typeจริง |
| S11 [PDPA statutory text—government copy](https://law.prd.go.th/th/file/get/file/20231122b19b536a4647f29a6d99e228909779b4120136.PDF) | ม.26ครอบคลุมข้อมูลอ่อนไหวรวมประวัติอาชญากรรม; ม.33เรื่องลบ; ม.37/40หน้าที่controller/processor; ม.37(4)breachnotificationตามเงื่อนไข | consentเดียวครอบทุกpurpose หรือการเก็บบัตร/ประวัติอาชญากรรมทำได้เสมอ |
| S12 [Revenue Department VAT registration](https://rd.go.th/7061.html) | ระบุเกณฑ์ทั่วไปยอดรายรับเกิน1.8m/yearและกำหนดจดทะเบียนภายใน30daysตามเงื่อนไข | FindFixฐานภาษีเป็นGMVหรือfeeแน่นอน, VATstatusของCWFเท่ากับFindFix |
| S13 [RD new laws listing](https://www.rd.go.th/23/page-3.html) | พบรายการพ.ร.ฎ.807/2569ต่อเวลาลดVATถึง30Sep2570 | ลิงก์ฉบับเต็มredirectระหว่างตรวจจึงยังไม่ใช้ยืนยันรายละเอียดอัตรากับบัญชีFindFix; model7%เป็นASSUMPTION |

แหล่งเทคนิคอ้างอิงรุ่นPG17ที่เลือก ไม่ใช้เอกสารcurrentแบบversionลอย. ตรวจpublicpagesแล้ว ณวันที่นี้; quotes/termsอาจเปลี่ยนต้องเก็บsnapshot/dateและcontractversionก่อนgo-live. ไม่อ้างPSPpriceจากหน่วยสมมติในfinancialmodel

## 2. Evidence register — เจ้าของและ gate

| ID / owner | คำถามที่ต้องตอบอย่างเจาะจง | Written evidence ที่ยอมรับ | Currentstatus / gate |
|---|---|---|---|
| E01 LegalLead+Founder | ใครเป็นคู่สัญญาบริการ? FindFixเป็นagent/platform/principalในแต่ละpurpose? ลูกค้าจ่ายร้านหลังงานทำให้FindFixยังรับผิดอะไร? | moneyflowdiagram+termsmarkedup+legalmemoลงชื่อ/วันที่scopepilot | BLOCKERก่อนrealconcierge G0; ไม่บล็อกsyntheticplanning |
| E02 FinanceLead+PSPrelationship | ownfee150ที่ร้านจ่ายรับผ่านbank/PSPใคร merchant? account/entity/industry/railapproved? | bankownershipproof; PSPownbillingcontractถ้าใช้; exactfees VAT/chargeback/refundterms | BLOCKERก่อนrealfee G3หรือStage0feeทดลอง; manualbankได้เมื่อกฎหมาย/บัญชีพร้อม |
| E03 Legal+Ops | warranty/consumerremedies/no-show/cancel/falseclaims/propertydamage/injury และfund5kเป็นinsurance/guaranteeหรือไม่? | approvedterms+incidentpolicy+insurancequote/scopeหรือexplicituninsuredriskapproval | BLOCKERก่อนrealservice; fundoffจนอนุมัติ |
| E04 PrivacyLead | controller/processorต่อpurpose, lawfulbasis, sensitiveverification, DPA/transfers/retention/DSAR | RoPA/purposematrix, notices, DPA, vendorlist, retentionmatrix, breachrunbook | BLOCKERก่อนrealPII G0/G2; syntheticdataใช้ได้ |
| E05 Legal | ETDA DPS scope/entity/thresholds/noticeประเภทใดและdeadlineอะไร? | counselapplicabilitymemo+filingreceiptถ้าต้องยื่น หรือเหตุผลไม่เข้าscope | BLOCKERก่อนpublic/inviteactivityที่เข้าscope ไม่เดาthresholdเอง |
| E06 Accountant | feeเป็นรายได้ใคร, VATregistration/taxpoint/inclusivepricing/WHTpayer-rate/certificate/eTax/creditnote/retention? | signedtaxmatrix+documentexamples+chartofaccounts+remittancecalendar | BLOCKERก่อนinvoiceจริง; shadowdocumentติดป้ายsimulation |
| E07 Ops+Legal | ล้างแอร์ขอบเขตนี้มีcredential/สถานะแรงงาน/safetyinsuranceหน้าที่ใด? ใครอนุญาตเข้าคอนโด? | serviceboundaryreview, independentprovidercontract, safetychecklist, requiredcredentialproof | BLOCKERก่อนonsitepilot; excludedworkไม่ขายผ่านchangeorder |
| E08 Founder+Trust | CWFcaseใครreviewอิสระ? makercheckerคนละคนจริงหรือไม่? | namedpersons, conflictdeclaration, accessmatrix, appealagreement | BLOCKERก่อนrealcase/credit; ไม่ใช้roleสองชื่อคนเดียว |
| E09 Tech+Privacy | managedhostPG17extensions/PITR/region/DPA/export/authMFA/egresscontrolรองรับจริง? | writtenquotecapabilitymatrix+sandboxcapabilityresults+contract | BLOCKERก่อนG1procurementcommitment และrealdataG2 |
| E10 Finance+Legal+PSP | Stage3 fundsflowได้รับอนุญาตครบหรือไม่? | packหัวข้อ3พร้อมaccount-specificapproval/liveenablement | BLOCKER G4เท่านั้น; ไม่บล็อกStage1directflow |

เจ้าของเป็นตำแหน่งยังไม่ใช่บุคคลที่รับงานแล้ว FND-02ต้องassignชื่อ+backup+due date. Evidenceสถานะผ่านต้องมีผู้ออก/วันที่/expiry/scope/ไฟล์/ผู้ยอมรับ ไม่ใช้คำว่า“คุยแล้วน่าจะได้”แทนเอกสาร

## 3. Stage3 PSP questionnaire ที่ส่งให้ผู้ให้บริการได้

1. นิติบุคคลFindFixและหมวดhome AC cleaning/marketplaceได้รับอนุมัติหรือไม่? ประเทศplatform/connectedprovider/customerที่อนุญาตและข้อจำกัดindustry/lossresponsibilityคืออะไร?
2. ระบุflowที่อนุญาตพร้อมmerchantofrecord/statementdescriptor/คู่สัญญาแต่ละส่วน ใครรับเงินลูกค้าและใครเป็นเจ้าของยอดคงค้าง?
3. มีescrowตามกฎหมายหรือไม่? หากไม่มี ใช้คำใดได้บ้าง? split, applicationfee, separatecharge/transfer, delayedpayoutรองรับ**บัญชีนี้**หรือไม่ และเวลา/เงื่อนไขสูงสุดเท่าใด?
4. ระบุKYC/KYB/AMLและsanctionsหน้าที่แต่ละฝ่าย, recipientverification/activation/changebank, submerchantapproval และข้อจำกัดผู้รับบุคคลธรรมดา
5. เงินsettleเมื่อใดตามrail/businessday/holiday/reserve? ใครรับnegativebalance, chargeback, fraudloss? มีtopupได้หรือไม่และช่องทางใด?
6. refundpartial/multiple, refundafterpayout, transferreversal/clawback และการคืนเมื่อbalanceไม่พอทำอะไรได้/ไม่ได้? จำนวนเงินสำรองและสิทธิ์หักบัญชีมีสัญญาใด?
7. payoutidempotency scope/retention, requestlookup, UNKNOWNrecovery, eventIDs, signature/timestamp, retry/polling/catchup และreportexportรองรับอย่างไร?
8. ส่งfeequoteแยกcard/QR/banktransfer/transferout/fixedfee/VAT/refund/chargeback/currency/reserve พร้อมminimum/monthlyfees; ห้ามใช้ราคาmarketingแทนaccountquote
9. ข้อกำหนดevidence/chargebackdeadline/supportSLA/incidentescalation/providertermination/frozenfunds/customercomplaintคืออะไร?
10. ลงนามflowdiagram+responsibilitymatrixและอนุญาตtestplan: sandboxbehaviorก่อน แล้วsmallliveโดยได้รับอนุมัติต่างหาก ไม่ทำliveในรอบเอกสารนี้

## 4. Data purpose matrix ที่ส่งcounsel

| Purpose | Proposedroles / lawfulbasisต้องยืนยัน | Minimumdata / proposedretention |
|---|---|---|
| Marketplacebooking | FindFixcontroller; contract-relatedbasisให้review | identity/contact/address+acceptedquote; operational24months |
| ProviderprivateOS | providercontroller, FindFixprocessorตามinstructions | privatecontacts/jobs; contractretention+exit/delete |
| Verification/fraud | FindFixcontroller; legitimateinterest/legalbasisต้องassess, sensitivechecksแยก | verificationresult, minimizeddocs; raw30daysunlessjustifiedhold |
| Billing/tax | FindFixcontroller | invoices/bankreferences/WHTcertificates; provisional5years pendinglaw |
| Marketing | separatepurpose/consentwhereapplicable, noforcedbundle | optin/channel/withdrawal; stoponwithdrawal |
| Security/audit | FindFixcontroller, proportionalriskbasis | maskedlogs180days, privilegeaudit24months |

PDPA breachrunbookให้ประเมินทันทีเมื่อawareness; ม.37(4)มีเงื่อนไขแจ้งโดยไม่ชักช้าภายใน72ชั่วโมงเท่าที่ทำได้และข้อยกเว้นความเสี่ยง พร้อมหน้าที่ต่อdatasubjectกรณีเสี่ยงสูงตามกฎหมาย ไม่ใช้72ชั่วโมงเป็นเวลารอก่อนเริ่มตอบสนอง. Counselยืนยันdetails/authoritycontactsก่อนrealdata

## 5. Gate separation

อนุมัติarchitectureไม่เท่ากับอนุมัติกฎหมาย. Realconciergeแม้ไม่เขียนcodeยังมีprivacy/consumer/onsitesafetyหน้าที่ จึงต้องE01/E03/E04/E07ตามscopeก่อนเริ่ม. Researchinterviewใช้minimalconsentnotice. Buildsyntheticต้องผ่านFND/G1แต่ไม่ต้องซื้อescrowPSP. Ownfeeinvoiceใช้E02/E06โดยไม่ต้องมีStage3settlementcontract. G4หลักฐานขาดให้ปิดfeatureintegratedmoney ไม่หยุดบริการdirectที่ผ่านgateของตัวเอง

Related: [Founder Decisions](FINDFIX_OPEN_DECISIONS_FOR_FOUNDER.md), [Build Plan](FINDFIX_BUILD_AND_RELEASE_PLAN.md), [Financial Spec](FINDFIX_FINANCIAL_MODEL_SPEC.md)


## Verification update 2026-11-15

ตรวจ S02 PostgreSQL17 RLS, S04 Stripe Thailand marketplace restrictions และ S05 Omise webhooks ซ้ำจาก URL ทางการข้างต้นแล้ว ยังคงใช้หลักฐานเหล่านี้เฉพาะขอบเขต public documentation สถานะ account-specific approval ของ FindFix ยังไม่มีหลักฐาน ส่วนแหล่งกฎหมายอื่นคงวันตรวจเดิม12พฤศจิกายน2569และต้องให้ผู้รับผิดชอบยืนยัน applicability ก่อน gate ที่กำหนด
