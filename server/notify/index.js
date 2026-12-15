"use strict";
// Shared notification infrastructure: planning (inside the business transaction), send-time eligibility, delivery with
// retries and evidence, tenant settings/templates, inbox and contact preferences. External channels stay inactive until configured.
const { fail, text, integer, uuid, audit } = require("../lib");
const { signedContext } = require("../security-context");
const { CHANNELS, EVENTS, defaultTemplate, render, validateTemplate } = require("./events");
const { channelState, sendable, deliver, BOUNDARIES, sandboxAllowed } = require("./providers");

const MAX_ATTEMPTS = 5;
const staff = ["owner", "admin", "dispatcher"];
const hooks = { trackingUrl: async () => "", renderInbox: async (db, ctx, rows) => rows };
const when = (date, zone) => new Intl.DateTimeFormat("th-TH", { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(date));
const fingerprint = (job) => `${new Date(job.start_at).toISOString()}|${job.technician_id || ""}`;

async function settingsMap(db, tenantId) {
  const rows = (await db.query("SELECT * FROM notification_channel_settings WHERE tenant_id=$1", [tenantId])).rows;
  return Object.fromEntries(rows.map((r) => [r.channel, r]));
}
async function templateFor(db, tenantId, eventType, channel) {
  const row = (
    await db.query("SELECT subject,body FROM notification_templates WHERE tenant_id=$1 AND event_type=$2 AND channel=$3 AND locale='th' AND active", [tenantId, eventType, channel])
  ).rows[0];
  return row || defaultTemplate(eventType, channel);
}
async function loadJob(db, tenantId, jobId) {
  return (
    await db.query(
      `SELECT j.id,j.state,j.start_at,j.technician_id,j.customer_id,j.snapshot,j.request_note,c.user_id AS customer_user,c.name AS customer_name,c.phone,c.email,t.name AS tenant_name,t.timezone
         FROM jobs j JOIN customers c ON c.tenant_id=j.tenant_id AND c.id=j.customer_id JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND j.id=$2`,
      [tenantId, jobId],
    )
  ).rows[0];
}
function variables(job, extra = {}) {
  return {
    customer_name: job.customer_name,
    tenant_name: job.tenant_name,
    service: (job.snapshot?.lines || []).map((l) => l.name).join(", "),
    when: when(job.start_at, job.timezone),
    status_text: "",
    tracking_url: "",
    ...extra,
  };
}
// One notification per (recipient, channel). Disabled channels create nothing; enabled-but-not-sendable channels are recorded as inactive, never as sent.
async function enqueue(db, ctx, { type, job, vars, entityId = job.id, key, notBefore = null, stale = false, fp = null }) {
  const def = EVENTS[type];
  const settings = await settingsMap(db, ctx.tenant_id);
  const targets = [];
  if (def.audience === "customer") {
    if (job.customer_user) targets.push({ channel: "IN_APP", user_id: job.customer_user });
    if (job.email) targets.push({ channel: "EMAIL", address: job.email });
    if (job.phone) targets.push({ channel: "SMS", address: job.phone });
  } else if (def.audience === "staff") {
    // Shop staff who decide requests: owner, admin and dispatcher (in-app only).
    for (const u of (await db.query("SELECT user_id FROM memberships WHERE tenant_id=$1 AND active AND role IN ('owner','admin','dispatcher') ORDER BY user_id", [ctx.tenant_id])).rows)
      targets.push({ channel: "IN_APP", user_id: u.user_id });
  } else if (job.technician_id) targets.push({ channel: "IN_APP", user_id: job.technician_id });
  let planned = 0;
  for (const target of targets) {
    const setting = settings[target.channel];
    if (target.channel !== "IN_APP" && !setting?.enabled) continue;
    const state = channelState(target.channel, setting);
    const template = await templateFor(db, ctx.tenant_id, type, target.channel);
    const customerAudience = def.audience === "customer";
    const content = customerAudience ? vars : { ...vars, tracking_url: (vars.tracking_url || "").split("#")[0] };
    // No ON CONFLICT: its arbiter check would apply the inbox SELECT policy to rows planned for other users. A duplicate key means already planned.
    await db.query("SAVEPOINT plan_notification");
    let inserted = 0;
    try {
      const result = await db.query(
      `INSERT INTO notifications(tenant_id,event_type,entity_id,entity_fingerprint,requires_current,recipient_kind,customer_id,user_id,address,channel,classification,purpose,legal_basis,subject,body,status,status_reason,idempotency_key,next_attempt_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,COALESCE($19,now()))`,
      [
        ctx.tenant_id, type, entityId, fp ?? (stale ? fingerprint(job) : null), !!def.requiresCurrent || stale || fp !== null,
        customerAudience ? "customer" : "user", customerAudience ? job.customer_id : null, target.user_id || null, target.address || null,
        target.channel, def.classification, def.purpose, def.legal_basis,
        render(template.subject, content), render(template.body, content),
        sendable(state) ? "queued" : "inactive", sendable(state) ? null : `CHANNEL_${state.toUpperCase()}`,
        `${key}:${target.channel}:${target.user_id || target.address}`, notBefore,
      ],
    );
      inserted = result.rowCount;
      await db.query("RELEASE SAVEPOINT plan_notification");
    } catch (e) {
      await db.query("ROLLBACK TO SAVEPOINT plan_notification");
      if (e.code !== "23505") throw e;
    }
    planned += inserted;
  }
  return planned;
}
async function cancelStaleReminders(db, ctx, job) {
  await db.query(
    "UPDATE notifications SET status='cancelled',status_reason='JOB_CHANGED',updated_at=now() WHERE tenant_id=$1 AND entity_id=$2 AND event_type='appointment.reminder' AND status='queued' AND entity_fingerprint IS DISTINCT FROM $3",
    [ctx.tenant_id, job.id, job.state === "CONFIRMED" ? fingerprint(job) : ""],
  );
}
async function planReminder(db, ctx, job, tracking) {
  await cancelStaleReminders(db, ctx, job);
  if (job.state !== "CONFIRMED") return;
  const start = new Date(job.start_at).getTime(), now = Date.now();
  let at = start - 24 * 3600e3;
  if (at < now) at = Math.max(now + 60e3, start - 2 * 3600e3);
  if (at >= start - 30 * 60e3) return;
  await enqueue(db, ctx, { type: "appointment.reminder", job, vars: variables(job, { tracking_url: tracking }), key: `appointment.reminder:${job.id}:${fingerprint(job)}`, notBefore: new Date(at), stale: true });
}
const STATUS = { "job.travel": "ช่างกำลังเดินทางไปหาคุณ", "job.checkin": "ช่างเริ่มปฏิบัติงานแล้ว" };
// Called by audit() inside the same transaction as the business change, so a notification exists if and only if the change committed.
// FF-V5-03: audit action -> [customer event, text for the shop's staff notice].
const REQUEST_EVENTS = {
  "booking.requested": ["booking.requested", "คำขอจองใหม่ รอร้านยืนยัน"],
  "booking.request_accepted": ["booking.request_accepted", null],
  "booking.request_declined": ["booking.request_declined", null],
  "booking.request_countered": ["booking.request_countered", null],
  "booking.request_expired": ["booking.request_expired", "คำขอจองหมดเวลาโดยยังไม่ได้ตอบ"],
  "booking.request_withdrawn": [null, "ลูกค้ายกเลิกคำขอจอง"],
  "booking.request_waiting": [null, "ลูกค้าเลือกรอการยืนยันต่อ"],
  "booking.counter_accepted": ["booking.request_accepted", "ลูกค้ายอมรับเวลาที่ร้านเสนอ"],
  "booking.counter_declined": [null, "ลูกค้าปฏิเสธเวลาที่ร้านเสนอ"],
};
async function planFor(db, ctx, action, entityId, { includeTracking = true, detail } = {}) {
  const known = ["booking.created", "booking.series_reschedule_proposed", "job.assigned", "reschedule.applied", "job.cancel", "job.travel", "job.checkin", "job.approve", ...Object.keys(REQUEST_EVENTS)];
  if (!known.includes(action)) return;
  const job = await loadJob(db, ctx.tenant_id, entityId);
  if (!job) return;
  if (action === "booking.series_reschedule_proposed") {
    await enqueue(db, ctx, { type: action, job, vars: variables(job), key: `${action}:${entityId}:${detail.series_proposal_id}` });
    return;
  }
  const retention = require("../retention");
  if (action === "booking.created" || ((action === "booking.request_accepted" || action === "booking.counter_accepted") && job.state !== "REQUESTED")) await retention.onBooked(db, ctx, job);
  else if (action === "job.cancel") await retention.onCancelled(db, ctx, job);
  const tracking = includeTracking ? await hooks.trackingUrl(db, ctx, job) : "";
  const base = (type, extra = {}) => enqueue(db, ctx, { type, job, vars: variables(job, { tracking_url: tracking, ...extra }), key: `${action}:${job.id}:${fingerprint(job)}:${job.state}:${type}` });
  if (REQUEST_EVENTS[action]) {
    const [customerEvent, staffText] = REQUEST_EVENTS[action];
    if (customerEvent) await base(customerEvent, action === "booking.request_declined" ? { status_text: job.request_note ? "เหตุผล: " + job.request_note : "" } : {});
    if (staffText) await base("booking.request_staff", { status_text: staffText });
    if (job.technician_id && ["booking.request_accepted", "booking.counter_accepted"].includes(action)) await base("job.assigned_technician");
    if (["booking.request_accepted", "booking.counter_accepted"].includes(action)) await planReminder(db, ctx, job, tracking);
    return;
  }
  if (action === "booking.created") {
    await base("booking.confirmation", { status_text: job.state === "CONFIRMED" ? "ยืนยันแล้ว" : "กำลังจัดหาช่าง" });
    if (job.technician_id) await base("job.assigned_technician");
  } else if (action === "job.assigned") {
    await base("job.assigned_customer");
    await base("job.assigned_technician");
  } else if (action === "reschedule.applied") await base("job.rescheduled");
  else if (action === "job.cancel") {
    await base("job.cancelled");
    if (job.technician_id) await base("job.cancelled_technician");
  } else if (action === "job.approve") {
    await base("job.completed");
    if (job.snapshot?.project) {
      // The calendar lock serializes acceptance. Only the final handover starts service clocks.
      const visits = (await db.query(`SELECT id,state FROM jobs WHERE tenant_id=$1 AND booking_series_id=(
        SELECT booking_series_id FROM jobs WHERE tenant_id=$1 AND id=$2) ORDER BY visit_number`, [ctx.tenant_id, job.id])).rows;
      if (visits.length !== job.snapshot.project.visits || !visits.every(v => v.state === "ACCEPTED")) return;
      for (const visit of visits) {
        const accepted = await loadJob(db, ctx.tenant_id, visit.id);
        await require("../warranty").issueForJob(db, ctx, accepted);
        await retention.onAccepted(db, ctx, accepted);
      }
    } else {
      await require("../warranty").issueForJob(db, ctx, job);
      await retention.onAccepted(db, ctx, job);
    }
  }
  else await base("job.status", { status_text: STATUS[action] });
  if (["booking.created", "job.assigned", "reschedule.applied", "job.cancel"].includes(action)) await planReminder(db, ctx, job, tracking);
}

async function settle(db, ctx, n, status, reason, extra = {}) {
  await db.query(
    "UPDATE notifications SET status=$3,status_reason=$4,attempts=attempts+1,provider=COALESCE($5,provider),provider_ref=COALESCE($6,provider_ref),sent_at=COALESCE($7,sent_at),delivered_at=COALESCE($8,delivered_at),next_attempt_at=COALESCE($9,next_attempt_at),updated_at=now() WHERE tenant_id=$1 AND id=$2",
    [ctx.tenant_id, n.id, status, reason, extra.provider || null, extra.providerRef || null, extra.sentAt || null, extra.deliveredAt || null, extra.next || null],
  );
  await db.query(
    "INSERT INTO notification_attempts(tenant_id,notification_id,attempt_no,outcome,provider,provider_ref,error_code) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [ctx.tenant_id, n.id, n.attempts + 1, ["queued"].includes(status) ? "failed" : status, extra.provider || null, extra.providerRef || null, reason],
  );
}
// Eligibility is verified at send time, not only at planning time: consent may have been withdrawn, the channel disabled or the job changed since.
// Campaign messages are re-checked at send time: campaign state, tenant kill switch, frequency cap and quiet hours (the recipient's consent and withdrawal follow below).
async function campaignBlock(db, ctx, n) {
  const c = (await db.query("SELECT status FROM campaigns WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, n.entity_id])).rows[0];
  if (!c || c.status !== "SCHEDULED") return ["cancelled", `CAMPAIGN_${c ? c.status : "MISSING"}`];
  const g = (await db.query("SELECT kill_switch,quiet_start_min,quiet_end_min,frequency_cap_days FROM growth_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
  if (!g) return null;
  if (g.kill_switch) return ["cancelled", "KILL_SWITCH"];
  if (g.frequency_cap_days && n.customer_id && (await db.query("SELECT 1 FROM notifications x WHERE x.tenant_id=$1 AND x.customer_id=$2 AND x.event_type='campaign.message' AND x.id<>$3 AND x.status IN ('sent','delivered') AND x.sent_at>now()-$4::int*interval '1 day'", [ctx.tenant_id, n.customer_id, n.id, g.frequency_cap_days])).rowCount) return ["suppressed", "FREQUENCY_LIMIT"];
  if (g.quiet_start_min !== null && g.quiet_end_min !== null) {
    const cur = (await db.query("SELECT (extract(hour FROM now() AT TIME ZONE t.timezone)*60+extract(minute FROM now() AT TIME ZONE t.timezone))::int AS m FROM tenants t WHERE t.id=$1", [ctx.tenant_id])).rows[0].m;
    const s = g.quiet_start_min, e = g.quiet_end_min, inside = s <= e ? cur >= s && cur < e : cur >= s || cur < e;
    if (inside) return ["defer", new Date(Date.now() + (((e - cur + 1440) % 1440) || 1) * 60000)];
  }
  return null;
}
async function ineligible(db, ctx, n, setting) {
  if (["service.reminder", "quote.follow_up"].includes(n.event_type) &&
      !(await require("../subscription").retentionEnabled(db, ctx))) return ["suppressed", "RETENTION_INACTIVE"];
  if (n.event_type === "campaign.message") {
    const blocked = await campaignBlock(db, ctx, n);
    if (blocked) return blocked;
  }
  if (n.classification === "promotional") return ["suppressed", "PROMOTIONAL_INACTIVE"];
  if (n.requires_current) {
    if (n.event_type === "service.reminder") {
      const s = (await db.query("SELECT id,next_due_on::text AS due,status FROM service_schedules WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, n.entity_id])).rows[0];
      if (!s || s.status !== "ACTIVE" || n.entity_fingerprint !== `${s.id}|${s.due}`) return ["cancelled", "SCHEDULE_CHANGED"];
    } else if (n.event_type === "quote.follow_up") {
      // The worker has no read access to financial documents: decisions, revisions and voids cancel queued follow-ups when they happen (finance.js).
    } else {
      const job = (await db.query("SELECT state,start_at,technician_id FROM jobs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, n.entity_id])).rows[0];
      if (!job || job.state !== "CONFIRMED" || (n.entity_fingerprint && n.entity_fingerprint !== fingerprint(job))) return ["cancelled", "JOB_CHANGED"];
    }
  }
  if (n.channel !== "IN_APP") {
    if (!sendable(channelState(n.channel, setting))) return ["inactive", `CHANNEL_${channelState(n.channel, setting).toUpperCase()}`];
    const pref = n.customer_id && (await db.query("SELECT * FROM contact_preferences WHERE tenant_id=$1 AND customer_id=$2 AND channel=$3", [ctx.tenant_id, n.customer_id, n.channel])).rows[0];
    if (pref?.withdrawn_at || pref?.suppressed_reason) return ["suppressed", "RECIPIENT_WITHDRAWN"];
    if (pref && !pref.transactional_allowed) return ["suppressed", "CHANNEL_OPT_OUT"];
    // Reminders are not transactional: without an explicit, recorded opt-in they stay inactive on every external channel.
    if (n.classification === "service_reminder" && !pref?.reminders_allowed) return ["suppressed", "REMINDER_CONSENT_REQUIRED"];
    if (!n.address) return ["suppressed", "NO_ADDRESS"];
  } else if (setting && setting.enabled === false) return ["inactive", "CHANNEL_DISABLED"];
  return null;
}
async function deliverTenant(db, tenantId, limit) {
  return db.tx(null, async (client) => {
    await signedContext(client, { tenant_id: tenantId }, { kind: "system", scope: "notify" });
    const ctx = { tenant_id: tenantId };
    const due = (
      await client.query("SELECT * FROM notifications WHERE tenant_id=$1 AND status='queued' AND next_attempt_at<=now() ORDER BY next_attempt_at,id LIMIT $2 FOR UPDATE SKIP LOCKED", [tenantId, limit])
    ).rows;
    const settings = await settingsMap(client, tenantId);
    const counts = {};
    for (const n of due) {
      const setting = settings[n.channel];
      const blocked = await ineligible(client, ctx, n, setting);
      let outcome;
      if (blocked && blocked[0] === "defer") {
        // Quiet hours: not a failure and not an attempt; the message waits.
        await client.query("UPDATE notifications SET next_attempt_at=$3,status_reason='QUIET_HOURS',updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, n.id, blocked[1]]);
        outcome = "deferred";
      } else if (blocked) {
        await settle(client, ctx, n, blocked[0], blocked[1]);
        outcome = blocked[0];
      } else {
        await client.query("SAVEPOINT delivery");
        try {
          let message = n;
          if (n.channel !== "IN_APP" && setting?.mode !== "sandbox" && n.recipient_kind === "customer") {
            const [rendered] = await hooks.renderInbox(client, ctx, [n]);
            message = { ...n, subject: rendered.subject, body: rendered.body };
          }
          const r = await deliver(client, ctx, n.channel, setting, message);
          await client.query("RELEASE SAVEPOINT delivery");
          const now = new Date();
          await settle(client, ctx, n, r.delivered ? "delivered" : "sent", r.reason || null, { provider: r.provider, providerRef: r.providerRef, sentAt: now, deliveredAt: r.delivered ? now : null });
          outcome = r.delivered ? "delivered" : "sent";
        } catch (e) {
          await client.query("ROLLBACK TO SAVEPOINT delivery");
          const code = String(e.code || "DELIVERY_ERROR").slice(0, 60);
          if (e.permanent) await settle(client, ctx, n, e.code === "CHANNEL_NOT_ACTIVE" ? "inactive" : "failed", code);
          else if (n.attempts + 1 >= MAX_ATTEMPTS) await settle(client, ctx, n, "failed", code);
          else await settle(client, ctx, n, "queued", code, { next: new Date(Date.now() + Math.min(2 ** (n.attempts + 1), 60) * 60e3) });
          outcome = e.permanent ? "inactive" : n.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "retry";
        }
      }
      counts[outcome] = (counts[outcome] || 0) + 1;
    }
    return counts;
  });
}
async function deliverDue(db, { limit = 50 } = {}) {
  const tenants = await db.tx(null, async (client) => {
    await signedContext(client, {}, { kind: "system", scope: "offer-expiry" });
    return client.query("SELECT id FROM tenants WHERE status IN ('trial','active')");
  });
  const total = {};
  for (const t of tenants.rows)
    for (const [k, v] of Object.entries(await deliverTenant(db, t.id, limit))) total[k] = (total[k] || 0) + v;
  return total;
}

function installNotifications(route) {
  const admins = ["owner", "admin"];
  route("get", "/api/notification-channels", staff, async (db, req, ctx) => {
    const settings = await settingsMap(db, ctx.tenant_id);
    return CHANNELS.map((channel) => {
      const s = settings[channel] || null, state = channelState(channel, s);
      return { channel, enabled: channel === "IN_APP" ? s?.enabled !== false : !!s?.enabled, mode: s?.mode || "provider", version: s?.version || 0, state, can_send: sendable(state), sandbox_available: channel !== "IN_APP" && sandboxAllowed(), secret_ref: s?.secret_ref || BOUNDARIES[channel]?.defaultSecret || null };
    });
  });
  route("patch", "/api/notification-channels/:channel", admins, async (db, req, ctx) => {
    const channel = String(req.params.channel).toUpperCase();
    if (!CHANNELS.includes(channel)) fail(404, "NOT_FOUND");
    const b = req.body;
    if (typeof b.enabled !== "boolean") fail(400, "INVALID_CHANNEL_SETTINGS");
    const mode = b.mode ?? "provider";
    if (!["provider", "sandbox"].includes(mode) || (mode === "sandbox" && (channel === "IN_APP" || !sandboxAllowed()))) fail(400, "INVALID_CHANNEL_MODE");
    const ref = b.secret_ref == null || b.secret_ref === "" ? null : String(b.secret_ref);
    if (ref && !/^[A-Z][A-Z0-9_]{2,63}$/.test(ref)) fail(400, "INVALID_SECRET_REF");
    const r = await db.query(
      `INSERT INTO notification_channel_settings(tenant_id,channel,enabled,mode,secret_ref,updated_by) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(tenant_id,channel) DO UPDATE SET enabled=EXCLUDED.enabled,mode=EXCLUDED.mode,secret_ref=EXCLUDED.secret_ref,updated_by=EXCLUDED.updated_by,version=notification_channel_settings.version+1,updated_at=now() RETURNING tenant_id,channel,enabled,mode,version,secret_ref`,
      [ctx.tenant_id, channel, b.enabled, mode, ref, ctx.user_id],
    );
    await audit(db, ctx, "notification.channel_saved", ctx.tenant_id, { channel, enabled: b.enabled, mode });
    const { tenant_id, secret_ref, ...result } = r.rows[0];
    return { ...result, state: channelState(channel, r.rows[0]) };
  });
  route("get", "/api/notification-templates", admins, async (db, req, ctx) => {
    const rows = (await db.query("SELECT event_type,channel,subject,body,version,active FROM notification_templates WHERE tenant_id=$1 AND locale='th'", [ctx.tenant_id])).rows;
    const custom = new Map(rows.map((r) => [`${r.event_type}:${r.channel}`, r]));
    return Object.entries(EVENTS).flatMap(([event_type, def]) =>
      CHANNELS.map((channel) => ({ event_type, channel, classification: def.classification, purpose: def.purpose, legal_basis: def.legal_basis, customized: custom.has(`${event_type}:${channel}`), ...(custom.get(`${event_type}:${channel}`) || defaultTemplate(event_type, channel)) })),
    );
  });
  route("put", "/api/notification-templates", admins, async (db, req, ctx) => {
    const eventType = text(req.body.event_type, 64), channel = text(req.body.channel, 10).toUpperCase();
    const subject = typeof req.body.subject === "string" ? req.body.subject : "", body = text(req.body.body, 2000);
    const error = validateTemplate(eventType, channel, subject, body);
    if (error) fail(400, error);
    const r = await db.query(
      `INSERT INTO notification_templates(tenant_id,event_type,channel,subject,body,updated_by) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(tenant_id,event_type,channel,locale) DO UPDATE SET subject=EXCLUDED.subject,body=EXCLUDED.body,updated_by=EXCLUDED.updated_by,version=notification_templates.version+1,updated_at=now(),active=true RETURNING event_type,channel,version`,
      [ctx.tenant_id, eventType, channel, subject.slice(0, 200), body, ctx.user_id],
    );
    await audit(db, ctx, "notification.template_saved", ctx.tenant_id, { event_type: eventType, channel });
    return r.rows[0];
  });
  route("delete", "/api/notification-templates", admins, async (db, req, ctx) => {
    const eventType = text(req.body.event_type, 64), channel = text(req.body.channel, 10).toUpperCase();
    await db.query("DELETE FROM notification_templates WHERE tenant_id=$1 AND event_type=$2 AND channel=$3", [ctx.tenant_id, eventType, channel]);
    await audit(db, ctx, "notification.template_reset", ctx.tenant_id, { event_type: eventType, channel });
    return { reset: true };
  });
  // Inbox for the signed-in user; staff may also read the tenant queue with delivery evidence.
  route("get", "/api/notifications", [...staff, "technician", "customer", "accountant"], async (db, req, ctx) => {
    const all = req.query.scope === "tenant";
    if (all && !staff.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
    const rows = (
      await db.query(
        `SELECT id,entity_id,recipient_kind,event_type,channel,classification,purpose,subject,body,status,status_reason,attempts,provider,sent_at,delivered_at,read_at,created_at,next_attempt_at FROM notifications
          WHERE tenant_id=$1 ${all ? "" : "AND user_id=$2 AND channel='IN_APP'"} ORDER BY created_at DESC LIMIT 100`,
        all ? [ctx.tenant_id] : [ctx.tenant_id, ctx.user_id],
      )
    ).rows;
    return hooks.renderInbox(db, ctx, rows);
  });
  route("post", "/api/notifications/:id/read", [...staff, "technician", "customer", "accountant"], async (db, req, ctx) => {
    const r = await db.query("UPDATE notifications SET read_at=COALESCE(read_at,now()),updated_at=now() WHERE tenant_id=$1 AND id=$2 AND user_id=$3 RETURNING id,read_at", [ctx.tenant_id, uuid(req.params.id), ctx.user_id]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    return r.rows[0];
  });
  route("get", "/api/notifications/:id/attempts", staff, async (db, req, ctx) =>
    (await db.query("SELECT attempt_no,at,outcome,provider,provider_ref,error_code FROM notification_attempts WHERE tenant_id=$1 AND notification_id=$2 ORDER BY attempt_no", [ctx.tenant_id, uuid(req.params.id)])).rows,
  );
  // Contact preferences: staff on behalf of a customer (recorded with its source), or the customer for their own profile.
  const prefs = async (db, ctx, customerId) =>
    (await db.query("SELECT channel,transactional_allowed,promotional_allowed,reminders_allowed,withdrawn_at,suppressed_reason,source,updated_at FROM contact_preferences WHERE tenant_id=$1 AND customer_id=$2 ORDER BY channel", [ctx.tenant_id, customerId])).rows;
  const ownCustomerId = async (db, ctx) => {
    const r = await db.query("SELECT id FROM customers WHERE tenant_id=$1 AND user_id=$2", [ctx.tenant_id, ctx.user_id]);
    if (!r.rowCount) fail(409, "CUSTOMER_PROFILE_REQUIRED");
    return r.rows[0].id;
  };
  const savePref = async (db, ctx, customerId, b, source) => {
    const channel = text(b.channel, 10).toUpperCase();
    if (!CHANNELS.includes(channel) || channel === "IN_APP") fail(400, "INVALID_CHANNEL");
    for (const k of ["transactional_allowed", "promotional_allowed", "withdrawn", "reminders_allowed"]) if (k in b && typeof b[k] !== "boolean") fail(400, "INVALID_PREFERENCE");
    const r = await db.query(
      `INSERT INTO contact_preferences(tenant_id,customer_id,channel,transactional_allowed,promotional_allowed,withdrawn_at,source,reminders_allowed,reminders_source,reminders_at) VALUES($1,$2,$3,COALESCE($4,true),COALESCE($5,false),CASE WHEN $6 THEN now() END,$7,COALESCE($8,false),CASE WHEN $8 IS NOT NULL THEN $7 END,CASE WHEN $8 IS NOT NULL THEN now() END)
       ON CONFLICT(tenant_id,customer_id,channel) DO UPDATE SET transactional_allowed=COALESCE($4,contact_preferences.transactional_allowed),promotional_allowed=COALESCE($5,contact_preferences.promotional_allowed),
         withdrawn_at=CASE WHEN $6 IS TRUE THEN COALESCE(contact_preferences.withdrawn_at,now()) WHEN $6 IS FALSE THEN NULL ELSE contact_preferences.withdrawn_at END,source=$7,reminders_allowed=COALESCE($8,contact_preferences.reminders_allowed),reminders_source=CASE WHEN $8 IS NOT NULL THEN $7 ELSE contact_preferences.reminders_source END,reminders_at=CASE WHEN $8 IS NOT NULL THEN now() ELSE contact_preferences.reminders_at END,updated_at=now() RETURNING channel,transactional_allowed,promotional_allowed,withdrawn_at,reminders_allowed`,
      [ctx.tenant_id, customerId, channel, b.transactional_allowed ?? null, b.promotional_allowed ?? null, b.withdrawn ?? null, source, b.reminders_allowed ?? null],
    );
    await audit(db, ctx, "contact_preference.saved", customerId, { channel, source });
    return r.rows[0];
  };
  route("get", "/api/contact-preferences", ["customer"], async (db, req, ctx) => prefs(db, ctx, await ownCustomerId(db, ctx)));
  route("put", "/api/contact-preferences", ["customer"], async (db, req, ctx) => savePref(db, ctx, await ownCustomerId(db, ctx), req.body, "customer_self"));
  route("get", "/api/customers/:id/contact-preferences", staff, async (db, req, ctx) => prefs(db, ctx, uuid(req.params.id)));
  route("put", "/api/customers/:id/contact-preferences", staff, async (db, req, ctx) => savePref(db, ctx, uuid(req.params.id), req.body, `staff:${ctx.role}`));
}
module.exports = { planFor, enqueue, deliverDue, deliverTenant, installNotifications, hooks, fingerprint, variables, loadJob, settingsMap, MAX_ATTEMPTS };
