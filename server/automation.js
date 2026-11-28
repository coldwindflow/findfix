"use strict";
// M05 Phase A: configuration, alerts and observability for background automation, plus authorized replay of dead-lettered notifications.
// Nothing here sends anything by itself: replay creates a NEW queued notification (history stays intact) that passes the same send-time eligibility checks.
const { fail, integer, uuid, audit } = require("./lib");

const admins = ["owner", "admin"];
function installAutomation(route) {
  route("get", "/api/automation/settings", ["owner", "admin", "dispatcher"], async (db, req, ctx) => {
    const s = (await db.query("SELECT maintenance_alert_days,warranty_alert_days,sla_monitoring,failed_notification_alerts,updated_at FROM automation_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
    return s || { maintenance_alert_days: null, warranty_alert_days: null, sla_monitoring: false, failed_notification_alerts: false, note: "No policy is set: every automation is off until the business configures it." };
  });
  route("put", "/api/automation/settings", admins, async (db, req, ctx) => {
    const b = req.body;
    const days = (v) => (v === null || v === undefined || v === "" ? null : integer(v, 0, 365));
    if (typeof b.sla_monitoring !== "boolean" || typeof b.failed_notification_alerts !== "boolean") fail(400, "INVALID_SETTINGS");
    const r = await db.query(
      `INSERT INTO automation_settings(tenant_id,maintenance_alert_days,warranty_alert_days,sla_monitoring,failed_notification_alerts,updated_by) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(tenant_id) DO UPDATE SET maintenance_alert_days=EXCLUDED.maintenance_alert_days,warranty_alert_days=EXCLUDED.warranty_alert_days,sla_monitoring=EXCLUDED.sla_monitoring,failed_notification_alerts=EXCLUDED.failed_notification_alerts,updated_by=EXCLUDED.updated_by,updated_at=now()
       RETURNING maintenance_alert_days,warranty_alert_days,sla_monitoring,failed_notification_alerts`,
      [ctx.tenant_id, days(b.maintenance_alert_days), days(b.warranty_alert_days), b.sla_monitoring, b.failed_notification_alerts, ctx.user_id],
    );
    await audit(db, ctx, "automation.settings_saved", ctx.tenant_id, r.rows[0]);
    return r.rows[0];
  });
  route("get", "/api/automation/alerts", ["owner", "admin", "dispatcher", "accountant"], async (db, req, ctx) =>
    (await db.query("SELECT id,kind,ref_id,due_on::text,message,status,created_at FROM work_alerts WHERE tenant_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY (status='OPEN') DESC,created_at DESC LIMIT 200", [ctx.tenant_id, req.query.status ? String(req.query.status) : null])).rows);
  route("post", "/api/automation/alerts/:id/ack", ["owner", "admin", "dispatcher"], async (db, req, ctx) => {
    const r = await db.query("UPDATE work_alerts SET status='ACKNOWLEDGED',acknowledged_by=$3,acknowledged_at=now() WHERE tenant_id=$1 AND id=$2 AND status='OPEN' RETURNING id", [ctx.tenant_id, uuid(req.params.id), ctx.user_id]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return { acknowledged: true };
  });
  // Observable processing status for the tenant: latest run of each task, open alerts and dead-lettered (permanently failed) notifications.
  route("get", "/api/automation/status", admins, async (db, req, ctx) => ({
    runs: (await db.query("SELECT DISTINCT ON (task) task,status,processed,error_code,finished_at FROM worker_runs WHERE tenant_id=$1 ORDER BY task,id DESC", [ctx.tenant_id])).rows,
    open_alerts: (await db.query("SELECT count(*)::int n FROM work_alerts WHERE tenant_id=$1 AND status='OPEN'", [ctx.tenant_id])).rows[0].n,
    queued_notifications: (await db.query("SELECT count(*)::int n FROM notifications WHERE tenant_id=$1 AND status='queued'", [ctx.tenant_id])).rows[0].n,
    dead_letters: (await db.query("SELECT n.id,n.event_type,n.channel,n.status_reason,n.attempts,n.updated_at,EXISTS(SELECT 1 FROM notifications r WHERE r.tenant_id=n.tenant_id AND r.replay_of=n.id) AS replayed FROM notifications n WHERE n.tenant_id=$1 AND n.status='failed' ORDER BY n.updated_at DESC LIMIT 50", [ctx.tenant_id])).rows,
  }));
  route("post", "/api/notifications/:id/replay", admins, async (db, req, ctx) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["replay:" + String(req.params.id)]);
    const n = (await db.query("SELECT * FROM notifications WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!n) fail(404, "NOT_FOUND");
    if (n.status !== "failed") fail(409, "NOT_DEAD_LETTER");
    if ((await db.query("SELECT 1 FROM notifications WHERE tenant_id=$1 AND replay_of=$2", [ctx.tenant_id, n.id])).rowCount) fail(409, "ALREADY_REPLAYED");
    const r = await db.query(
      `INSERT INTO notifications(tenant_id,event_type,entity_id,entity_fingerprint,requires_current,recipient_kind,customer_id,user_id,address,channel,classification,purpose,legal_basis,subject,body,status,idempotency_key,next_attempt_at,replay_of)
       SELECT tenant_id,event_type,entity_id,entity_fingerprint,requires_current,recipient_kind,customer_id,user_id,address,channel,classification,purpose,legal_basis,subject,body,'queued','replay:'||id::text||':'||gen_random_uuid()::text,now(),id FROM notifications WHERE tenant_id=$1 AND id=$2 RETURNING id`,
      [ctx.tenant_id, n.id],
    );
    await audit(db, ctx, "notification.replayed", n.id, { new_id: r.rows[0].id });
    return { id: r.rows[0].id, replay_of: n.id, note: "A new notification is queued; eligibility, consent and suppression are checked again when it is sent." };
  });
}
function installPlatformWorker(proute) {
  proute("get", "/api/platform/worker", ["admin", "support"], async (client) => {
    const rows = (await client.query("SELECT DISTINCT ON (task) task,status,processed,error_code,finished_at,(now()-finished_at) AS age FROM worker_runs ORDER BY task,id DESC")).rows;
    const interval = Number(process.env.WORKER_INTERVAL_MS) >= 500 ? Number(process.env.WORKER_INTERVAL_MS) : 60000;
    return {
      interval_ms: interval,
      tasks: rows.map((r) => ({ ...r, stale: Date.now() - new Date(r.finished_at).getTime() > interval * 5 })),
      errors_last_hour: (await client.query("SELECT task,count(*)::int n FROM worker_runs WHERE status='ERROR' AND started_at>now()-interval '1 hour' GROUP BY task")).rows,
    };
  });
}
module.exports = { installAutomation, installPlatformWorker };
