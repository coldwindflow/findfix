"use strict";
const { calendarLock } = require("./scheduling/core");
const { signedContext } = require("./security-context");
async function sweep(db) {
  const tenants = await db.tx(null, async (client) => {
    await signedContext(client, {}, { kind: "system", scope: "offer-expiry" });
    return client.query(
      "SELECT id FROM tenants WHERE status IN ('trial','active')",
    );
  });
  let count = 0;
  for (const tenant of tenants.rows)
    await db.tx(null, async (client) => {
      // Fresh tenant context for each unit of work; never inherit a request actor.
      await signedContext(
        client,
        { tenant_id: tenant.id },
        { kind: "system", scope: "offer-expiry" },
      );
      const active = await client.query(
        "SELECT id FROM tenants WHERE id=$1 AND status IN ('trial','active')",
        [tenant.id],
      );
      if (!active.rowCount) return;
      await calendarLock(client, { tenant_id: tenant.id });
      await client.query(
        "UPDATE offers SET status='expired' WHERE tenant_id=$1 AND status='pending' AND expires_at<=now()",
        [tenant.id],
      );
      const changed = await client.query(
        `UPDATE jobs j SET state='ADMIN_FALLBACK',version=version+1,updated_at=now() WHERE tenant_id=$1 AND state='SEARCHING'
    AND NOT EXISTS(SELECT 1 FROM offers o WHERE o.tenant_id=j.tenant_id AND o.job_id=j.id AND o.status='pending') RETURNING id`,
        [tenant.id],
      );
      for (const row of changed.rows) {
        await client.query(
          "INSERT INTO audit_log(tenant_id,actor_id,action,entity_id,detail,actor_kind) VALUES($1,NULL,'dispatch.fallback',$2,'{\"worker\":\"offer-expiry\"}','system')",
          [tenant.id, row.id],
        );
        await client.query(
          "INSERT INTO outbox(tenant_id,event_type,entity_id) VALUES($1,'dispatch.fallback',$2)",
          [tenant.id, row.id],
        );
        count++;
      }
    });
  return count;
}
function startWorker(db) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await sweep(db);
      await require("./notify").deliverDue(db);
    } catch (e) {
      console.error("Background work failed", { code: e.code || e.name });
    } finally {
      running = false;
    }
  }, Number(process.env.WORKER_INTERVAL_MS) >= 500 ? Number(process.env.WORKER_INTERVAL_MS) : 60000);
  timer.unref();
  return () => clearInterval(timer);
}
module.exports = { sweep, startWorker };
