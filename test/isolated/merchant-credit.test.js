"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Client } = require("pg");
const { withTestDatabase } = require("../../scripts/test-database");
const { harness } = require("../integration/helpers");
const { seedMarketplace, NET, PASSWORD } = require("../../scripts/lib/mp-fixture");
const { FEES } = require("../../scripts/lib/commercial-catalogue");
const { backup } = require("../../scripts/backup");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const versions = visits => visits.map(({ id, version }) => ({ id, version }));
const daySlot = 600;

test("merchant credits use the signed tenant, fee policy and one atomic ledger for Marketplace bookings", t => withTestDatabase(() => exercise(t)));

async function exercise(t) {
  const h = await harness();
  const db = new Client({connectionString: process.env.MIGRATION_DATABASE_URL});
  await db.connect();
  const sql = async (q, args) => (await db.query(q,args)).rows;
  const req = (m,p,b,s,headers={}) => h.request(m,p,b,s,{"Idempotency-Key":randomUUID(),...headers});
  const ok = async (m,p,b,s,status=201,headers={},error) => {
    const result = await req(m,p,b,s,headers);
    assert.equal(result.status,status,`${m} ${p}: ${JSON.stringify(result.data)}`);
    if(error) assert.equal(result.data.error,error);
    return result.data;
  };
  const session = r => ({cookie:r.cookie,csrf:r.data.csrf_token});
  try {
    const fixture = await seedMarketplace({req,admin:db,tag:"merchant-credit",second:true});
    const merchant = fixture.providers.find(p=>p.key==="p1");
    const outsider = fixture.providers.find(p=>p.key==="p6").tenant;
    const {tenant,slug} = merchant, owner = tenant.owner;
    const platform = fixture.moderator;
    const adminPath = `/api/platform/tenants/${tenant.id}/merchant-credit`;
    const wallet = "/api/merchant-credit";
    const report = () => ok("GET",wallet,undefined,owner,200);
    const grant = (bucket,amount) => ({action:"grant",bucket,amount_satang:amount,reason:"Synthetic accounting fixture",request_key:randomUUID()});
    const ledger = () => sql("SELECT bucket,kind,amount_satang::int,job_id,engagement_id,policy_id FROM merchant_credit_ledger WHERE tenant_id=$1 ORDER BY sequence",[tenant.id]);

    const editorUser = await h.register("credit-editor");
    const editorLogin = async () => {
      await sql("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')",[editorUser.user_id]);
      await sql("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'MONETIZATION_EDIT')",[editorUser.user_id]);
      return session(await req("POST","/api/platform/login",{email:editorUser.email,password:PASSWORD}));
    };
    const editor = await editorLogin();
    const [moderator] = await sql("SELECT user_id FROM platform_admin_scopes WHERE scope='MODERATION_ADMIN'");
    await sql("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'MONETIZATION_APPROVE'),($1,'MONETIZATION_ACTIVATE')",[moderator.user_id]);
    const f = await ok("POST","/api/platform/policies",{kind:"MARKETPLACE_FEE",...FEES[0]},editor);
    await ok("POST",`/api/platform/policies/${f.id}/approve`,{note:"Synthetic approved fee fixture"},platform);
    await sql("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'");
    await ok("POST",`/api/platform/policies/${f.id}/activate`,{},platform);
    await sql("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic credit test')",[tenant.id]);
    await ok("PUT",`/api/marketplace/services/${tenant.service.id}`,{mode:"BOTH",published:true,category_id:fixture.categories.aircon},owner,200);
    const {services:[service]} = await ok("GET",`/api/public/providers/${slug}/services`,undefined,undefined,200);
    const buyerResponse = await req("POST","/api/network/register",{email:"credit-buyer@example.test",password:PASSWORD,name:"Synthetic buyer",role:"consumer"});
    assert.equal(buyerResponse.status,201);
    const buyer = session(buyerResponse);
    const contact = {provider_slug:slug,contact_name:"Synthetic buyer",contact_phone:"0000000001",address:"Synthetic site"};
    const bookSingle = async offset => {
      const input = {provider_slug:slug,service:service.id,date:day(offset),quantity:1};
      const slots = await ok("POST","/api/consumer/instant/availability",input,buyer,201,NET);
      const slot = slots.slots.find(x=>x.minute===daySlot);
      assert.ok(slot);
      const booked = await ok("POST","/api/consumer/instant/book",{...input,...contact,minute:slot.minute,quote_fingerprint:slots.quote_fingerprint,
        after_hours_satang:slot.after_hours_satang},buyer,201,NET);
      return (await sql("SELECT id,version FROM jobs WHERE engagement_id=$1",[booked.engagement_id]))[0];
    };
    const confirm = (job, key=randomUUID()) => req("POST",`/api/jobs/${job.id}/request/accept`,{expected_version:job.version},owner,{"Idempotency-Key":key});
    const bookBatch = async offset => {
      const visits = [];
      for(const n of [offset,offset+1]) {
        const input = {date:day(n),minute:daySlot,service:service.id,quantity:1,config_hash:service.config_hash};
        const priced = await ok("POST","/api/consumer/instant/series/preview",{...input,provider_slug:slug},buyer,201,NET);
        visits.push({...input,after_hours_satang:priced.after_hours_satang,quote_fingerprint:priced.quote_fingerprint});
      }
      return ok("POST","/api/consumer/instant/series",{...contact,kind:"MULTI_VISIT",visits},buyer,201,NET);
    };

    await t.test("grant, retry, correction and read access stay synthetic and tenant scoped",async()=>{
      assert.equal((await report()).pilot_bucket,null);
      const request = grant("PAID",1300);
      await ok("POST",adminPath,request,owner,401);
      const [a,b] = await Promise.all([req("POST",adminPath,request,platform),req("POST",adminPath,request,platform)]);
      assert.deepEqual([a.status,b.status],[201,201]);
      assert.equal(a.data.id,b.data.id);
      assert.deepEqual([a.data.changed,b.data.changed].sort(),[false,true]);
      await ok("POST",adminPath,{...request,amount_satang:1301},platform,409,{},"IDEMPOTENCY_CONFLICT");
      await ok("POST",adminPath,grant("PROMOTIONAL",100000),platform);
      const reverse = {action:"reverse_grant",grant_id:a.data.id,reason:"Synthetic grant keyed incorrectly",request_key:randomUUID()};
      await ok("POST",`/api/platform/tenants/${outsider.id}/merchant-credit`,reverse,platform,409,{},"CREDIT_GRANT_NOT_FOUND");
      const first = await ok("POST",adminPath,reverse,platform);
      const replay = await ok("POST",adminPath,reverse,platform);
      assert.equal(first.id,replay.id);
      await ok("POST",adminPath,{...reverse,request_key:randomUUID()},platform,409,{},"CREDIT_GRANT_ALREADY_REVERSED");
      assert.deepEqual((await report()).balances.map(x=>x.available_satang),[0,100000]);
      const stranger = await ok("GET",`${wallet}?tenant_id=${tenant.id}`,undefined,outsider.owner,200);
      assert.deepEqual(stranger.entries,[]);
      await assert.rejects(h.tenantTx(owner,c=>c.query("SELECT merchant_credit_report($1,NULL)",[outsider.id])),{code:"42501"});
      await assert.rejects(h.tenantTx(owner,c=>c.query("SELECT merchant_credit_admin($1,'pilot','PAID',NULL,NULL,NULL,'wrong actor')",[tenant.id])),{code:"42501"});
      await assert.rejects(h.tenantTx(owner,c=>c.query("UPDATE merchant_credit_accounts SET available_satang=100000")),{code:"42501"});
      await assert.rejects(db.query("DELETE FROM merchant_credit_ledger WHERE id=$1",[a.data.id]),{message:"HISTORY_IMMUTABLE"});
      await sql("UPDATE platform_settings SET value='true' WHERE key='real_billing_enabled'");
      try { await ok("POST",adminPath,grant("PAID",100),platform,409,{},"SYNTHETIC_CREDIT_DISABLED"); }
      finally { await sql("UPDATE platform_settings SET value='false' WHERE key='real_billing_enabled'"); }
    });
    await t.test("legacy bookings are exempt and concurrent confirmations cannot spend the same credit",async()=>{
      const old = await bookSingle(5);
      await ok("POST",adminPath,{action:"pilot",bucket:"PAID",reason:"Synthetic isolated bucket"},platform);
      await ok("POST",adminPath,grant("PAID",7200),platform);
      assert.equal((await confirm(old)).status,201);
      const a = await bookSingle(6), b = await bookSingle(7);
      const keyA = randomUUID(), keyB = randomUUID();
      const outcomes = await Promise.all([confirm(a,keyA),confirm(b,keyB)]);
      assert.deepEqual(outcomes.map(x=>x.status).sort(),[201,409], JSON.stringify(outcomes.map(x=>x.data)));
      const winner = outcomes[0].status===201 ? 0 : 1;
      const retry = await confirm([a,b][winner],[keyA,keyB][winner]);
      assert.deepEqual(retry.data,outcomes[winner].data);
      assert.equal(outcomes[1-winner].data.error,"CREDIT_INSUFFICIENT");
      const rows = (await ledger()).filter(l=>l.kind==="DEBIT"||l.kind==="RESERVE");
      assert.deepEqual(rows.map(l=>[l.kind,l.amount_satang,l.bucket,l.job_id,l.policy_id]),
        ["RESERVE","DEBIT"].map(k=>[k,7200,"PAID",[a,b][winner].id,f.id]));
      const available = (await report()).balances;
      assert.deepEqual(available.map(x=>[x.available_satang,x.reserved_satang,x.reconciled]),[[0,0,true],[100000,0,true]]);
      const [loser] = await sql("SELECT j.state,a.hold FROM jobs j JOIN allocations a ON (a.tenant_id,a.job_id)=(j.tenant_id,j.id) WHERE j.id=$1",[[a,b][1-winner].id]);
      assert.deepEqual(loser,{state:"REQUESTED",hold:true});
    });
    await t.test("batch confirmation rolls back every visit on a short balance and charges each visit once",async()=>{
      const series = await bookBatch(14);
      const ep = `/api/booking-series/${series.id}/confirm`, payload = {expected_visits:versions(series.visits)};
      await ok("POST",adminPath,grant("PAID",7200),platform);
      const before = await ledger();
      await ok("POST",ep,payload,owner,409,{},"CREDIT_INSUFFICIENT");
      assert.deepEqual(await ledger(),before);
      const states = await sql("SELECT state FROM jobs WHERE booking_series_id=$1 ORDER BY visit_number",[series.id]);
      assert.deepEqual(states.map(j=>j.state),["REQUESTED","REQUESTED"]);
      await ok("POST",adminPath,grant("PAID",7200),platform);
      const key = randomUUID();
      const confirmed = await ok("POST",ep,payload,owner,201,{"Idempotency-Key":key});
      assert.deepEqual(await ok("POST",ep,payload,owner,201,{"Idempotency-Key":key}),confirmed);
      const rows = (await ledger()).filter(x=>x.kind==="DEBIT");
      assert.equal(rows.length,3);
      assert.equal(new Set(rows.map(x=>x.engagement_id)).size,3);
      const views = (await report()).balances;
      assert.deepEqual(views.map(x=>[x.available_satang,x.reserved_satang,x.fee_satang,x.reconciled]),[[0,0,21600,true],[100000,0,0,true]]);
      const {entries} = await ok("GET",adminPath,undefined,platform,200);
      assert.ok(entries.every(x=>x.actor_id));
      assert.ok((await report()).entries.every(x=>x.actor_id===null));
      const rollback = fs.readFileSync("migrations/rollback/073_merchant_credit.down.sql","utf8");
      await assert.rejects(db.query(rollback),{message:"ROLLBACK_BLOCKED_MERCHANT_CREDIT_HISTORY"});
    });
    await t.test("promotional credit is selected explicitly, OWN is exempt and used grants cannot create a negative balance",async()=>{
      const before = await ledger();
      const c = await ok("POST","/api/customers",{name:"Synthetic OWN customer"},owner);
      const site = await ok("POST","/api/sites",{name:"Synthetic OWN site",address:"Synthetic",customer_id:c.id},owner);
      const job = await ok("POST","/api/jobs",{customer_id:c.id,site_id:site.id,date:day(16),minute:daySlot,items:[{service_id:tenant.service.id,quantity:1}]},owner);
      assert.deepEqual([job.source,job.marketplace_fee_satang],["OWN",0]);
      assert.deepEqual(await ledger(),before);
      const [usedGrant] = await sql("SELECT id FROM merchant_credit_ledger WHERE tenant_id=$1 AND kind='GRANT' AND bucket='PAID' AND amount_satang=7200 ORDER BY sequence LIMIT 1",[tenant.id]);
      await ok("POST",adminPath,{action:"reverse_grant",grant_id:usedGrant.id,reason:"Synthetic used grant",request_key:randomUUID()},platform,409,{},"CREDIT_INSUFFICIENT");
      assert.deepEqual(await ledger(),before);
      const pending = await bookSingle(17);
      await ok("POST",adminPath,{action:"pilot",bucket:"PROMOTIONAL",reason:"Synthetic explicit promotional funding"},platform);
      assert.equal((await confirm(pending)).status,201);
      assert.deepEqual((await report()).balances.map(x=>[x.bucket,x.available_satang,x.reserved_satang,x.fee_satang]),
        [["PAID",0,0,21600],["PROMOTIONAL",92800,0,7200]]);
    });
    await t.test("verified backup restores the ledger, projection and tenant isolation",async()=>{
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(),"findfix-credit-backup-"));
      let file;
      try {
        const result = await backup({ownerUrl:process.env.MIGRATION_DATABASE_URL,appUrl:process.env.DATABASE_URL,outDir});
        ({file} = result);
        const {manifest} = result;
        assert.equal(manifest.verification.ok,true);
        assert.deepEqual(manifest.verification.mismatched_tables,[]);
        assert.match(manifest.sha256,/^[a-f0-9]{64}$/);
        assert.equal(manifest.tables.merchant_credit_accounts.rows,2);
        assert.ok(manifest.tables.merchant_credit_ledger.rows>=10);
        const runtime = new Client({connectionString:process.env.DATABASE_URL});
        await runtime.connect();
        try { assert.equal((await runtime.query("SELECT count(*)::int AS n FROM merchant_credit_ledger")).rows[0].n,0); }
        finally { await runtime.end(); }
        t.diagnostic(`Verified populated credit backup/restore across ${manifest.verification.tables} tables`);
      } finally {
        if(file) {
          assert.equal(path.dirname(file),outDir);
          fs.unlinkSync(file);
          fs.unlinkSync(file+".json");
        }
        if(fs.readdirSync(outDir).length===0)fs.rmdirSync(outDir);
      }
    });
  } finally { await db.end(); await h.close(); }
}
