import {el,button,field,select,check,card,toast} from "./ui.js";
import {api,post} from "./api.js";
const weekdays=["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"];
const format=m=>String(Math.floor((m%1440)/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0");
function minutes(s){if(!/^\d\d:\d\d$/.test(s))throw Error("ระบุเวลาให้ครบ");const [h,m]=s.split(":").map(Number);return h*60+m}
const option=(value,label)=>({value,label});
export async function hours(ctx){
 const [state,branches,techs,services]=await Promise.all(["/scheduling-policy","/branches","/technicians","/services"].map(p=>api(p)));
 const p=state.policy, root=el("div",{class:"stack"}), editor=el("div",{class:"stack"}), result=el("div",{"aria-live":"polite"}),error=el("p",{role:"alert",class:"error"});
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
   result.textContent="บันทึกเวลาทำการแล้ว";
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
 function changed(){revision++;receipt=null;save.disabled=true;result.replaceChildren();error.textContent="";saveError.textContent=""}
 async function run(fn){try{error.textContent="";await fn()}catch(e){error.textContent=e.message}}
 function ctrl(label,name,opts,val,change){const w=select(label,name,opts,val);w.onchange=e=>change(e.target.value);return w}
 function scopeOptions(){return [option("tenant","ทั้งกิจการ"),...branches.map(x=>option("branch:"+x.id,"สาขา · "+x.name)),...Object.entries(p.teams).map(([id,x])=>option("team:"+id,"ทีม · "+x.name)),...techs.map(x=>option("tech:"+x.id,"ช่าง · "+x.name)),...services.map(x=>option("service:"+x.id,"บริการ · "+x.name))]}
 const scopeBox=el("div");
 const days=["อา","จ","อ","พ","พฤ","ศ","ส"];
 function scopeNote(){
  if(scope.startsWith("tech:")){const t=techs.find(x=>"tech:"+x.id===scope);if(!t)return el("span");
   return el("p",{class:"hint"},"ตารางพื้นฐานจากโปรไฟล์ช่าง: "+t.work_days.map(d=>days[d]).join(" ")+" "+format(t.work_start)+"–"+format(t.work_end)+" (และวันทำงานรายวันที่ตั้งไว้). วันใดที่ตั้งในหน้านี้จะใช้แทนโปรไฟล์ในวันนั้น วันอื่นใช้โปรไฟล์ตามเดิม และต้องอยู่ในเวลาของกิจการ สาขา ทีม และบริการด้วย")}
  if(scope==="tenant")return el("p",{class:"hint"},"เวลาทำการของกิจการ วันที่ไม่กำหนดถือว่าเปิดตลอด และจำกัดตามตารางของช่าง");
  return el("p",{class:"hint"},"ตารางระดับนี้จำกัดเพิ่มเติมจากเวลาทำการของกิจการ ไม่สามารถขยายเกินระดับอื่นได้");
 }
 function scopeSelector(){scopeBox.replaceChildren(ctrl("ตารางของ","scope",scopeOptions(),scope,v=>{scope=v;scopeSelector();draw()}),scopeNote())}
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
  changed();
  if(incomplete())throw Error("ระบุเวลาเริ่มและสิ้นสุดให้ครบทุกช่วง");
  const checking=revision;
  preview.disabled=true;result.textContent="กำลังตรวจตาราง…";
  try{
   const d=day.querySelector("input").value,s=svc.querySelector("select").value;
   const r=await post("/scheduling-policy/preview",{version,policy:p,...(d&&s?{date:d,service_id:s}:{})});
   if(checking!==revision)return;
   receipt=r.receipt;save.disabled=false;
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
 root.append(el("h1",{},"เวลาทำการและการจัดคิว"),el("p",{},"ลูกค้าส่งคำขอจองได้ตลอดวัน เวลาปฏิบัติงานต้องตรงกันทุกตารางที่เกี่ยวข้อง เวลาสิ้นสุดที่น้อยกว่าหรือเท่ากับเวลาเริ่มหมายถึงวันถัดไป"),
 card("ตารางทำงาน",el("div",{class:"stack"},scopeBox,editor)),card("ทีมช่าง",el("div",{class:"stack"},teamBox,name,button("เพิ่มทีม",()=>{const v=name.querySelector("input").value.trim();if(v){p.teams[crypto.randomUUID()]={name:v,members:[]};name.querySelector("input").value="";teams();scopeSelector();changed()}}))),
 card("นโยบายล่วงเวลาและฉุกเฉิน",el("div",{class:"stack"},...controls)),card("ตรวจสอบก่อนบันทึก",el("div",{class:"stack"},el("p",{class:"hint"},"การเปลี่ยนเวลาทำการอาจกระทบงานที่ยืนยันไว้แล้ว ตรวจคิวก่อนบันทึกเพื่อดูว่างานใดต้องจัดการ หากแก้เวลาอีก ระบบจะให้ตรวจคิวใหม่"),svc,day,preview,result,save,saveError)),card("งานที่ต้องจัดการ",impacted,button("เปิดงานบริการ",()=>ctx.navigate("jobs"))),card("อนุมัติล่วงเวลา",approval),error);
 return root;
}
