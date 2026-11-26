"use strict";
const {fail,text,uuid,integer,hash,canonical,audit}=require("../lib");
const {calendarLock}=require("./core");
const {current,validate,validDay,environment,civil,fits}=require("./policy");
async function checkReferences(db,ctx,p){
 const refs={branch:new Set(),tech:new Set(),service:new Set()};
 for(const [key] of Object.entries(p.layers)){const [kind,id]=key.split(":");refs[kind]?.add(id)}
 for(const team of Object.values(p.teams))for(const id of team.members)refs.tech.add(id);
 for(const [kind,table] of [["branch","branches"],["tech","technicians"],["service","services"]]){
 const ids=[...refs[kind]];if(!ids.length)continue;
 const result=await db.query("SELECT id FROM "+table+" WHERE tenant_id=$1 AND id=ANY($2::uuid[])",[ctx.tenant_id,ids]);
 if(result.rowCount!==ids.length)fail(400,"INVALID_SCHEDULE_REFERENCE");
 }
}
async function affected(db,ctx,state){
 const jobs=(await db.query("SELECT j.id,j.start_at,j.version,j.duration_min,j.buffer_min,j.mode,j.snapshot,j.after_hours_satang,to_jsonb(t) AS tech FROM jobs j JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id JOIN technicians t ON t.tenant_id=a.tenant_id AND t.id=a.technician_id WHERE j.tenant_id=$1 AND a.active AND a.busy_end_at>now() AND j.state NOT IN ('CANCELLED','ACCEPTED') ORDER BY j.id",[ctx.tenant_id])).rows;
 const envs=new Map(), conflicts=[];
 for(const j of jobs){const date=civil(+j.start_at,ctx.timezone).day;
 if(!envs.has(date))envs.set(date,await environment(db,ctx,date,state));
 const fit=fits(envs.get(date),ctx,j.tech,j.snapshot.lines.map(l=>l.service_id),j.start_at,j.duration_min,j.mode==="urgent",j.buffer_min);
 if(!fit||fit.fee!==j.after_hours_satang)conflicts.push({id:j.id,start_at:j.start_at,version:j.version});
 }
 return conflicts;
}
function installScheduling(route,{pool=null}={}){
 const {rateLimit}=require("../auth");
 const managers=["owner","admin"];
 route("get","/api/scheduling-policy",managers,async(db,req,ctx)=>{
 const state=await current(db,ctx);
 return {...state,conflicts:await affected(db,ctx,state)};
 });
 for(const action of ["preview","save"])route("post","/api/scheduling-policy/"+action,managers,async(db,req,ctx)=>{
 if(pool)await rateLimit(pool,"policy:"+action+":"+ctx.tenant_id+":"+ctx.user_id,30,60,"AVAILABILITY_RATE_LIMITED");
 await calendarLock(db,ctx);const old=await current(db,ctx);
 if(req.body.version!==old.version)fail(409,"VERSION_CONFLICT");
 const policy=validate(req.body.policy);await checkReferences(db,ctx,policy);
 if(ctx.role!=="owner"&&(policy.ot.admin!==old.policy.ot.admin||policy.ot.approval!==old.policy.ot.approval))fail(403,"OWNER_APPROVAL_POLICY_REQUIRED");
 const version=old.version+1,conflicts=await affected(db,ctx,{version,policy});
 const receipt=hash(JSON.stringify(canonical({policy,version,conflicts:conflicts.map(j=>[j.id,j.version])})));
 if(action==="preview"){
 const response={receipt,conflicts};
 if(req.body.date && req.body.service_id){
 const {quote,prepare,dateText,hhmm}=require("./core");const date=dateText(req.body.date);
 const q=await quote(db,ctx,[{service_id:uuid(req.body.service_id),quantity:1}]);const schedule=await environment(db,ctx,date,{policy,version});
 response.slots=[];
 const day=await prepare(db,ctx,date,q,{schedule});
 for(const m of day.grid)if(await day.first(m))response.slots.push(hhmm(m));
 }
 return response;
 }
 if(req.body.receipt!==receipt)fail(409,"PREVIEW_CHANGED");
 await db.query("INSERT INTO scheduling_policies(tenant_id,policy,version) VALUES($1,$2,$3) ON CONFLICT(tenant_id) DO UPDATE SET policy=excluded.policy,version=excluded.version",[ctx.tenant_id,policy,version]);
 await audit(db,ctx,"schedule.policy_changed",ctx.tenant_id,{version,impacted_jobs:conflicts.map(j=>j.id),before:old.policy,after:policy});
 if(conflicts.length)await audit(db,ctx,"schedule.manager_attention",ctx.tenant_id,{version,job_ids:conflicts.map(j=>j.id)});
 return {version,conflicts};
 },{heavy:true});
 route("post","/api/scheduling-policy/approve",managers,async(db,req,ctx)=>{
 await calendarLock(db,ctx);const state=await current(db,ctx);
 if(!state.policy.ot.approval|| (ctx.role!=="owner"&&!state.policy.ot.admin))fail(403,"OVERTIME_APPROVAL_FORBIDDEN");
 const date=req.body.date,tech=uuid(req.body.technician_id);
 if(!validDay(date)||date<civil(Date.now(),ctx.timezone).day)fail(400,"INVALID_DATE");
 if(state.version!==req.body.version)fail(409,"VERSION_CONFLICT");
 await db.query("INSERT INTO overtime_approvals(tenant_id,technician_id,work_date,approved_by,reason,policy_version) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,technician_id,work_date) DO UPDATE SET approved_by=excluded.approved_by,reason=excluded.reason,approved_at=now(),policy_version=excluded.policy_version",[ctx.tenant_id,tech,date,ctx.user_id,text(req.body.reason,300),state.version]);
 await audit(db,ctx,"schedule.overtime_approved",tech,{date,policy_version:state.version,reason:req.body.reason});return {date};
 });
}
module.exports={installScheduling};
