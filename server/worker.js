"use strict";
// Background processing on ONE worker. Each task is isolated (a failure never stops the others), idempotent, tenant-scoped where it touches tenant data,
// guarded by a transaction-scoped advisory lock inside the database (two workers can run safely; a crash rolls the unit back) and recorded in worker_runs.
const { calendarLock } = require("./scheduling/core");
const { signedContext } = require("./security-context");

// Offer expiry (unchanged behaviour): pending offers expire and unassigned jobs fall back to the administrator.
async function sweep(db) {
  const tenants = await db.tx(null, async (client) => {
    await signedContext(client, {}, { kind: "system", scope: "offer-expiry" });
    return client.query("SELECT id FROM tenants WHERE status IN ('trial','active')");
  });
  let count = 0;
  for (const tenant of tenants.rows) count += await sweepTenant(db, tenant.id);
  return count;
}
async function sweepTenant(db, tenantId) {
  let count = 0;
  await db.tx(null, async (client) => {
    // Fresh tenant context for each unit of work; never inherit a request actor.
    await signedContext(client, { tenant_id: tenantId }, { kind: "system", scope: "offer-expiry" });
    const active = await client.query("SELECT id FROM tenants WHERE id=$1 AND status IN ('trial','active')", [tenantId]);
    if (!active.rowCount) return;
    await calendarLock(client, { tenant_id: tenantId });
    await client.query("UPDATE offers SET status='expired' WHERE tenant_id=$1 AND status='pending' AND expires_at<=now()", [tenantId]);
    const changed = await client.query(
      `UPDATE jobs j SET state='ADMIN_FALLBACK',version=version+1,updated_at=now() WHERE tenant_id=$1 AND state='SEARCHING'
       AND NOT EXISTS(SELECT 1 FROM offers o WHERE o.tenant_id=j.tenant_id AND o.job_id=j.id AND o.status='pending') RETURNING id`,
      [tenantId],
    );
    for (const row of changed.rows) {
      await client.query("INSERT INTO audit_log(tenant_id,actor_id,action,entity_id,detail,actor_kind) VALUES($1,NULL,'dispatch.fallback',$2,'{\"worker\":\"offer-expiry\"}','system')", [tenantId, row.id]);
      await client.query("INSERT INTO outbox(tenant_id,event_type,entity_id) VALUES($1,'dispatch.fallback',$2)", [tenantId, row.id]);
      count++;
    }
  });
  return count;
}
const codeOf = (e) => String(e.code || e.name || "ERROR").slice(0, 60);
async function record(db, task, tenantId, status, processed, error) {
  await db.tx(null, async (client) => {
    await signedContext(client, {}, { kind: "system", scope: "offer-expiry" });
    await client.query("SELECT public.worker_log($1,$2,$3,$4,$5)", [task, tenantId, status, processed, error]);
  }).catch(() => {});
}
// Runs one database task function inside a system transaction; an error is recorded in worker_runs by a separate transaction.
async function runDb(db, task, tenantId, sql, args = []) {
  try {
    return await db.tx(null, async (client) => {
      await signedContext(client, tenantId ? { tenant_id: tenantId } : {}, { kind: "system", scope: "offer-expiry" });
      return (await client.query(sql, args)).rows[0].n;
    });
  } catch (e) {
    await record(db, task, tenantId, "ERROR", 0, codeOf(e));
    return null;
  }
}
async function sweepBookingRequests(db, tenantId) {
  return db.tx(null, async (client) => {
    const ctx = { tenant_id: tenantId };
    await signedContext(client, ctx, { kind: "system", scope: "notify" });
    return require("./booking-requests").expireRequests(client, ctx);
  });
}
// One pass over every task. Returns a summary (used by the periodic timer and by tests).
async function runOnce(db) {
  const summary = {};
  const tenants = (await db.tx(null, async (client) => {
    await signedContext(client, {}, { kind: "system", scope: "offer-expiry" });
    return client.query("SELECT id FROM tenants WHERE status IN ('trial','active')");
  })).rows;
  const add = (k, v) => { if (v !== null) summary[k] = (summary[k] || 0) + Math.max(v, 0); };
  for (const t of tenants) {
    try { add("offer_expiry", await sweepTenant(db, t.id)); } catch (e) { await record(db, "offer_expiry", t.id, "ERROR", 0, codeOf(e)); }
    try { add("booking_request_expiry", await sweepBookingRequests(db, t.id)); } catch (e) { await record(db, "booking_request_expiry", t.id, "ERROR", 0, codeOf(e)); }
    add("tenant_alerts", await runDb(db, "tenant_alerts", t.id, "SELECT public.worker_tenant_alerts($1) AS n", [t.id]));
  }
  add("subscription_lifecycle", await runDb(db, "subscription_lifecycle", null, "SELECT public.worker_subscription_lifecycle() AS n"));
  add("network_expiry", await runDb(db, "network_expiry", null,
    `WITH expiry AS MATERIALIZED (SELECT public.worker_network_expiry() AS n)
     SELECT CASE WHEN n<0 THEN n ELSE n+public.worker_dispatch_expiry() END AS n FROM expiry`));
  try {
    const delivered = await require("./notify").deliverDue(db);
    summary.notifications = Object.values(delivered).reduce((a, b) => a + b, 0);
    await record(db, "notification_delivery", null, "OK", summary.notifications, null);
  } catch (e) {
    await record(db, "notification_delivery", null, "ERROR", 0, codeOf(e));
  }
  return summary;
}
function startWorker(db) {
  let running = false;
  const intervalMs = Number(process.env.WORKER_INTERVAL_MS) >= 500 ? Number(process.env.WORKER_INTERVAL_MS) : 60000;
  require("./ops").workerTick(true, intervalMs); // the worker is expected from now on; counts as the first heartbeat
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    const ops = require("./ops");
    try {
      await runOnce(db);
      ops.workerTick(true, intervalMs);
    } catch (e) {
      ops.log("error", "Background work failed", { code: e.code || e.name });
      ops.workerTick(false, intervalMs);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
module.exports = { sweep, sweepTenant, runOnce, startWorker };
