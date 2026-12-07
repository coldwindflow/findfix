import {el,button,field,select,check,card,toast,help} from "./ui.js";
// FINDFIX-SYS02-FOUNDER-PX-V2 WP05: short titles; what each part means sits behind its "?" (tap or keyboard); status and impact stay visible.
const hcard=(title,tip,body,attrs={})=>{const h=tip?help(tip,"คำอธิบาย: "+title):null;if(attrs.popAttr&&h){h.querySelector(".help-pop")?.setAttribute(attrs.popAttr,"");delete attrs.popAttr}return el("section",{class:"card set-card",...attrs},el("div",{class:"set-card-head"},el("h2",{},title),h),body)};
import {api,post} from "./api.js";
import {queueForm} from "./settings.js";
let advancedOpen=false;
const weekdays=["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"];
const format=m=>String(Math.floor((m%1440)/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0");
function minutes(s){if(!/^\d\d:\d\d$/.test(s))throw Error("ระบุเวลาให้ครบ");const [h,m]=s.split(":").map(Number);return h*60+m}
const option=(value,label)=>({value,label});
export async function hours(ctx){
 const [state,branches,techs,services,settingsRow]=await Promise.all(["/scheduling-policy","/branches","/technicians","/services","/settings"].map(p=>api(p)));
 const p=state.policy, root=el("div",{class:"stack","data-guard-unsaved":""}), editor=el("div",{class:"hours-editor"}), result=el("div",{"aria-live":"polite"}),error=el("p",{role:"alert",class:"error"});
 let scope="tenant",key="w1",receipt=null,version=state.version, revision=0;
 const impacted=el("div",{},conflicts(state.conflicts));
 const saveError=el("p",{role:"alert",class:"error"});
 const save=button("บันทึกนโยบายที่ตรวจแล้ว",()=>run(async()=>{
  if(!receipt)return;
  save.disabled=true;preview.disabled=true;root.inert=true;
  saveError.textContent="";
  result.textContent="กำลังบันทึกเวลาทำการ…";
  try{
   const saved=await post("/scheduling-policy/save",{version,policy:p,receipt});
   version=saved.version;receipt=null;
   impacted.replaceChildren(conflicts(saved.conflicts));
   result.textContent="บันทึกเวลาทำการแล้ว";paintWeek();paintSpecials();policyDraft(false);mark("saved","บันทึกตารางเวลาแล้ว");
   toast("บันทึกนโยบายแล้ว");
   save.dispatchEvent(new CustomEvent("ff:saved",{bubbles:true})); // WP03 setup guide: confirmed by the API
  }catch(e){
   receipt=null;result.textContent="";
   const next=e.code==="VERSION_CONFLICT"
    ?"โหลดหน้าใหม่เพื่อดูเวลาที่บันทึกล่าสุด แล้วตรวจคิวก่อนลองอีกครั้ง"
    :e.code==="REAL_DATA_NOT_APPROVED"
     ?"ตรวจว่าใช้เฉพาะข้อมูลสมมติ แล้วตรวจคิวอีกครั้ง หากยังบันทึกไม่ได้ให้ติดต่อผู้ดูแล FindFix"
     :"ตรวจคิวอีกครั้งก่อนลองบันทึก";
   saveError.textContent=!e.code || e.code==="INTERNAL_ERROR"
    ?"ยังยืนยันผลบันทึกเวลาทำการไม่ได้ โหลดหน้าใหม่เพื่อตรวจเวลาที่บันทึกก่อนลองอีกครั้ง"
    :"บันทึกเวลาทำการไม่สำเร็จ คำขอนี้ไม่ได้เปลี่ยนข้อมูล "+next;
  }finally{root.inert=false;preview.disabled=false;preview.focus()}
 }),"primary");
 const dirtyNote=el("p",{class:"hours-dirty",role:"status","data-hours-state":"clean"},"ยังไม่มีการเปลี่ยนแปลงตารางเวลา");
 const mark=(state,text)=>{dirtyNote.dataset.hoursState=state;dirtyNote.textContent=text};
 // Fix B: the policy draft is marked from this page's own edit state (not from every select change: picking a day to view is no edit)
 const policyDraft=(on)=>root.toggleAttribute("data-dirty",on);
 function changed(edit=true){if(!edit){revision++;receipt=null;save.disabled=true;result.replaceChildren();error.textContent="";saveError.textContent="";return}policyDraft(true);mark("unsaved","มีการเปลี่ยนแปลงที่ยังไม่บันทึก · กดตรวจคิวก่อนบันทึก");revision++;receipt=null;save.disabled=true;result.replaceChildren();error.textContent="";saveError.textContent=""}
 async function run(fn){try{error.textContent="";await fn()}catch(e){error.textContent=e.message}}
 function ctrl(label,name,opts,val,change){const w=select(label,name,opts,val);w.onchange=e=>change(e.target.value);return w}
 function scopeOptions(){return [option("tenant","ทั้งกิจการ"),...branches.map(x=>option("branch:"+x.id,"สาขา · "+x.name)),...Object.entries(p.teams).map(([id,x])=>option("team:"+id,"ทีม · "+x.name)),...techs.map(x=>option("tech:"+x.id,"ช่าง · "+x.name)),...services.map(x=>option("service:"+x.id,"บริการ · "+x.name))]}
 const scopeBox=el("div");
 const days=["อา","จ","อ","พ","พฤ","ศ","ส"];
 function scopeNote(){
  if(scope.startsWith("tech:")){const t=techs.find(x=>"tech:"+x.id===scope);if(!t)return el("span");
   return el("p",{class:"hint"},"ตารางพื้นฐานจากโปรไฟล์ช่าง: "+t.work_days.map(d=>days[d]).join(" ")+" "+format(t.work_start)+"–"+format(t.work_end)+" (และวันทำงานรายวันที่ตั้งไว้). วันใดที่ตั้งในหน้านี้จะใช้แทนโปรไฟล์ในวันนั้น วันอื่นใช้โปรไฟล์ตามเดิม และต้องอยู่ในเวลาของกิจการ สาขา ทีม และบริการด้วย")}
  if(scope==="tenant")return el("p",{class:"hint"},"แก้ทีละวัน วันที่ไม่กำหนดใช้เวลาของช่าง แล้วกด “ตรวจคิว” และ “บันทึก” ที่แถบด้านล่าง");
  return el("p",{class:"hint"},"ตารางระดับนี้จำกัดเพิ่มเติมจากเวลาทำการของกิจการ ไม่สามารถขยายเกินระดับอื่นได้");
 }
 const scopeNoteBox=el("div");
 function scopeSelector(){scopeBox.replaceChildren(ctrl("ตารางของ","scope",scopeOptions(),scope,v=>{scope=v;scopeSelector();draw()}));scopeNoteBox.replaceChildren(scopeNote())}
 function draw(){
 const layer=p.layers[scope]??={},rule=layer[key],special=!key.startsWith("w");
 const mode=rule?(rule.regular.length===0&&rule.overtime.length===0?"closed":JSON.stringify(rule.regular)==="[[0,1440]]"?"all":"ranges"):"inherit";
 const widgets=[ctrl("วันหรือข้อยกเว้น","day",[...weekdays.map((v,i)=>option("w"+i,v)),...Object.keys(layer).filter(k=>!k.startsWith("w")).sort().map(k=>option(k,k)),...(special&&!layer[key]?[option(key,key)]:[])],key,v=>{key=v;draw()})];
 const date=field("วันที่พิเศษ / วันลา","special",{type:"date",required:false});
 widgets.push(date,button("เลือกวันที่พิเศษ",()=>{const v=date.querySelector("input").value;if(v){key=v;draw()}}));
 widgets.push(ctrl("รูปแบบเวลา","kind",[option("inherit","ใช้ตารางพื้นฐาน"),option("closed","ปิด / ลา"),option("all","เปิด 24 ชั่วโมง"),option("ranges","ระบุช่วงเวลา")],mode,v=>{
 if(v==="inherit")delete layer[key];else layer[key]={regular:v==="all"?[[0,1440]]:v==="ranges"?[[480,1020]]:[],overtime:[]};changed();draw()
 }));
 if(rule){
 for(const [kind,title] of [["regular","เวลาปกติ"],["overtime","เวลาที่อนุญาต OT"]]){
 widgets.push(el("h3",{},title));
 rule[kind].forEach((pair,i)=>{
 const start=field(title+" เริ่ม "+(i+1),"a",{type:"time",value:format(pair[0])}),end=field(title+" สิ้นสุด "+(i+1),"b",{type:"time",value:format(pair[1])});
 function update(){changed();const a=start.querySelector("input").value,b=end.querySelector("input").value;if(!a||!b){pair[0]=-1;return}pair[0]=minutes(a);pair[1]=minutes(b)+(minutes(b)<=pair[0]?1440:0)}
 start.oninput=end.oninput=update;
 widgets.push(el("div",{class:"row"},start,end,button("ลบช่วง "+title+" "+(i+1),()=>{rule[kind].splice(i,1);changed();draw()})));
 });
 widgets.push(button("เพิ่มช่วง "+title,()=>{rule[kind].push([480,1020]);changed();draw()}));
 }
 const dest=select("คัดลอกไปวัน","dest",weekdays.map((v,i)=>option("w"+i,v)));
 widgets.push(dest,button("คัดลอกตาราง",()=>{const d=dest.querySelector("select").value;layer[d]=structuredClone(rule);key=d;changed();draw()}));
 }
 editor.replaceChildren(...widgets);
 }
 const teamBox=el("div",{class:"stack"});
 function teams(){teamBox.replaceChildren(...Object.entries(p.teams).map(([id,t])=>el("fieldset",{},el("legend",{},t.name),...techs.map(x=>{const w=check(x.name,x.id,t.members.includes(x.id));w.onchange=e=>{t.members=t.members.filter(m=>m!==x.id);if(e.target.checked)t.members.push(x.id);changed()};return w}),button("ลบทีม "+t.name,()=>{delete p.teams[id];delete p.layers["team:"+id];scope="tenant";teams();scopeSelector();draw();changed()}))));}
 const name=field("ชื่อทีมใหม่","team",{required:false});
 const otFields=[["finish","ให้งานที่เริ่มในเวลาจบในช่วง OT"],["start","ให้เริ่มงานใหม่ในช่วง OT"],["emergency","ให้เริ่มงานด่วนในช่วง OT"],["approval","ต้องอนุมัติ OT รายช่างและวันที่"],["admin","ให้แอดมินอนุมัติ OT ได้"]];
 const controls=otFields.map(([k,label])=>{const w=check(label,k,p.ot[k]);w.querySelector("input").disabled=ctx.session.role!=="owner"&&["approval","admin"].includes(k);w.onchange=e=>{p.ot[k]=e.target.checked;changed()};return w});
 for(const [k,label,scale] of [["max","OT สูงสุดต่องาน (นาที)",1],["fee","ค่าบริการนอกเวลา (บาทต่องาน)",100]]){const w=field(label,k,{type:"number",value:p.ot[k]/scale,min:0,step:scale===100?"0.01":"1"});w.oninput=e=>{p.ot[k]=e.target.value===""?-1:Math.round(Number(e.target.value)*scale);changed()};controls.push(w)}
 controls.push(ctrl("นับเวลาเดินทางในช่วงทำงาน","buffer",[option("never","เฉพาะเวลาบริการ"),option("urgent","รวมเวลาเดินทางในงานด่วน"),option("always","รวมทุกงาน")],p.ot.buffer,v=>{p.ot.buffer=v;changed()}));
 const svc=select("บริการสำหรับดูคิว","previewService",services.filter(s=>s.active&&s.first_min>0).map(x=>option(x.id,x.name)),undefined,false),day=field("วันที่ดูคิว","previewDate",{type:"date",required:false});
 function conflicts(rows){return rows.length?el("ul",{},...rows.map(j=>el("li",{},"งาน "+j.id+" · "+new Intl.DateTimeFormat("th-TH",{dateStyle:"medium",timeStyle:"short",timeZone:ctx.session.timezone}).format(new Date(j.start_at))))):el("p",{},"ไม่มีงานเดิมที่ขัดกับตารางนี้")}
 const incomplete=()=>Object.values(p.layers).some(layer=>Object.values(layer).some(rule=>["regular","overtime"].some(kind=>rule[kind].some(([s,e])=>s<0||e<=s))));
 const preview=button("ตรวจคิวและงานที่ได้รับผลกระทบ",()=>run(async()=>{
  changed(false);
  if(incomplete())throw Error("ระบุเวลาเริ่มและสิ้นสุดให้ครบทุกช่วง");
  const checking=revision;
  preview.disabled=true;result.textContent="กำลังตรวจตาราง…";
  try{
   const d=day.querySelector("input").value,s=svc.querySelector("select").value;
   const r=await post("/scheduling-policy/preview",{version,policy:p,...(d&&s?{date:d,service_id:s}:{})});
   if(checking!==revision)return;
   receipt=r.receipt;save.disabled=false;mark("checked","ตรวจคิวแล้ว พร้อมบันทึก");
   result.replaceChildren(el("p",{},"ตรวจคิวแล้ว สามารถบันทึกเวลาทำการได้"),conflicts(r.conflicts),
    ...(r.slots?[el("p",{},r.slots.length?r.slots.join(" · "):"ไม่มีคิวว่างในวันที่เลือก")]:[]));
  }catch(e){
   if(checking===revision){result.textContent="";throw e}
  }finally{preview.disabled=false}
 }));
 const approval=el("div",{class:"stack"});
 if(techs.length && (ctx.session.role==="owner"||p.ot.admin)){
 const who=select("ช่างที่อนุมัติ OT","tech",techs.map(x=>option(x.id,x.name))),date=field("วันที่อนุมัติ OT","otdate",{type:"date"}),why=field("เหตุผลอนุมัติ","reason");
 approval.append(who,date,why,button("อนุมัติ OT ตามนโยบายที่บันทึกแล้ว",()=>run(async()=>{await post("/scheduling-policy/approve",{version,technician_id:who.querySelector("select").value,date:date.querySelector("input").value,reason:why.querySelector("input").value});changed();toast("บันทึกการอนุมัติแล้ว")})));
 }
 scopeSelector();draw();teams();save.disabled=true;
 // WP05 one entry "เวลาทำงานและการรับจอง": basic sections A–E first, everything per branch/team/service/technician, OT policy and OT approval
 // under "ตั้งค่าขั้นสูง". Same engine and same flow: edit -> ตรวจคิว (preview receipt) -> บันทึก (versioned save); nothing here saves on its own.
 const range=(r)=>r.map(([a,b])=>format(a)+"–"+format(b)).join(", ");
 const dayText=(rule)=>!rule?"ไม่กำหนด (ใช้เวลาของช่าง)":rule.regular.length===0?"ปิด":range(rule.regular)+(rule.overtime.length?" · นอกเวลาที่ให้นัดได้ "+range(rule.overtime):"");
 const dayShort=(rule)=>!rule?"ตามช่าง":rule.regular.length===0?"ปิด":range(rule.regular)+(rule.overtime.length?" +OT":"");
 const week=el("ul",{class:"hours-week compact"});
 function paintWeek(){const t=p.layers.tenant||{};
  // one line when the shop has set no day at all, otherwise seven short cells
  if(![0,1,2,3,4,5,6].some(d=>t["w"+d]))return week.replaceChildren(el("li",{class:"hours-week-none","data-day":"none"},el("span",{},"ร้านยังไม่กำหนดเวลาทำการ ทุกวันใช้เวลาทำงานของช่าง")));
  week.replaceChildren(...[1,2,3,4,5,6,0].map(d=>el("li",{"data-day":"w"+d,title:dayText(t["w"+d])},el("strong",{},days[d]),el("span",{},dayShort(t["w"+d])))))}
 paintWeek();
 const specials=el("div",{class:"stack"});
 function paintSpecials(){const t=p.layers.tenant||{};const keys=Object.keys(t).filter(k=>!k.startsWith("w")).sort();
  specials.replaceChildren(keys.length?el("ul",{class:"hours-week"},...keys.map(k=>el("li",{},el("strong",{},new Date(k+"T12:00:00Z").toLocaleDateString("th-TH",{dateStyle:"medium",timeZone:"UTC"})),el("span",{},dayText(t[k])),button("แก้ไขวันนี้",()=>{scope="tenant";key=k;scopeSelector();draw();editorCard.scrollIntoView({block:"start"})},"small")))):el("p",{class:"hint"},"ยังไม่มีวันหยุดพิเศษ เลือกวันที่ในเวลาทำการประจำสัปดาห์ ที่ช่อง “วันที่พิเศษ / วันลา” แล้วตั้งเป็น “ปิด / ลา”"))}
 paintSpecials();
 const svcFirst=services.find(x=>x.active&&x.first_min>0);
 function example(){
  const rule=(p.layers.tenant||{}).w1, t=techs.find(x=>x.visible&&x.work_days?.includes(1));
  // only saved values: no shop hours and no technician hours means no example (never an invented 08:00–17:00)
  const base=rule&&rule.regular.length?rule.regular[0]:t?[t.work_start,t.work_end]:null;
  if(!base)return el("div",{class:"hours-example","data-schedule-example":"none"},el("p",{},el("strong",{},"เวลาทำการ")," คือช่วงที่ร้านรับงาน ส่วน ",el("strong",{},"ช่วงเวลาเริ่มงาน")," คือระยะห่างของเวลาเริ่มที่ลูกค้าเลือกได้ ระยะเวลางานมาจากบริการที่เลือก"),el("p",{class:"hint"},"ยังไม่มีเวลาทำการของร้านหรือเวลาทำงานของช่างวันจันทร์ จึงยังแสดงตัวอย่างคิวไม่ได้ ตั้งค่าในส่วน A หรือ C ก่อน"));
  const [open,close]=base;
  const step=Number(settingsRow.step_min)||30, dur=svcFirst?svcFirst.first_min:60, last=close-dur, starts=[];
  for(let m=open;m<=last;m+=step)starts.push(format(m));
  const shown=starts.length>4?[...starts.slice(0,3),"…",starts.at(-1)]:starts;
  return el("div",{class:"hours-example","data-schedule-example":""},
   el("p",{},el("strong",{},"เวลาทำการ")," คือช่วงที่ร้านรับงาน ส่วน ",el("strong",{},"ช่วงเวลาเริ่มงาน")," คือระยะห่างของเวลาเริ่มที่ลูกค้าเลือกได้ ระยะเวลางานมาจากบริการที่เลือก"),
   el("p",{class:"hint","data-example-source":rule&&rule.regular.length?"shop":"technician"},`ตัวอย่างจากค่าที่บันทึกไว้ (วันจันทร์${rule&&rule.regular.length?"":" ตามเวลาของช่าง"}): เปิด ${format(open)}–${format(close)} · เริ่มทุก ${step} นาที · ${svcFirst?svcFirst.name:"งาน"} ใช้ ${dur} นาที → ลูกค้าเลือกเวลาเริ่มได้ ${shown.length?shown.join(", "):"ไม่มี (งานยาวกว่าเวลาเปิด)"} งานต้องจบก่อน ${format(close)}`),
   el("p",{class:"hint"},"ตัวอย่างนี้ยังไม่หักงานที่จองแล้วและวันทำงานของช่าง ดูคิวจริงของวันที่เลือกได้ที่ “ตรวจสอบก่อนบันทึก”"));
 }
 const editorCard=hcard("เวลาทำการประจำสัปดาห์","เวลาทำการคือช่วงที่ร้านรับงาน วันที่ไม่กำหนดใช้เวลาของช่าง · “เวลาที่อนุญาต OT” หมายถึงช่วงนอกเวลาทำการที่ยอมให้นัดหรือทำงานต่อได้ ไม่ใช่ค่าแรง ค่าแรงล่วงเวลาของช่างบันทึกที่ การเงิน › ค่าตอบแทนช่าง",el("div",{class:"stack"},week,scopeNoteBox,editor),{popAttr:"data-ot-meaning"});
 const techCard=hcard("เวลาของช่าง","คิวที่ลูกค้าเห็นคือช่วงที่ทั้งเวลาทำการของร้านและเวลาของช่างตรงกัน",el("div",{class:"stack"},
  techs.length?el("details",{class:"hours-techs"},el("summary",{},`ดูเวลาของช่าง (${techs.length} คน)`),el("ul",{class:"hours-week"},...techs.map(x=>el("li",{},el("strong",{},x.name),el("span",{},x.work_days?.length&&x.work_start!==x.work_end?x.work_days.slice().sort().map(d=>days[d]).join(" ")+" · "+format(x.work_start)+"–"+format(x.work_end):"ยังไม่มีวันทำงาน"),x.visible?null:el("span",{class:"hint"},"ไม่แสดงในระบบ"))))):el("p",{class:"hint"},"ยังไม่มีช่าง เพิ่มช่างและวันทำงานที่ทีมช่าง"),
  button("แก้ไขเวลาของช่างที่ทีมช่าง",()=>ctx.navigate("team"),"ghost small")));
 const queueCard=hcard("การจัดคิว","ช่วงเวลาเริ่มงาน คือระยะห่างของเวลาเริ่มที่ลูกค้าเลือกได้ (ระยะเวลางานมาจากบริการที่เลือก) · เวลาเดินทาง คือเวลาที่เผื่อไว้หลังจบงานก่อนให้ช่างคนเดิมรับงานถัดไป · ปุ่มบันทึกของส่วนนี้บันทึกแยกจากตารางเวลา",el("div",{class:"stack hours-queue"},queueForm(ctx,settingsRow,{fromHours:true}),el("details",{class:"hours-intro"},el("summary",{},"ดูตัวอย่างเวลาเริ่มงานจากค่าที่บันทึก"),example())));
 const after=p.ot;
 const specialCard=hcard("วันหยุดพิเศษและงานนอกเวลา","วันหยุดหรือวันลาเฉพาะวัน เพิ่มได้จากตารางเวลาด้านบน (เลือกวันที่พิเศษ) · กติกางานนอกเวลาเปลี่ยนได้ในตั้งค่าขั้นสูง",el("div",{class:"stack"},specials,
  el("p",{class:"hint","data-after-hours":""},"งานนอกเวลาตอนนี้: "+[after.finish?"ให้งานที่เริ่มในเวลาจบช่วงนอกเวลาได้":"งานต้องจบในเวลาทำการ",after.start?"เริ่มงานใหม่นอกเวลาได้":null,after.emergency?"รับงานด่วนนอกเวลาได้":null,after.fee>0?"ค่าบริการนอกเวลา "+(after.fee/100).toLocaleString("th-TH")+" บาทต่องาน":null].filter(Boolean).join(" · ")+" (เปลี่ยนได้ในตั้งค่าขั้นสูง)")));
 const advanced=el("details",{class:"card hours-advanced",open:advancedOpen||undefined},el("summary",{},el("strong",{},"ตั้งค่าขั้นสูง"),el("span",{class:"hint"}," · ตารางรายสาขา ทีม บริการ ช่างรายคน นโยบายนอกเวลา และการอนุมัติ OT")),
  el("div",{class:"stack"},card("ตารางของระดับอื่น",el("div",{class:"stack"},el("p",{class:"hint"},"เลือกสาขา ทีม ช่าง หรือบริการ แล้วแก้ตารางในเวลาทำการประจำสัปดาห์ ระดับเหล่านี้จำกัดเพิ่มจากเวลาของร้าน ขยายเกินไม่ได้"),scopeBox)),
   card("ทีมช่าง",el("div",{class:"stack"},teamBox,name,button("เพิ่มทีม",()=>{const v=name.querySelector("input").value.trim();if(v){p.teams[crypto.randomUUID()]={name:v,members:[]};name.querySelector("input").value="";teams();scopeSelector();changed()}}))),
   card("นโยบายล่วงเวลาและฉุกเฉิน",el("div",{class:"stack"},el("p",{class:"hint"},"OT ในที่นี้หมายถึงการอนุญาตให้นัดหรือทำงานนอกเวลาทำการ ไม่ใช่การคำนวณค่าแรง"),...controls)),card("อนุมัติล่วงเวลา",approval)));
 advanced.addEventListener("toggle",()=>{advancedOpen=advanced.open});
 // SYS02-PX-CLOSURE FIX 04: shorter on phones. The explanation opens on request, technician hours fold, and check/save stay reachable in a
 // bar pinned to the bottom with the unsaved/checked/saved state. The preview receipt and versioned save are the same buttons as before.
 const compact=(btn,short)=>{const long=btn.textContent;btn.setAttribute("aria-label",long);btn.replaceChildren(el("span",{class:"lbl-long"},long),el("span",{class:"lbl-short","aria-hidden":"true"},short))};
 compact(preview,"ตรวจคิว");compact(save,"บันทึก");
 const actionBar=el("div",{class:"hours-actions","aria-label":"ตรวจคิวและบันทึก"},dirtyNote,preview,save,saveError);
 // Fix D1: where booking is switched on/off (saved values from /api/settings); the switches themselves stay on one form in settings
 const onOff=(v)=>v?"เปิด":"ปิด";
 const bookingCard=el("section",{class:"hours-booking","data-booking-controls":"","aria-label":"สถานะการรับจอง"},
  el("div",{},el("strong",{},"การรับจองตอนนี้",help("เวลาในหน้านี้กำหนดว่าคิวไหนว่าง ส่วนการเปิด/ปิดรับจองกำหนดว่าลูกค้าส่งคำขอใหม่ได้หรือไม่","คำอธิบาย: การรับจอง")),el("p",{},`รับจองล่วงหน้า ${onOff(settingsRow.scheduled_enabled)} · งานด่วน ${onOff(settingsRow.urgent_enabled)}${settingsRow.zone_filter?" · งานด่วนจำกัดตามพื้นที่":""}${settingsRow.published_days_only?" · รับเฉพาะวันที่ช่างลงตาราง":""}`),
   ),
  button("เปิด / ปิดการรับจอง",()=>ctx.navigate("settings",{section:"booking"}),"small"));
 root.append(el("div",{class:"page-head"},el("h1",{},"เวลาทำงานและการรับจอง")),bookingCard,
 editorCard,queueCard,techCard,specialCard,
 hcard("ตรวจคิวก่อนบันทึก","การเปลี่ยนเวลาทำการอาจกระทบงานที่ยืนยันไว้แล้ว กด “ตรวจคิว” ที่แถบด้านล่างเพื่อดูว่างานใดต้องจัดการ ถ้าแก้เวลาอีก ระบบจะให้ตรวจคิวใหม่ · เลือกบริการและวันที่เพื่อดูคิวจริงของวันนั้น",el("div",{class:"stack"},el("div",{class:"form-grid"},svc,day),result)),
 card("งานที่ต้องจัดการ",impacted,button("เปิดงานบริการ",()=>ctx.navigate("jobs"))),advanced,error,actionBar);
 // policy controls report edits through changed(); preview fields and day/scope pickers only browse. The queue form (B/D) is tracked as a form.
 for(const n of [editorCard,advanced,specialCard,result.closest(".card")])n?.setAttribute("data-no-dirty","");
 return root;
}
