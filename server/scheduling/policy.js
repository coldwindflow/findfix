"use strict";
const {fail,integer,text,uuid}=require("../lib");
const defaults=()=>({layers:{},teams:{},ot:{finish:false,start:false,emergency:false,max:0,approval:false,admin:false,fee:0,buffer:"urgent"}});
const dayMs=86400000;
function validDay(key){return /^\d{4}-\d{2}-\d{2}$/.test(key)&&Number.isFinite(Date.parse(key))&&new Date(key).toISOString().slice(0,10)===key}
const shift=(day,n)=>new Date(Date.parse(day)+n*dayMs).toISOString().slice(0,10);
const weekly=day=>"w"+new Date(day).getUTCDay();
function plain(v){return v && typeof v==="object" && !Array.isArray(v)}
function validate(policy){
 if(!plain(policy)||!plain(policy.layers)||!plain(policy.ot)||!plain(policy.teams)) fail(400,"INVALID_POLICY");
 const base=defaults(), ot=policy.ot;
 for(const k of ["finish","start","emergency","approval","admin"]){if(typeof ot[k]!=="boolean")fail(400,"INVALID_POLICY");base.ot[k]=ot[k]}
 base.ot.max=integer(ot.max,0,1440);base.ot.fee=integer(ot.fee,0,100000000);
 if(!["never","always","urgent"].includes(ot.buffer))fail(400,"INVALID_POLICY");base.ot.buffer=ot.buffer;
 for(const [id,t] of Object.entries(policy.teams)){uuid(id);if(!plain(t)||!Array.isArray(t.members))fail(400,"INVALID_TEAM");base.teams[id]={name:text(t.name,80),members:[...new Set(t.members.map(uuid))]}}
 for(const [scope,rules] of Object.entries(policy.layers)){
 if(scope!=="tenant"){const parts=scope.split(":");if(parts.length!==2||!["branch","team","tech","service"].includes(parts[0]))fail(400,"INVALID_SCOPE");uuid(parts[1]);if(parts[0]==="team"&&!base.teams[parts[1]])fail(400,"INVALID_TEAM")}
 if(!plain(rules))fail(400,"INVALID_POLICY");const layer={};
 for(const [k,rule] of Object.entries(rules)){if(!/^w[0-6]$/.test(k)&&!validDay(k))fail(400,"INVALID_DATE");
 if(!plain(rule))fail(400,"INVALID_WORK_WINDOW");layer[k]={};
 for(const type of ["regular","overtime"]){if(!Array.isArray(rule[type])||rule[type].length>24)fail(400,"INVALID_WORK_WINDOW");layer[k][type]=rule[type].map(pair=>{if(!Array.isArray(pair)||pair.length!==2)fail(400,"INVALID_WORK_WINDOW");const a=integer(pair[0],0,1439),b=integer(pair[1],1,2879);if(b<=a||b-a>1440)fail(400,"INVALID_WORK_WINDOW");return [a,b]})}}
 base.layers[scope]=layer;
 }
 return base;
}
async function current(db,ctx){const row=(await db.query("SELECT policy,version FROM scheduling_policies WHERE tenant_id=$1",[ctx.tenant_id])).rows[0];return row||{policy:defaults(),version:0}}
const formatters=new Map();
function civil(ms,tz){
 if(!formatters.has(tz))formatters.set(tz,new Intl.DateTimeFormat("en-CA",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}));
 const p=Object.fromEntries(formatters.get(tz).formatToParts(ms).map(p=>[p.type,p.value]));
 return {day:p.year+"-"+p.month+"-"+p.day,minute:Number(p.hour)*60+Number(p.minute)};
}
async function environment(db,ctx,date, override){
 const state=override||await current(db,ctx);
 const rows=(await db.query("SELECT w.*,date::text AS day FROM work_days w WHERE tenant_id=$1 AND date BETWEEN $2::date-1 AND $2::date+2",[ctx.tenant_id,date])).rows;
 const approvals=(await db.query("SELECT technician_id,work_date::text AS day FROM overtime_approvals WHERE tenant_id=$1 AND policy_version=$2 AND work_date BETWEEN $3::date AND $3::date+2",[ctx.tenant_id,state.version,date])).rows;
 return {...state,days:new Map(rows.map(r=>[r.technician_id+":"+r.day,r])),approved:new Set(approvals.map(r=>r.technician_id+":"+r.day)),clock:new Map()};
}
function fits(env,ctx,tech,serviceIds,start,duration,urgent,buffer){
 const policy=env.policy,ot=policy.ot, scopes=["tenant",...(tech.branch_id?["branch:"+tech.branch_id]:[]),...Object.entries(policy.teams).filter(([,t])=>t.members.includes(tech.id)).map(([k])=>"team:"+k),"tech:"+tech.id,...serviceIds.map(id=>"service:"+id)];
 const cache=new Map();
 function dayRule(scope,day){
 const key=scope+"|"+day;
 if(cache.has(key))return cache.get(key);
 const layer=policy.layers[scope]||{},daily=env.days.get(tech.id+":"+day);
 let rule=layer[day]??layer[weekly(day)];
 let hard=Object.hasOwn(layer,day);
 if(scope==="tech:"+tech.id){
 const legacy=daily?[[daily.start_min,daily.end_min],...daily.extra_windows.map(w=>[w.startMin,w.endMin])]:tech.work_days.includes(new Date(day).getUTCDay())?[[tech.work_start,tech.work_end]]:[];
 if((ctx.published_days_only&&!daily&&!layer[day]) || (daily&&(!daily.available||(urgent&&!daily.urgent_allowed)))){rule={regular:[],overtime:[]};hard=true}
 else if(!rule){rule={regular:legacy,overtime:[]};hard=Boolean(daily)}
 else if(daily){
 const intersect=xs=>xs.flatMap(([a,b])=>legacy.map(([c,d])=>[Math.max(a,c),Math.min(b,d)]).filter(([a,b])=>a<b));
 rule={regular:intersect(rule.regular),overtime:intersect(rule.overtime)};hard=true;
 }
 }
 const value={rule:rule||{regular:[[0,1440]],overtime:[]},hard};cache.set(key,value);return value;
 }
 let outside=0, beganOutside=false;
 const count=duration+((ot.buffer==="always"||(urgent&&ot.buffer==="urgent"))?buffer:0);
 for(let i=0;i<count;i++){
 const ms=+start+i*60000;let point=env.clock.get(ms);if(!point){point=civil(ms,ctx.timezone);point.previous=shift(point.day,-1);env.clock.set(ms,point)}
 let regular=true;
 for(const scope of scopes){
 const today=dayRule(scope,point.day),yesterday=today.hard?null:dayRule(scope,point.previous).rule;
 const has=kind=>today.rule[kind].some(([a,b])=>a<=point.minute&&point.minute<b)||yesterday?.[kind].some(([a,b])=>a<=point.minute+1440&&point.minute+1440<b);
 if(has("regular"))continue;
 if(!has("overtime"))return null;
 regular=false;
 }
 if(!regular){
 if(i===0)beganOutside=true;
 if(++outside>ot.max || (beganOutside?!(ot.start||(urgent&&ot.emergency)):!ot.finish))return null;
 if(ot.approval&&!env.approved.has(tech.id+":"+point.day))return null;
 }
 }
 return {overtime_minutes:outside,fee:outside?ot.fee:0};
}
module.exports={defaults,validate,validDay,environment,current,civil,fits};
