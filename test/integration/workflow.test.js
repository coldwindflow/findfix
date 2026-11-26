const test=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');const {Client}=require('pg');const {harness}=require('./helpers');
const photo='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=';
const future=(days=3)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
test('real booking, isolation, concurrency, dispatch, field evidence, customer approval and rollback',async t=>{
 const h=await harness();const admin=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});await admin.connect();
 const ok=async(method,path,body,session,status=201,key)=>{const r=await h.request(method,path,body,session,key?{'Idempotency-Key':key}:{});assert.equal(r.status,status,JSON.stringify(r.data));return r.data;};
 const command=(path,body,session,key=randomUUID())=>ok('POST',path,body,session,201,key);
 try {
  const a=await h.register('ops'),b=await h.register('other');
  const service=await ok('POST','/api/services',{name:'Synthetic wash',price_satang:65000,first_min:60,additional_min:30},a);
  const branch=await ok('POST','/api/branches',{name:'Synthetic branch',address:'Synthetic test location'},a);
  const tech=await h.invite(a,'technician','tech1'),tech2=await h.invite(a,'technician','tech2');
  const profile={branch_id:branch.id,visible:true,work_start:540,work_end:1080,work_days:[0,1,2,3,4,5,6],max_jobs:4,max_units:8,service_ids:[service.id]};
  await ok('POST','/api/technicians',{...profile,user_id:tech.user_id},a);await ok('POST','/api/technicians',{...profile,user_id:tech2.user_id},a);
  const customer=await h.invite(a,'customer','customer1'),customer2=await h.invite(a,'customer','customer2');
  const crm=await ok('POST','/api/customer-profile',{name:'Synthetic customer',phone:'0000000000'},customer);
  await ok('POST','/api/customer-profile',{name:'Synthetic other customer'},customer2);
  const site=await ok('POST','/api/sites',{name:'Test site',address:'Synthetic address'},customer);
  const asset=await ok('POST','/api/assets',{site_id:site.id,name:'Test AC',serial:'SYNTHETIC-001'},customer);
  const booking={date:future(),minute:540,site_id:site.id,items:[{service_id:service.id,quantity:2,asset_id:asset.id}]};
  let job;
  await t.test('availability is anonymous; idempotent concurrent booking persists once; tenant/customer spoofing denied',async()=>{
   const slots=await ok('POST','/api/availability',{date:booking.date,items:booking.items},customer);
   assert.equal(slots.duration_min,90);assert.equal(slots.price_satang,130000);assert(slots.slots.some(s=>s.minute===540));assert(!JSON.stringify(slots.slots).includes(tech.user_id));
   const key=randomUUID();const results=await Promise.all([h.request('POST','/api/jobs',{...booking,tenant_id:b.tenant_id,role:'owner'},customer,{'Idempotency-Key':key}),h.request('POST','/api/jobs',{...booking,tenant_id:b.tenant_id,role:'owner'},customer,{'Idempotency-Key':key})]);
   assert.deepEqual(results.map(r=>r.status),[201,201]);assert.equal(results[0].data.id,results[1].data.id);job=results[0].data;
   assert.equal(job.tenant_id,a.tenant_id);assert.equal(job.source,'OWN');assert.equal(job.marketplace_fee_satang,0);
   assert.equal((await h.request('POST','/api/jobs',{...booking,minute:600},customer,{'Idempotency-Key':key})).data.error,'IDEMPOTENCY_CONFLICT');
   assert.equal((await h.request('GET',`/api/jobs/${job.id}`,undefined,b)).status,404);
   assert.equal((await h.request('GET',`/api/jobs/${job.id}`,undefined,customer2)).status,404);
   assert.equal((await h.request('POST','/api/jobs',booking,customer2,{'Idempotency-Key':randomUUID()})).status,404);
   assert.equal((await h.request('POST','/api/assets',{site_id:site.id,name:'Hijack'},b)).status,400);
  });
  await t.test('one calendar prevents OWN/MARKETPLACE/REFERRAL races, caps apply, locked days cannot be closed',async()=>{
   const raced={...booking,date:future(4),minute:600,customer_id:crm.id,technician_id:tech.user_id};
   const results=await Promise.all(['OWN','MARKETPLACE','REFERRAL'].map(source=>h.request('POST','/api/jobs',{...raced,source},a,{'Idempotency-Key':randomUUID()})));
   assert.equal(results.filter(r=>r.status===201).length,1);assert.equal(results.filter(r=>r.status===409).length,2);
   const reserved=results.find(r=>r.status===201).data;
   await assert.rejects(h.db.tx(a.tenant_id,c=>c.query('UPDATE allocations SET technician_id=$3,start_at=$4,busy_end_at=$4::timestamptz+interval \'90 minutes\' WHERE tenant_id=$1 AND job_id=$2',[a.tenant_id,job.id,tech.user_id,reserved.start_at])),{code:'23P01'});
   const denied=await h.request('POST','/api/work-days',{technician_id:tech.user_id,date:raced.date,available:false,start_min:540,end_min:1080,max_jobs:4,max_units:null},a);
   assert.equal(denied.status,409);assert.equal(denied.data.error,'LOCKED_DAY_CANNOT_CLOSE');
   await ok('POST','/api/work-days',{technician_id:tech.user_id,date:future(5),available:true,start_min:540,end_min:1080,max_jobs:1,max_units:2},a);
   await command('/api/jobs',{...raced,date:future(5),minute:540},a);
   assert.equal((await h.request('POST','/api/jobs',{...raced,date:future(5),minute:900},a,{'Idempotency-Key':randomUUID()})).status,409);
  });
  await t.test('technician only assigned jobs; explicit acceptance, evidence and customer completion; snapshot and travel buffer survive',async()=>{
   const assigned=job.technician_id===tech.user_id?tech:tech2,other=job.technician_id===tech.user_id?tech2:tech;
   assert.equal((await h.request('GET',`/api/jobs/${job.id}`,undefined,other)).status,404);
   assert.equal((await h.request('POST',`/api/jobs/${job.id}/transition`,{action:'travel'},assigned,{'Idempotency-Key':randomUUID()})).status,403);
   await command(`/api/jobs/${job.id}/transition`,{action:'accept_assignment'},assigned);
   await command(`/api/jobs/${job.id}/transition`,{action:'travel'},assigned);
   await command(`/api/jobs/${job.id}/transition`,{action:'checkin'},assigned);
   assert.equal((await h.request('POST',`/api/jobs/${job.id}/transition`,{action:'complete'},assigned,{'Idempotency-Key':randomUUID()})).data.error,'COMPLETION_EVIDENCE_REQUIRED');
   await ok('PATCH',`/api/services/${service.id}`,{name:service.name,price_satang:99000,first_min:60,additional_min:30,active:true,version:1},a,200);
   const quote=await command(`/api/jobs/${job.id}/quotes`,{reason:'Synthetic extra cleaning',delta_satang:10000,extra_min:30},assigned);
   assert.equal((await h.request('POST',`/api/jobs/${job.id}/quotes/${quote.id}/decision`,{accept:true},a,{'Idempotency-Key':randomUUID()})).status,403);
   await command(`/api/jobs/${job.id}/quotes/${quote.id}/decision`,{accept:true},customer);
   const evidence=await command(`/api/jobs/${job.id}/evidence`,{note:'Synthetic work evidence',checklist:{safety:true,service:true,cleanup:true},photo_base64:photo},assigned);
   assert.equal((await h.request('GET',`/api/jobs/${job.id}/evidence/${evidence.id}`,undefined,b)).status,404);
   assert.equal((await h.request('GET',`/api/jobs/${job.id}/evidence/${evidence.id}`,undefined,customer)).status,200);
   await command(`/api/jobs/${job.id}/transition`,{action:'complete'},assigned);
   assert.equal((await h.request('POST',`/api/jobs/${job.id}/transition`,{action:'approve'},assigned,{'Idempotency-Key':randomUUID()})).status,403);
   const final=await command(`/api/jobs/${job.id}/transition`,{action:'approve'},customer);
   assert.equal(final.state,'ACCEPTED');assert.equal(final.price_satang,140000);assert.equal(final.snapshot.lines[0].unit_price_satang,65000);
   const allocation=(await admin.query('SELECT active,extract(epoch from busy_end_at-start_at)/60 AS minutes FROM allocations WHERE tenant_id=$1 AND job_id=$2',[a.tenant_id,job.id])).rows[0];
   assert(allocation.active);assert.equal(Number(allocation.minutes),150);
   assert.equal((await h.request('POST',`/api/jobs/${job.id}/transition`,{action:'cancel',reason:'Cannot erase work'},a,{'Idempotency-Key':randomUUID()})).status,409);
  });
  await t.test('urgent offers: atomic duplicate, accept race, partial decline, fallback, expiry and cancellation',async()=>{
   await ok('POST','/api/technicians/ready',{ready:true},tech);await ok('POST','/api/technicians/ready',{ready:true},tech2);
   const body={...booking,date:future(6),mode:'urgent'};
   const key=randomUUID();const rs=await Promise.all([command('/api/jobs',body,customer,key),command('/api/jobs',body,customer,key)]);assert.equal(rs[0].id,rs[1].id);const urgent=rs[0];assert.equal(urgent.state,'SEARCHING');
   const offers=await ok('GET','/api/offers',undefined,tech,200);assert(offers.some(o=>o.job_id===urgent.id));
   const results=await Promise.all([tech,tech2].map(s=>h.request('POST',`/api/jobs/${urgent.id}/offer`,{accept:true},s,{'Idempotency-Key':randomUUID()})));
   assert.equal(results.filter(r=>r.status===201).length,1);assert.equal((await admin.query('SELECT count(*)::int AS n FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active',[a.tenant_id,urgent.id])).rows[0].n,1);
   const declined=await command('/api/jobs',{...body,minute:900},customer);
   await command(`/api/jobs/${declined.id}/offer`,{accept:false},tech);
   assert.equal((await ok('GET',`/api/jobs/${declined.id}`,undefined,a,200)).state,'SEARCHING');
   await command(`/api/jobs/${declined.id}/offer`,{accept:false},tech2);
   assert.equal((await ok('GET',`/api/jobs/${declined.id}`,undefined,a,200)).state,'ADMIN_FALLBACK');
   await command(`/api/jobs/${declined.id}/dispatch`,{},a);
   await admin.query("UPDATE offers SET expires_at=now()-interval '1 second' WHERE tenant_id=$1 AND job_id=$2",[a.tenant_id,declined.id]);
   await ok('POST','/api/dispatch/sweep',{},a);
   assert.equal((await ok('GET',`/api/jobs/${declined.id}`,undefined,a,200)).state,'ADMIN_FALLBACK');
   const race=await command('/api/jobs',{...body,date:future(7)},customer);
   const mixed=await Promise.all([h.request('POST',`/api/jobs/${race.id}/offer`,{accept:true},tech,{'Idempotency-Key':randomUUID()}),h.request('POST',`/api/jobs/${race.id}/transition`,{action:'cancel',reason:'Synthetic cancellation'},customer,{'Idempotency-Key':randomUUID()})]);
   assert.equal(mixed[1].status,201);assert.equal((await ok('GET',`/api/jobs/${race.id}`,undefined,a,200)).state,'CANCELLED');
   assert.equal((await admin.query('SELECT count(*)::int AS n FROM allocations WHERE tenant_id=$1 AND job_id=$2 AND active',[a.tenant_id,race.id])).rows[0].n,0);
  });
  await t.test('audit failure rolls back job/allocation/idempotency; export remains scoped',async()=>{
   const count=async()=>(await admin.query('SELECT count(*)::int AS n FROM jobs WHERE tenant_id=$1',[a.tenant_id])).rows[0].n;const before=await count();
   await admin.query('REVOKE INSERT ON audit_log FROM findfix_app');
   try {assert.equal((await h.request('POST','/api/jobs',{...booking,date:future(9)},customer,{'Idempotency-Key':randomUUID()})).status,500);} finally {await admin.query('GRANT INSERT ON audit_log TO findfix_app');}
   assert.equal(await count(),before);
   const data=await ok('GET','/api/export',undefined,a,200);assert(data.jobs.length>0);assert(data.jobs.every(j=>j.tenant_id===a.tenant_id));assert.equal(data.customers.length,2);
   assert.equal((await h.request('GET','/api/export',undefined,tech)).status,403);
  });
 } finally {await admin.end();await h.close();}
});
