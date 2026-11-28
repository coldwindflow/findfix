"use strict";
// M04 Phase A: trust boundaries. The runtime database role must not be able to forge application flags (plain GUCs) to bypass
// protected writes; only a signed context event, which needs the signing key held by the application process, may do so.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const code = async (promise) => {
  try {
    await promise;
    return "OK";
  } catch (e) {
    return e.message;
  }
};
test("trust boundaries: forged flags cannot bypass stock or schedule protection", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("tb");
    const itemId = randomUUID(), locId = randomUUID();
    const tenant = (await admin.query("SELECT id FROM tenants WHERE slug=$1", [owner.slug])).rows[0].id;
    await admin.query("INSERT INTO inventory_items(tenant_id,id,sku,name,unit) VALUES($1,$2,'TB-1','x','ชิ้น')", [tenant, itemId]);
    await admin.query("INSERT INTO inventory_locations(tenant_id,id,name,kind) VALUES($1,$2,'L','WAREHOUSE')", [tenant, locId]);

    await t.test("a plain app.stock_fn flag no longer authorises direct writes to stock tables", async () => {
      const attempt = (sql, args) => code(h.tenantTx(owner, async (c) => {
        await c.query("SELECT set_config('app.stock_fn','on',true)");
        await c.query(sql, args);
      }));
      const bal = await attempt("INSERT INTO stock_balances(tenant_id,item_id,location_id,qty,value_satang) VALUES($1,$2,$3,5,500)", [tenant, itemId, locId]);
      assert.notEqual(bal, "OK", "forged flag must not allow balance writes");
      const mov = await attempt("INSERT INTO stock_movements(tenant_id,item_id,location_id,kind,qty_delta,value_delta_satang,balance_qty,balance_value_satang,created_by) VALUES($1,$2,$3,'RECEIPT',5,500,5,500,$4)", [tenant, itemId, locId, owner.user_id]);
      assert.notEqual(mov, "OK", "forged flag must not allow movement writes");
      assert.equal((await admin.query("SELECT count(*)::int n FROM stock_movements WHERE tenant_id=$1", [tenant])).rows[0].n, 0);
    });
    await t.test("a forged signed-context event is rejected (bad signature) and grants nothing", async () => {
      const forged = JSON.stringify({ tenant, user: owner.user_id, kind: "user", scope: "request", event: "stock", tx: "1", expires: Math.floor(Date.now() / 1000) + 60 });
      const r = await code(h.tenantTx(owner, async (c) => {
        await c.query("SELECT set_config('app.context',$1,true),set_config('app.signature','00',true)", [forged]);
        await c.query("INSERT INTO stock_balances(tenant_id,item_id,location_id,qty,value_satang) VALUES($1,$2,$3,5,500)", [tenant, itemId, locId]);
      }));
      assert.notEqual(r, "OK");
    });
    await t.test("the runtime role cannot read the signing key and cannot sign for itself", async () => {
      const r = await code(h.tenantTx(owner, (c) => c.query("SELECT secret FROM authz.context_key")));
      assert.match(r, /permission denied|does not exist/);
    });
    await t.test("a customer cannot forge app.schedule_event to write service schedules", async () => {
      const login = await h.invite(owner, "customer", "tbc");
      const cust = (await h.request("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้า" }, owner)).data;
      const svc = (await h.request("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner)).data;
      const r = await code(h.tenantTx(login, async (c) => {
        await c.query("SELECT set_config('app.schedule_event','on',true)");
        await c.query("INSERT INTO service_schedules(tenant_id,customer_id,service_id,interval_days,reminder_offsets,last_service_on,next_due_on) VALUES($1,$2,$3,30,ARRAY[7],current_date,current_date+30)", [tenant, cust.id, svc.id]);
      }));
      assert.notEqual(r, "OK", "forged schedule flag must not allow inserts");
      assert.equal((await admin.query("SELECT count(*)::int n FROM service_schedules WHERE tenant_id=$1", [tenant])).rows[0].n, 0);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
