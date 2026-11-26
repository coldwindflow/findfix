# FINDFIX FINANCIAL MODEL SPEC V2.0

ตรวจทานความครบถ้วนตาม Mandate อีกครั้งวันที่ 15 พฤศจิกายน 2569 • ข้ออนุมัติของเจ้าของยัง PENDING

2026-11-12 • CurrencyTHB • ทุกตัวเลขในแบบจำลองเป็น **ASSUMPTION ไม่ใช่ยอดขาย/ราคาPSP/เงินทุนที่เจ้าของยืนยัน**. คำนวณตรวจสูตรแล้วเท่านั้น ไม่ใช่ผลดำเนินงานจริง

## 1. เลือกโมเดลเดียวเพื่อทดลอง

DECISION: provider-invoiced successfee150บาท/งาน VAT-exclusiveหากมีหน้าที่; monthlyinvoice due7days. ลูกค้าจ่ายร้านหลังบริการ ไม่มีcustomerbookingfee. SaaS990/monthเป็นทางเลือกที่ทดสอบความต้องการภายหลัง ไม่สร้างbillingengineเพิ่มตอนนี้

| Model | รายได้ / ข้อดี | ข้อเสีย / การตัดสินใจ |
|---|---|---|
| Commission | %GMV; งานมูลค่าสูงให้รายได้สูง | ตรวจGMV/pricechange/เงินจริงยาก, offplatformและtaxprincipalrisk; DEFERจนevidence |
| Customerbookingfee | ราคาfixed เก็บก่อนอาจได้เงินแน่นอน | conversion/refund/no-show/merchantfees; 79บาทในR2ไม่approved; REJECTpilot |
| SaaS | recurring, ไม่ผูกการเก็บค่าช่าง | ร้านต้องเห็นOSvalueและrenew, onboarding/churn/CAC; DEFERbuild |
| Hybrid | กระจายรายได้ | doublechargingperception+support/taxcomplexity; DEFERจนแต่ละฝั่งviable |
| Provider successfee | ขายผลลัพธ์, postservice, ไม่รับservicefunds | leakage/debt/collection; เลือกpilotโดยมีstoprule |

## 2. Fixed costs และต้นทุนคน

| Monthly component | THB | ขอบเขต |
|---|---:|---|
| Engineers2×70,000 | 140,000 | loadedbudgetassumption รวมbenefitsโดยประมาณ ไม่ใช่salaryquote |
| QA/UX allocation | 20,000 | routineQA/design ไม่รวมexternalassessmentครั้งเดียว |
| Founderproducttime | 20,000 | economiccost; cashmodelสมมติจ่ายจริง |
| Infra/backup/monitoring | 12,000 | budgetenvelope ไม่ใช่vendorquote |
| Accounting/legal ongoing | 8,000 | routine ไม่รวมcaseพิเศษ/insurance |
| **Non-ops fixed** | **200,000** | ใช้กับeconomicCM |
| Ops1person | 30,000 | เพิ่มเป็นstepตามworkload |
| **Initial monthly fixed** | **230,000** | ใช้กับcashCMและstaffstep |

Opspaid156h/month×70%productive=109.2h=6,552min. Loadedcost/min=30,000/6,552=4.57875458. ต้องวัดเวลารวมroutinebooking, finance, no-show, complaint, callbacks; ห้ามนับเฉพาะcaseที่เปิดticketแล้วละเลยงานแชต

Economic contribution หักallocatedopslabor → เทียบnonopsfixed200k. Cashcontributionไม่หักallocatedlabor → เทียบ200k+30k×ceil(workminutes/6552). ห้ามหักค่าแรงต่องานแล้วหักops30kซ้ำ

## 3. Success fee formulas

Inputs f=feeexVAT, l=leakage, b=baddebt conditional on nonleaked, p=weightedcollectionpercent, k=fixedfee/invoice, q=jobs/invoice, m=opsminutes, a=customer+supplyCAC allocated/order. เลือกใช้weightedPSPเป็นscenarioเท่านั้น; finalต้องแยกrail/card/QR/bankพร้อมใบเสนอราคา

R=f(1−l)(1−b)

PSP=R×(1+v)×p+k/q; v=0.07จำลอง, fixedfee conservativelychargedทุกinvoicebatch ไม่มีการอ้างpriceจริง

Variableother=7/order: notifications4+storage1+expectedownfee refund/fraudloss2; **ไม่รวม**servicevalueที่ร้านรับเอง และไม่รวมrecoveryfundถ้ายังoff

CM_cash=R−PSP−7−a; CM_economic=CM_cash−m×30000/6552

Break-even เลือกinteger Qต่ำสุดที่ Q×CM_cash−200000−30000×max(1,ceil(Q×m/6552))≥0. เมื่อCM_economic≤0ไม่มีsustainableBE. มีstepfixedทำให้บางช่วงกำไรสลับขาดทุนตรงจุดเพิ่มคน ต้องดูcurveไม่ดูจุดแรกอย่างเดียว

| Input/result | Pessimistic | Base | Optimistic |
|---|---:|---:|---:|
| f | 120 | 150 | 180 |
| leakage l | 20% | 10% | 3% |
| baddebt b | 10% | 5% | 2% |
| p / k / q | 3.5% /5/5 | 1.75% /2/10 | 1% /0/20 |
| opsmin m | 30 | 15 | 8 |
| CAC/order a | 100 | 30 | 15 |
| Netexpectedrevenue R | 86.40 | 128.25 | 171.108 |
| Collectioncost PSP | 4.23568 | 2.60148125 | 1.8308556 |
| CM_cash/order | -24.83568 | 88.64851875 | 147.2771444 |
| Allocatedopslabor | 137.36264 | 68.68132 | 36.63004 |
| CM_economic/order | -162.19832 | 19.96720 | 110.64711 |
| FirststepBE orders/month | ไม่มี | 10,040 | 1,970 |
| Opsstaff atfirstBE | ไม่เกี่ยว | 23 | 3 |

BasecustomerCAC20/order +supplyCAC10/order โดยsupplyCAC1,200/(12months×10jobs/month/provider)=10 เป็นassumptionเรื่องproductiveproviderlife ไม่ใช่claimretention. หากchurn5%และ10jobs/month การsteady-statesupplyreplacementCAC=1200×.05/10=6 ไม่ใช่10; ใช้10แบบconservativepilot lifecycle และเปิดสองinputsแยก ห้ามใช้ทั้งสองพร้อมกัน

ข้อสรุป: firstBE10,040ต้องมี23opsและlikelyengineering/infra/salescostเพิ่มซึ่งยังไม่รวม จึงไม่ใช่forecastว่าธุรกิจจะคุ้มที่10,040แน่นอน ใช้เป็นสัญญาณว่าfee150กับ15minงานหนักเกินไปสำหรับfullteam ต้องลดops/เพิ่มfee/ลดCACหรือpivotก่อนscale

Sensitivityที่base: fee+10เพิ่มCMประมาณ8.39บาท/order; leakage+1percentagepointลดประมาณ1.40; baddebt+1ppลดประมาณ1.32; CAC+10ลด10; ops+5minลด22.89; PSP+1ppลด1.3723. ลดops15→10minเพิ่มCM22.89เป็น42.86แต่ต้องพิสูจน์ไม่ลดquality. หาก150เป็นVAT-inclusiveรายได้ก่อนVATลดเป็น140.1869ก่อนleakage/baddebt ทำให้CMลดอย่างมีนัย ไม่ใช้gross150เป็นrevenueพร้อมกัน

## 4. SaaS alternative — ไม่ได้อนุมัติสร้าง

R=s(1−b); PSP=R×1.07×p+k; other55/provider/month=infra40+notification10+refundloss5; replacementCAC=c×churn; CM_cash=R−PSP−55−replacementCAC; CM_economicหักopsmin×4.57875458. Monthlychurnเป็นlogo/provider churn ไม่ใช่revenuechurn

| Input/result | Pessimistic | Base | Optimistic |
|---|---:|---:|---:|
| s exVAT | 690 | 990 | 1290 |
| baddebt | 5% | 2% | 1% |
| p / k | 3.5% /5 | 1.75% /2 | 1% /0 |
| supportmin/provider | 40 | 20 | 10 |
| CAC/provider / monthlychurn | 3000 /8% | 2400 /5% | 1800 /3% |
| Netrevenue | 655.50 | 970.20 | 1277.10 |
| PSP | 29.548475 | 20.166995 | 13.66497 |
| CM_cash | 330.951525 | 775.033005 | 1154.43503 |
| CM_economic | 147.80134 | 683.45791 | 1108.64748 |
| FirststepBE paidproviders | 1421 | 297 | 200 |

Basegrossmonthlycontributionก่อนreplacementCACและหลังsupport=803.45791; simpleLTV=803.45791/.05=16,069.16; CACpayback2400/803.45791=2.99months. ตัวเลขนี้ยังไม่รวมdiscounting, cohortdecay, onboardingoverrun, fixedcostallocation จึงไม่เรียกว่าobservedLTV. ห้ามหักreplacementCACก่อนLTVแล้วหักCACอีกรอบ. Churn5→8%ลดCM72/provider/month และลดsimpleexpectedlife20→12.5months

## 5. Commission/booking/hybrid comparable sensitivity

เพื่อเทียบR2อย่างตรวจสอบได้ ใช้ **historicalscenario** เดิมfixed150k ไม่เอามาปนV2fixed230k: AOV1200, commission15%=180, PSP3.5%×GMV=42, settlement5, support20, notification4, loss12 → CM1=97; bookingfee79−PSP2.765−support20−notification4−loss6=46.235. CAC/customerorder60+supply40=100. SaaS990−34.65−100−40−15=800.35 ก่อนCAC200. Hybrid690/month+5×79=1085; subscriptioncost179.15+bookingcost163.825=342.975; CACprovider200+customer300=500.

| Historicalmodel | CM1 beforeacquisition | CM2 afteracquisition | Fixed150k BE |
|---|---:|---:|---:|
| Commission | 97 | -3 | ไม่มี |
| Customerbookingfee | 46.235 | -53.765 | ไม่มี |
| SaaS | 800.35 | 600.35 | 250providers |
| Hybrid | 742.025 | 242.025 | 620providers |

**ในV2ไม่ใช้ตารางhistoricalนี้ตัดสินbudget**; commissionfutureต้องคำนวณ r×AOV−processingonfullGMV−refund/chargeback−support−CAC และreserve/liquidityเพิ่ม, customerfeeต้องวัดconversionloss. โมเดลรับเงินต่างกันจึงคุ้มครองต่างกัน ไม่เปรียบเทียบmarginอย่างเดียวแล้วประกาศผู้ชนะ

## 6. Cash runway — timing matters

ASSUMPTION openingcash1,500,000 ไม่ใช่เงินที่อาร์มยืนยัน. Qmonths1–6=[30,60,100,160,240,320], โดยmonths4–6มีseasonfactor0.8จากraw200/300/400; เดือน7–12เป็นsensitivityextensionไม่ใช่forecast. Monthlyinvoiceเก็บเดือนถัดไป95%จาก90%nonleakedjobs; newcustomerCACcash20/person, newproviderCACcash1200/provider จ่ายตอนacquire ไม่amortize. Activeproviders=.95previous+new; new5เดือนแรกแล้ว1/month

OwnfeeVATscenario7%; WHTscenario50%payers×3%=1.5%ofcollectednet (อัตราและpayereligibilityยังไม่ยืนยัน), withheldtaxเป็นprepaidtaxassetไม่expense; ไม่สมมติได้เงินคืนภายใน12months. Cashreceipt=prevQ×.9×150×.95×(1.07−.015). VATcashremit conservative=prevQ×.9×150×.07 แม้baddebtจนกว่านักบัญชีอนุมัติtaxpoint/credit; เงินVATไม่ใช่รายได้ใช้จ่ายอิสระ

PSPcash=receipt×.0175+prevactiveproviders×.95×2. Other7×currentQ. Newcustomers=[30,50,70,100,140,180,200,220,240,260,280,300]. Fixedmonth1=52k(ops30+founder20+tools2); months2+=200k+30k×requiredopsstaff (เริ่ม230kและเป็น260kตั้งแต่month8). Oneoffmonth1=25kdiscoverysetup/legal,month3=50kexternalassessment,month5=30kreadiness. Runwayนี้สมมติทำgatesทันและทีมเริ่มmonth2; actualไม่ผ่านG1ต้องหยุด ไม่ใช้ตารางเป็นauthorization

| Month | Completedorders | Expectedactiveproviders | Opsstaff | Cashin | Cashout | Netcash | Closingcash |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 30 | 5.00 | 1 | 0.00 | 83,810.00 | -83,810.00 | 1,416,190.00 |
| 2 | 60 | 5.75 | 1 | 4,059.11 | 232,984.03 | -228,924.92 | 1,187,265.08 |
| 3 | 100 | 6.46 | 1 | 8,118.22 | 284,019.99 | -275,901.77 | 911,363.31 |
| 4 | 160 | 7.14 | 1 | 13,530.38 | 235,514.06 | -221,983.69 | 689,379.62 |
| 5 | 240 | 7.78 | 1 | 21,648.60 | 267,584.42 | -245,935.82 | 443,443.81 |
| 6 | 320 | 8.39 | 1 | 32,472.90 | 239,891.06 | -207,418.16 | 236,025.65 |
| 7 | 400 | 8.97 | 1 | 43,297.20 | 241,797.65 | -198,500.45 | 37,525.20 |
| 8 | 480 | 9.52 | 2 | 54,121.50 | 273,704.18 | -219,582.68 | -182,057.48 |
| 9 | 560 | 10.05 | 2 | 64,945.80 | 275,610.65 | -210,664.85 | -392,722.33 |
| 10 | 640 | 10.55 | 2 | 75,770.10 | 277,517.07 | -201,746.97 | -594,469.30 |
| 11 | 720 | 11.02 | 2 | 86,594.40 | 279,423.44 | -192,829.04 | -787,298.34 |
| 12 | 800 | 11.47 | 2 | 97,418.70 | 281,329.76 | -183,911.06 | -971,209.40 |

เงินเริ่ม1.5mหมดในmonth8; ตั้งแต่Q≥437ที่15min/orderเพิ่มopsคนที่2แล้วในตาราง. Closingcashmonth12=-971,209.40เป็นfundinggapจำลอง ไม่ใช่เงินที่ได้รับอนุมัติให้ติดลบหรือforecastactual. Budgetstopต้องเริ่มเมื่อforward13weekcashforecastต่ำกว่าภาระผูกพัน ไม่รอเงินหมด. Monthlymodelไม่ยืนยันrunwayเป็นวันแน่นอน และdayswithpeakworkอาจต้องเพิ่มbackupก่อนaveragecapacityเต็ม


## 7. Budget authorization แยกจากcashsimulation

Stage0 cap90k/3–5weeks; Stage1 6–8weeks payroll345–460k+externalassessment50k แล้วcontingency20%=474–612k; Stage2 4–6weeks payroll230–345k+readiness30k แล้ว20%=312–450k. รวม876–1,152kก่อนStage3. ไม่บวกmonthlycashsimulationซ้ำกับstagebudgetเพราะเป็นคนละมุมของcostเดียวกัน. Recoveryfund5kถ้าอนุมัติเป็นcashrestrictedเพิ่มเติม ไม่อยู่variable7ที่fundoff. Insurance/legalcaseหนัก/PSPreserveยังไม่quotedจึงต้องfundedgateก่อนเพิ่มscope

## 8. Machine-readable inputs สำหรับสร้างspreadsheetภายหลัง

CSVต่อไปนี้เป็นdata specification ไม่ใช่applicationcode. Workbookในอนาคตต้องมีInputs, UnitSF, UnitSaaS, Cash12M, Sensitivity, Actuals, Evidence tabs; actualsว่างจนมีหลักฐาน แยกสูตร/inputs/provenanceและroundเฉพาะdisplay

```csv
key,unit,base,status
currency,text,THB,ASSUMPTION
vat_rate,ratio,0.07,ASSUMPTION
sf_fee_ex_vat,THB/order,150,ASSUMPTION
leakage,ratio,0.10,ASSUMPTION
bad_debt_conditional,ratio,0.05,ASSUMPTION
psp_percent,ratio,0.0175,ASSUMPTION
psp_fixed,THB/invoice,2,ASSUMPTION
jobs_per_invoice,count,10,ASSUMPTION
ops_minutes_order,minutes,15,ASSUMPTION
ops_monthly_loaded,THB/person,30000,ASSUMPTION
ops_paid_hours,hours,156,ASSUMPTION
ops_occupancy,ratio,0.70,ASSUMPTION
non_ops_fixed,THB/month,200000,ASSUMPTION
other_variable,THB/order,7,ASSUMPTION
customer_cac_allocated,THB/order,20,ASSUMPTION
provider_cac_cash,THB/provider,1200,ASSUMPTION
provider_life_pilot,months,12,ASSUMPTION
provider_jobs_month,count,10,ASSUMPTION
saas_price_ex_vat,THB/month,990,ASSUMPTION
saas_bad_debt,ratio,0.02,ASSUMPTION
saas_cac,THB/provider,2400,ASSUMPTION
saas_churn_month,ratio,0.05,ASSUMPTION
saas_ops_minutes,minutes,20,ASSUMPTION
saas_other_variable,THB/provider/month,55,ASSUMPTION
opening_cash,THB,1500000,ASSUMPTION
collection_lag,months,1,ASSUMPTION
wht_payer_share,ratio,0.50,ASSUMPTION
wht_rate_if_applicable,ratio,0.03,UNVERIFIED_SCENARIO
recovery_fund_enabled,boolean,false,DECISION_PENDING_FND05
```

Validationrules: allrates0..1; money>=0; q>0; ifVATregisteredfalseห้ามออกtaxinvoice/VATcharge; WHTcashcreditrequirecertificate; noimplicitPSPcoverage; CM andcashbridge reconcile. Accountantowns taxrates/recognition, Financeownsquotes/bank, Productownscohorts, Opsownsminutes, Founderapprovespriceandbudget

## 9. Final economic decision

Successfeeเป็น**การทดลองที่ถูกกว่าในการพิสูจน์marketplace** ไม่ใช่โมเดลที่ประกาศว่ากำไรแล้ว. G1อนุมัติbuildขอบเขตเล็กได้เมื่อcommitment/budgetครบ แต่ G3ห้ามscaleจน≥3ร้านจ่ายจริงและunitcontributionหลังsupportเป็นบวก. SaaSไม่ชนะเพราะspreadsheetสวย ต้องpaidrenewalจากร้านภายนอกที่ไม่ได้ซื้อเพราะหวังleads. การลดทีมเหลือfounderคนเดียวต้องนับเวลาจริง ไม่ย้ายต้นทุนออกจากบัญชีเพื่อสร้างกำไรเทียม


## 10. Channel inputs และ cash-model bridge ที่ตรวจเพิ่ม 2026-11-15

ตารางนี้เป็น ASSUMPTION สำหรับจำลองค่ารับเงินค่าธรรมเนียมของ FindFix ทุกค่าไม่มีสถานะเป็นใบเสนอราคา PSP ช่องทางจริงต้องยืนยันผ่าน E02

| Scenario | Card share / percent / fixed ต่อ invoice | QR share / percent / fixed | Bank share / percent / fixed | Weighted percent / fixed |
|---|---|---|---|---|
| Pessimistic | 100% / 3.5% / 5 | 0% / 1% / 0 | 0% / 0% / 0 | 3.5% / 5 |
| Base | 50% / 3% / 4 | 25% / 1% / 0 | 25% / 0% / 0 | 1.75% / 2 |
| Optimistic | 20% / 3% / 0 | 40% / 1% / 0 | 40% / 0% / 0 | 1% / 0 |

สูตรแบบแยกช่องทางคือ sum(payment_amount_by_rail × percent_fee_by_rail + paid_invoice_count_by_rail × fixed_fee_by_rail) รวม refund/chargeback fees ที่เกิดจริงต่างหาก สัดส่วนฐานสมมติให้จำนวน invoice และยอดเงินเฉลี่ยในแต่ละ rail สอดคล้องกัน หาก invoice size ต่างกันต้องใช้ amount share สำหรับเปอร์เซ็นต์และ count share สำหรับ fixed fee คนละตัว

ค่าที่ใส่ในตารางนี้เป็นต้นทุนรวมภาษีค่าบริการ PSP ที่คาดว่าจะเรียกคืนไม่ได้ใน scenario จึงไม่บวก VAT ค่าธรรมเนียมซ้ำ เมื่อได้ tax invoice จริง นักบัญชีต้องแยก input VAT ที่ขอเครดิตได้ออกจาก expense และใส่ช่วงเวลาการคืนเครดิตใน cash model โดยเฉพาะ

Unit model q10 เป็น benchmark สำหรับเปรียบเทียบ ส่วน cash ramp ใช้จำนวนร้าน active ของแต่ละเดือนเพื่อประมาณจำนวน invoice จึงมี q_t=Q_t/A_t เปลี่ยนไปตามเดือน เช่นเดือน6เท่ากับ320/8.39≈38งานต่อร้าน สูงกว่าฐาน unit benchmark10งาน ต้องพิสูจน์ capacity ของร้านและ demand จริง เมื่อข้อมูลยังไม่พอให้ใช้ sensitivity jobs/provider10 และลด Q ให้สอดคล้องในการอนุมัติลงทุน การเพิ่ม Q ใน cash ramp เป็นสมมติฐาน demand ไม่ใช่ข้ออ้างว่าร้านมี capacity ที่ยืนยันแล้ว

ราคา150รวมVATภายใต้ฐานเดิมให้ revenue exVAT140.1869, expected collected revenue119.8598, PSP2.4444, CM_cash80.4154 และ CM_economic11.7341บาท/งาน เทียบกับ19.9672เมื่อราคา150ไม่รวมVAT จึงต้องแสดงสถานะราคารวม/ไม่รวมภาษีให้ตรงใน letter และ invoice

ทีม ops1คนและ backup แบบบางเวลายังไม่พิสูจน์ SLA09–18ทุกวัน 63ชั่วโมงต่อสัปดาห์ เวลาจ่าย156ชั่วโมงต่อเดือนเท่ากับประมาณ36ชั่วโมงต่อสัปดาห์ เมื่อจะเปิดครบทุกวันต้องมี roster ครอบส่วนขาดประมาณ27ชั่วโมงต่อสัปดาห์รวมวันลา Founder หรือ backup ที่รับช่วงต้องบันทึกเวลาและค่าแรงจริงใน fixed cost หรือ ops allocation เพิ่มก่อน G2 หากงบไม่พอให้ลดวันเปิดและแสดงเวลาบริการจริง ไม่อ้างว่า occupancy70%แก้ coverage gap ได้
