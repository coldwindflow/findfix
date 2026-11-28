"use strict";
// M05 Phases C and D: tenant customer growth on the existing notification pipeline, and attribution. Audiences are computed from this tenant's own records only;
// nothing reads the platform CDP. Consent, withdrawal, suppression, frequency, quiet hours and campaign state are re-checked at SEND time (server/notify/index.js).
// Promotional delivery stays inactive in the pipeline. No cap, window, reward amount or commission is invented: all are explicit tenant configuration.
const { fail, text, integer, uuid, audit } = require("./lib");
const { channelState, sendable } = require("./notify/providers");

const admins = ["owner", "admin"];
const viewers = ["owner", "admin", "dispatcher"];
const fin = ["owner", "admin", "accountant"];
const optInt = (v, lo, hi) => (v === null || v === undefined || v === "" ? null : integer(v, lo, hi));

// --- audiences ---
const AUDIENCES = {
  SERVICE_DUE: (p) => ({ sql: "SELECT DISTINCT c.id,c.name,c.email,c.phone FROM customers c JOIN service_schedules s ON s.tenant_id=c.tenant_id AND s.customer_id=c.id JOIN tenants t ON t.id=c.tenant_id WHERE c.tenant_id=$1 AND s.status='ACTIVE' AND s.next_due_on<=(now() AT TIME ZONE t.timezone)::date+$2::int", args: [integer(p.within_days, 0, 365)] }),
  INACTIVE: (p) => ({ sql: "SELECT c.id,c.name,c.email,c.phone FROM customers c WHERE c.tenant_id=$1 AND EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.state='ACCEPTED') AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.state<>'CANCELLED' AND j.start_at>=now()-$2::int*interval '1 day')", args: [integer(p.days, 1, 3650)] }),
  REPEAT: (p) => ({ sql: "SELECT c.id,c.name,c.email,c.phone FROM customers c WHERE c.tenant_id=$1 AND (SELECT count(*) FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.state='ACCEPTED' AND j.start_at>=now()-$3::int*interval '1 day')>=$2::int", args: [integer(p.min_jobs, 2, 100), integer(p.window_days, 1, 3650)] }),
  QUOTE_FOLLOW_UP: (p) => ({ sql: "SELECT DISTINCT c.id,c.name,c.email,c.phone FROM customers c JOIN documents d ON d.tenant_id=c.tenant_id AND d.customer_id=c.id WHERE c.tenant_id=$1 AND d.kind='QUOTATION' AND d.status='ISSUED' AND d.issued_at<now()-$2::int*interval '1 day'", args: [integer(p.days, 1, 365)] }),
};
const validParams = (kind, params) => { AUDIENCES[kind](params); return params; };
const audienceOf = async (db, tenantId, segment) => {
  const a = AUDIENCES[segment.kind](segment.params);
  return (await db.query(a.sql, [tenantId, ...a.args])).rows;
};
// Pre-send eligibility with the same rules the pipeline applies at send time (the pipeline remains the authority; this is the preview).
async function eligibility(db, tenantId, campaign, customers) {
  const setting = (await db.query("SELECT * FROM notification_channel_settings WHERE tenant_id=$1 AND channel=$2", [tenantId, campaign.channel])).rows[0];
  const state = channelState(campaign.channel, setting);
  const prefs = new Map((await db.query("SELECT * FROM contact_preferences WHERE tenant_id=$1 AND channel=$2", [tenantId, campaign.channel])).rows.map((p) => [p.customer_id, p]));
  const out = [];
  for (const c of customers) {
    const addr = campaign.channel === "EMAIL" ? c.email : c.phone, pref = prefs.get(c.id);
    let reason = null;
    if (campaign.classification === "promotional") reason = "PROMOTIONAL_INACTIVE";
    else if (!sendable(state)) reason = `CHANNEL_${state.toUpperCase()}`;
    else if (pref?.withdrawn_at || pref?.suppressed_reason) reason = "RECIPIENT_WITHDRAWN";
    else if (pref && !pref.transactional_allowed) reason = "CHANNEL_OPT_OUT";
    else if (!pref?.reminders_allowed) reason = "REMINDER_CONSENT_REQUIRED";
    else if (!addr) reason = "NO_ADDRESS";
    out.push({ ...c, address: addr || null, eligible: !reason, reason });
  }
  return { state, recipients: out };
}
const render = (s, c) => String(s).replaceAll("{{customer_name}}", c.name || "");

function installGrowth(route) {
  route("get", "/api/growth/settings", admins, async (db, req, ctx) => (await db.query("SELECT kill_switch,quiet_start_min,quiet_end_min,frequency_cap_days,attribution_window_days FROM growth_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0] || { kill_switch: false, quiet_start_min: null, quiet_end_min: null, frequency_cap_days: null, attribution_window_days: null });
  route("put", "/api/growth/settings", admins, async (db, req, ctx) => {
    const b = req.body;
    if (typeof b.kill_switch !== "boolean") fail(400, "INVALID_SETTINGS");
    const r = await db.query(
      `INSERT INTO growth_settings(tenant_id,kill_switch,quiet_start_min,quiet_end_min,frequency_cap_days,attribution_window_days,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT(tenant_id) DO UPDATE SET kill_switch=EXCLUDED.kill_switch,quiet_start_min=EXCLUDED.quiet_start_min,quiet_end_min=EXCLUDED.quiet_end_min,frequency_cap_days=EXCLUDED.frequency_cap_days,attribution_window_days=EXCLUDED.attribution_window_days,updated_by=EXCLUDED.updated_by,updated_at=now()
       RETURNING kill_switch,quiet_start_min,quiet_end_min,frequency_cap_days,attribution_window_days`,
      [ctx.tenant_id, b.kill_switch, optInt(b.quiet_start_min, 0, 1439), optInt(b.quiet_end_min, 0, 1439), optInt(b.frequency_cap_days, 1, 365), optInt(b.attribution_window_days, 1, 365), ctx.user_id]);
    await audit(db, ctx, "growth.settings_saved", ctx.tenant_id, r.rows[0]);
    return r.rows[0];
  });
  route("get", "/api/growth/segments", viewers, async (db, req, ctx) => (await db.query("SELECT id,name,kind,params,active FROM growth_segments WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/growth/segments", admins, async (db, req, ctx) => {
    if (!AUDIENCES[req.body.kind]) fail(400, "INVALID_SEGMENT_KIND");
    const params = validParams(req.body.kind, req.body.params || {});
    const r = await db.query("INSERT INTO growth_segments(tenant_id,name,kind,params,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,name,kind,params", [ctx.tenant_id, text(req.body.name, 120), req.body.kind, params, ctx.user_id]);
    await audit(db, ctx, "growth.segment_created", r.rows[0].id);
    return r.rows[0];
  });
  // Audience preview: counts and masked contact only; names are shown to staff of the same tenant, nothing crosses tenants.
  route("get", "/api/growth/segments/:id/preview", viewers, async (db, req, ctx) => {
    const seg = (await db.query("SELECT * FROM growth_segments WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!seg) fail(404, "NOT_FOUND");
    const rows = await audienceOf(db, ctx.tenant_id, seg);
    return { segment_id: seg.id, kind: seg.kind, size: rows.length, sample: rows.slice(0, 20).map((r) => ({ id: r.id, name: r.name })) };
  });
  // Lifecycle states from explicit thresholds supplied by the caller (no default policy).
  route("get", "/api/growth/lifecycle", viewers, async (db, req, ctx) => {
    const active = integer(Number(req.query.active_days), 1, 3650), lapsed = integer(Number(req.query.lapsed_days), 1, 3650);
    if (lapsed < active) fail(400, "INVALID_THRESHOLDS");
    const rows = (await db.query(`SELECT state,count(*)::int AS customers FROM (SELECT CASE WHEN a.n=0 THEN 'NEVER_SERVED' WHEN a.last>=now()-$2::int*interval '1 day' THEN CASE WHEN a.n>=2 THEN 'REPEAT_ACTIVE' ELSE 'ACTIVE' END WHEN a.last<now()-$3::int*interval '1 day' THEN 'LAPSED' ELSE 'COOLING' END AS state
      FROM customers c CROSS JOIN LATERAL (SELECT count(*) AS n,max(j.start_at) AS last FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.customer_id=c.id AND j.state='ACCEPTED') a WHERE c.tenant_id=$1) x GROUP BY state ORDER BY state`, [ctx.tenant_id, active, lapsed])).rows;
    return { definition: "NEVER_SERVED: no accepted job; ACTIVE/REPEAT_ACTIVE: last accepted job within active_days (repeat = two or more); COOLING: between the thresholds; LAPSED: older than lapsed_days.", active_days: active, lapsed_days: lapsed, states: rows };
  });

  // --- campaigns ---
  route("get", "/api/growth/campaigns", viewers, async (db, req, ctx) => (await db.query("SELECT id,name,segment_id,channel,classification,status,scheduled_at,created_at FROM campaigns WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100", [ctx.tenant_id])).rows);
  route("post", "/api/growth/campaigns", admins, async (db, req, ctx) => {
    const b = req.body;
    if (!["EMAIL", "SMS"].includes(b.channel) || !["service_reminder", "promotional"].includes(b.classification)) fail(400, "INVALID_CAMPAIGN");
    if (!(await db.query("SELECT 1 FROM growth_segments WHERE tenant_id=$1 AND id=$2 AND active", [ctx.tenant_id, uuid(b.segment_id)])).rowCount) fail(404, "NOT_FOUND");
    const r = await db.query("INSERT INTO campaigns(tenant_id,name,segment_id,channel,classification,purpose,subject,body,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,status,classification", [ctx.tenant_id, text(b.name, 120), b.segment_id, b.channel, b.classification, text(b.purpose, 60), String(b.subject || "").slice(0, 200), text(b.body, 1000), ctx.user_id]);
    await audit(db, ctx, "campaign.created", r.rows[0].id);
    return { ...r.rows[0], delivery_note: b.classification === "promotional" ? "Promotional delivery is inactive pending approval: this campaign can be drafted and previewed but nothing will be sent." : undefined };
  });
  const load = async (db, ctx, id) => {
    const c = (await db.query("SELECT * FROM campaigns WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(id)])).rows[0];
    if (!c) fail(404, "NOT_FOUND");
    return c;
  };
  route("get", "/api/growth/campaigns/:id/preview", viewers, async (db, req, ctx) => {
    const c = await load(db, ctx, req.params.id);
    const seg = (await db.query("SELECT * FROM growth_segments WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, c.segment_id])).rows[0];
    const e = await eligibility(db, ctx.tenant_id, c, await audienceOf(db, ctx.tenant_id, seg));
    const reasons = {};
    for (const r of e.recipients.filter((x) => !x.eligible)) reasons[r.reason] = (reasons[r.reason] || 0) + 1;
    return { campaign_id: c.id, channel_state: e.state, audience: e.recipients.length, eligible: e.recipients.filter((r) => r.eligible).length, ineligible_by_reason: reasons, note: "Eligibility is checked again for every message at send time." };
  });
  // Scheduling plans one notification per eligible customer into the existing queue; ineligible customers are recorded with the reason and get nothing.
  route("post", "/api/growth/campaigns/:id/schedule", admins, async (db, req, ctx) => {
    const c = await load(db, ctx, req.params.id);
    if (c.status !== "DRAFT") fail(409, "CAMPAIGN_STATE_INVALID");
    const at = new Date(req.body.scheduled_at);
    if (Number.isNaN(+at) || at < new Date(Date.now() - 60000)) fail(400, "INVALID_SCHEDULE");
    const seg = (await db.query("SELECT * FROM growth_segments WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, c.segment_id])).rows[0];
    const e = await eligibility(db, ctx.tenant_id, c, await audienceOf(db, ctx.tenant_id, seg));
    if (c.classification !== "promotional" && !sendable(e.state)) fail(409, "CHANNEL_NOT_ACTIVE");
    let queued = 0;
    for (const r of e.recipients) {
      let notificationId = null;
      if (r.eligible) {
        const n = await db.query(
          `INSERT INTO notifications(tenant_id,event_type,entity_id,requires_current,recipient_kind,customer_id,address,channel,classification,purpose,legal_basis,subject,body,status,idempotency_key,next_attempt_at)
           VALUES($1,'campaign.message',$2,false,'customer',$3,$4,$5,$6,$7,$8,$9,$10,'queued',$11,$12) RETURNING id`,
          [ctx.tenant_id, c.id, r.id, r.address, c.channel, c.classification, c.purpose, c.classification === "promotional" ? "consent" : "consent", render(c.subject, r), render(c.body, r), `campaign:${c.id}:${r.id}`, at]);
        notificationId = n.rows[0].id;
        queued++;
      }
      await db.query("INSERT INTO campaign_recipients(tenant_id,campaign_id,customer_id,notification_id,skipped_reason) VALUES($1,$2,$3,$4,$5)", [ctx.tenant_id, c.id, r.id, notificationId, r.eligible ? null : r.reason]);
    }
    await db.query("UPDATE campaigns SET status='SCHEDULED',scheduled_at=$3,launched_by=$4,launched_at=now(),version=version+1 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, c.id, at, ctx.user_id]);
    await audit(db, ctx, "campaign.scheduled", c.id, { queued, audience: e.recipients.length });
    return { id: c.id, status: "SCHEDULED", audience: e.recipients.length, queued, skipped: e.recipients.length - queued };
  });
  const stop = (status, from) => route("post", `/api/growth/campaigns/:id/${status === "KILLED" ? "kill" : "cancel"}`, admins, async (db, req, ctx) => {
    const c = await load(db, ctx, req.params.id);
    if (!from.includes(c.status)) fail(409, "CAMPAIGN_STATE_INVALID");
    await db.query("UPDATE campaigns SET status=$3,ended_reason=$4,version=version+1 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, c.id, status, text(req.body.reason, 300)]);
    const n = await db.query("UPDATE notifications SET status='cancelled',status_reason=$3,updated_at=now() WHERE tenant_id=$1 AND event_type='campaign.message' AND entity_id=$2 AND status='queued' RETURNING id", [ctx.tenant_id, c.id, status === "KILLED" ? "KILL_SWITCH" : "CAMPAIGN_CANCELLED"]);
    await audit(db, ctx, "campaign." + status.toLowerCase(), c.id, { cancelled_messages: n.rowCount });
    return { id: c.id, status, cancelled_messages: n.rowCount };
  });
  stop("CANCELLED", ["DRAFT", "SCHEDULED"]);
  stop("KILLED", ["SCHEDULED"]);
  // Delivery and failure analytics come from the notification records themselves (no separate counters).
  route("get", "/api/growth/campaigns/:id/analytics", viewers, async (db, req, ctx) => {
    const c = await load(db, ctx, req.params.id);
    const by = (await db.query("SELECT COALESCE(n.status,'NOT_PLANNED') AS status,COALESCE(n.status_reason,r.skipped_reason,'') AS reason,count(*)::int AS n FROM campaign_recipients r LEFT JOIN notifications n ON n.tenant_id=r.tenant_id AND n.id=r.notification_id WHERE r.tenant_id=$1 AND r.campaign_id=$2 GROUP BY 1,2 ORDER BY 1,2", [ctx.tenant_id, c.id])).rows;
    let status = c.status;
    if (status === "SCHEDULED" && !by.some((x) => x.status === "queued") && by.length) {
      status = "COMPLETED"; // nothing is left to send; the stored state is closed by an owner/admin view
      if (admins.includes(ctx.role)) await db.query("UPDATE campaigns SET status='COMPLETED',version=version+1 WHERE tenant_id=$1 AND id=$2 AND status='SCHEDULED'", [ctx.tenant_id, c.id]);
    }
    const total = by.reduce((a, b) => a + b.n, 0), sum = (...s) => by.filter((x) => s.includes(x.status)).reduce((a, b) => a + b.n, 0);
    return { campaign_id: c.id, status, audience: total, queued: sum("queued"), sent: sum("sent"), delivered: sum("delivered"), failed: sum("failed"), suppressed: sum("suppressed"), cancelled: sum("cancelled"), inactive: sum("inactive"), not_planned: sum("NOT_PLANNED"), breakdown: by,
      definitions: { sent: "accepted by the provider or captured by the local sandbox", delivered: "a provider receipt says so (none is implemented)", suppressed: "blocked by withdrawal, consent, frequency or inactive promotional delivery" } };
  });

  // --- attribution (customer acquisition source; never the job source) ---
  route("get", "/api/growth/partners", fin, async (db, req, ctx) => (await db.query("SELECT id,name,kind,active FROM partners WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows);
  route("post", "/api/growth/partners", admins, async (db, req, ctx) => {
    if (!["REFERRAL_PARTNER", "CHANNEL_PARTNER", "OTHER"].includes(req.body.kind)) fail(400, "INVALID_KIND");
    return (await db.query("INSERT INTO partners(tenant_id,name,kind) VALUES($1,$2,$3) RETURNING id,name,kind", [ctx.tenant_id, text(req.body.name, 120), req.body.kind])).rows[0];
  });
  route("get", "/api/growth/referral-codes", [...fin, "dispatcher"], async (db, req, ctx) => (await db.query("SELECT id,code,referrer_customer_id,partner_id,active FROM referral_codes WHERE tenant_id=$1 ORDER BY created_at DESC", [ctx.tenant_id])).rows);
  route("post", "/api/growth/referral-codes", admins, async (db, req, ctx) => {
    const b = req.body;
    const r = await db.query("INSERT INTO referral_codes(tenant_id,code,referrer_customer_id,partner_id) VALUES($1,$2,$3,$4) RETURNING id,code", [ctx.tenant_id, text(b.code, 40), b.referrer_customer_id ? uuid(b.referrer_customer_id) : null, b.partner_id ? uuid(b.partner_id) : null]);
    await audit(db, ctx, "referral_code.created", r.rows[0].id);
    return r.rows[0];
  });
  route("get", "/api/growth/attributions/:customerId", [...fin, "dispatcher"], async (db, req, ctx) => ({
    current: (await db.query("SELECT source_kind,campaign_id,referral_code_id,partner_id,recorded_at,version,last_reason FROM acquisition_attributions WHERE tenant_id=$1 AND customer_id=$2", [ctx.tenant_id, uuid(req.params.customerId)])).rows[0] || null,
    history: (await db.query("SELECT at,action,previous,current,reason FROM acquisition_attribution_events WHERE tenant_id=$1 AND customer_id=$2 ORDER BY seq", [ctx.tenant_id, req.params.customerId])).rows,
  }));
  // First record is allowed for staff; changing an existing attribution needs a reason (history is kept) and owner/admin.
  route("put", "/api/growth/attributions/:customerId", viewers, async (db, req, ctx) => {
    const b = req.body, cust = uuid(req.params.customerId);
    if (!["DIRECT", "STOREFRONT", "CAMPAIGN", "REFERRAL", "PARTNER", "OTHER"].includes(b.source_kind)) fail(400, "INVALID_SOURCE");
    let ref = b.referral_code_id ? uuid(b.referral_code_id) : null;
    if (b.source_kind === "REFERRAL" && b.referral_code) ref = (await db.query("SELECT id FROM referral_codes WHERE tenant_id=$1 AND code=$2 AND active", [ctx.tenant_id, text(b.referral_code, 40)])).rows[0]?.id ?? fail(404, "REFERRAL_CODE_NOT_FOUND");
    if (b.source_kind === "REFERRAL" && ref) {
      const rc = (await db.query("SELECT referrer_customer_id FROM referral_codes WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, ref])).rows[0];
      if (rc?.referrer_customer_id === cust) fail(409, "SELF_REFERRAL");
    }
    const cur = (await db.query("SELECT version FROM acquisition_attributions WHERE tenant_id=$1 AND customer_id=$2 FOR UPDATE", [ctx.tenant_id, cust])).rows[0];
    if (cur) {
      if (!admins.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
      if (!b.reason) fail(400, "REASON_REQUIRED");
    }
    const vals = [ctx.tenant_id, cust, b.source_kind, b.campaign_id ? uuid(b.campaign_id) : null, ref, b.partner_id ? uuid(b.partner_id) : null, b.evidence || {}, text(b.reason || "first record", 300), ctx.user_id];
    const r = cur
      ? await db.query("UPDATE acquisition_attributions SET source_kind=$3,campaign_id=$4,referral_code_id=$5,partner_id=$6,evidence=$7,last_reason=$8,recorded_by=$9,version=version+1 WHERE tenant_id=$1 AND customer_id=$2 RETURNING version", vals)
      : await db.query("INSERT INTO acquisition_attributions(tenant_id,customer_id,source_kind,campaign_id,referral_code_id,partner_id,evidence,last_reason,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING version", vals);
    await audit(db, ctx, cur ? "attribution.corrected" : "attribution.recorded", cust, { source_kind: b.source_kind });
    return { customer_id: cust, version: r.rows[0].version };
  });
  // Conversions: one job converts once. Campaign touch = the customer received a message of the campaign (sent/delivered) and booked within the configured window; the most recent touch wins.
  route("post", "/api/growth/conversions/refresh", admins, async (db, req, ctx) => {
    const win = (await db.query("SELECT attribution_window_days FROM growth_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0]?.attribution_window_days;
    if (!win) fail(409, "ATTRIBUTION_WINDOW_NOT_CONFIGURED");
    const ins = async (sql, args = []) => (await db.query(sql, [ctx.tenant_id, ...args])).rowCount;
    const campaign = await ins(`INSERT INTO conversions(tenant_id,job_id,customer_id,kind,campaign_id,rule)
      SELECT DISTINCT ON (j.id) j.tenant_id,j.id,j.customer_id,'CAMPAIGN',n.entity_id,'last campaign message sent within '||$2::int||' days before the booking' FROM jobs j JOIN notifications n ON n.tenant_id=j.tenant_id AND n.customer_id=j.customer_id AND n.event_type='campaign.message' AND n.status IN ('sent','delivered')
      WHERE j.tenant_id=$1 AND j.state<>'CANCELLED' AND j.rebook_of IS NULL AND n.sent_at<=j.created_at AND j.created_at<=n.sent_at+$2::int*interval '1 day' ORDER BY j.id,n.sent_at DESC ON CONFLICT DO NOTHING`, [win]);
    const referral = await ins(`INSERT INTO conversions(tenant_id,job_id,customer_id,kind,referral_code_id,partner_id,rule)
      SELECT DISTINCT ON (a.customer_id) j.tenant_id,j.id,j.customer_id,CASE WHEN a.partner_id IS NOT NULL THEN 'PARTNER' ELSE 'REFERRAL' END,a.referral_code_id,a.partner_id,'first non-cancelled job of the attributed customer' FROM acquisition_attributions a JOIN jobs j ON j.tenant_id=a.tenant_id AND j.customer_id=a.customer_id AND j.state<>'CANCELLED'
      WHERE a.tenant_id=$1 AND a.source_kind IN ('REFERRAL','PARTNER') ORDER BY a.customer_id,j.created_at ON CONFLICT DO NOTHING`);
    const repeat = await ins(`INSERT INTO conversions(tenant_id,job_id,customer_id,kind,rule) SELECT e.tenant_id,e.job_id,j.customer_id,'ORIGINAL_BUSINESS_REPEAT','repeat booking with the original business (OWN, commission exempt)' FROM attribution_events e JOIN jobs j ON j.tenant_id=e.tenant_id AND j.id=e.job_id WHERE e.tenant_id=$1 AND e.kind='REPEAT_BOOKING' ON CONFLICT DO NOTHING`);
    await audit(db, ctx, "conversions.refreshed", ctx.tenant_id, { campaign, referral, repeat });
    return { window_days: win, added: { campaign, referral_or_partner: referral, original_business_repeat: repeat } };
  });
  route("get", "/api/growth/conversions", fin, async (db, req, ctx) => ({
    summary: (await db.query("SELECT kind,count(*)::int AS conversions FROM conversions WHERE tenant_id=$1 GROUP BY kind ORDER BY kind", [ctx.tenant_id])).rows,
    by_campaign: (await db.query("SELECT c.id,c.name,count(*)::int AS conversions FROM conversions v JOIN campaigns c ON c.tenant_id=v.tenant_id AND c.id=v.campaign_id WHERE v.tenant_id=$1 GROUP BY c.id,c.name ORDER BY c.name", [ctx.tenant_id])).rows,
    by_source: (await db.query("SELECT source_kind,count(*)::int AS customers FROM acquisition_attributions WHERE tenant_id=$1 GROUP BY source_kind ORDER BY source_kind", [ctx.tenant_id])).rows,
    note: "A conversion links a job to the touch that earned it. The job source (OWN, MARKETPLACE, ...) is never changed and OWN jobs carry no commission.",
  }));
  // --- reward boundaries: policies and eligibility records only; there is no payout, settlement or wallet ---
  route("get", "/api/growth/reward-policies", fin, async (db, req, ctx) => (await db.query("SELECT id,name,trigger_kind,amount_satang,status,approved_at FROM reward_policies WHERE tenant_id=$1 ORDER BY created_at DESC", [ctx.tenant_id])).rows);
  route("post", "/api/growth/reward-policies", admins, async (db, req, ctx) => {
    if (!["REFERRAL", "PARTNER", "CAMPAIGN"].includes(req.body.trigger_kind)) fail(400, "INVALID_TRIGGER");
    const r = await db.query("INSERT INTO reward_policies(tenant_id,name,trigger_kind,amount_satang,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status", [ctx.tenant_id, text(req.body.name, 120), req.body.trigger_kind, optInt(req.body.amount_satang, 0, 2147483647), ctx.user_id]);
    return { ...r.rows[0], note: "A draft policy has no effect. Activation needs the owner's approval AND the platform's reward approval (not granted by default)." };
  });
  route("post", "/api/growth/reward-policies/:id/activate", ["owner"], async (db, req, ctx) => {
    const r = await db.query("UPDATE reward_policies SET status='ACTIVE',approved_by=$3,approved_at=now() WHERE tenant_id=$1 AND id=$2 AND status='DRAFT' RETURNING id", [ctx.tenant_id, uuid(req.params.id), ctx.user_id]);
    if (!r.rowCount) fail(409, "POLICY_STATE_INVALID");
    await audit(db, ctx, "reward_policy.activated", r.rows[0].id);
    return { id: r.rows[0].id, status: "ACTIVE" };
  });
  route("post", "/api/growth/rewards/evaluate", admins, async (db, req, ctx) => {
    const r = await db.query(`INSERT INTO reward_eligibility(tenant_id,policy_id,conversion_id,customer_id,kind,amount_satang)
      SELECT v.tenant_id,p.id,v.id,v.customer_id,'ELIGIBLE',p.amount_satang FROM conversions v JOIN reward_policies p ON p.tenant_id=v.tenant_id AND p.status='ACTIVE' AND p.amount_satang IS NOT NULL
       AND p.trigger_kind=CASE v.kind WHEN 'REFERRAL' THEN 'REFERRAL' WHEN 'PARTNER' THEN 'PARTNER' WHEN 'CAMPAIGN' THEN 'CAMPAIGN' END
      WHERE v.tenant_id=$1 ON CONFLICT DO NOTHING RETURNING id`, [ctx.tenant_id]);
    await audit(db, ctx, "rewards.evaluated", ctx.tenant_id, { eligible: r.rowCount });
    return { eligible_recorded: r.rowCount, payout: "inactive: eligibility is a record only" };
  });
  route("get", "/api/growth/rewards", fin, async (db, req, ctx) => (await db.query("SELECT e.id,e.kind,e.amount_satang,e.reason,e.recorded_at,e.reverses_id,p.name AS policy FROM reward_eligibility e JOIN reward_policies p ON p.tenant_id=e.tenant_id AND p.id=e.policy_id WHERE e.tenant_id=$1 ORDER BY e.recorded_at DESC LIMIT 200", [ctx.tenant_id])).rows);
  route("post", "/api/growth/rewards/:id/reverse", admins, async (db, req, ctx) => {
    const e = (await db.query("SELECT * FROM reward_eligibility WHERE tenant_id=$1 AND id=$2 AND kind='ELIGIBLE'", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!e) fail(404, "NOT_FOUND");
    const r = await db.query("INSERT INTO reward_eligibility(tenant_id,policy_id,conversion_id,customer_id,kind,amount_satang,reverses_id,reason) VALUES($1,$2,$3,$4,'REVERSAL',$5,$6,$7) RETURNING id", [ctx.tenant_id, e.policy_id, e.conversion_id, e.customer_id, e.amount_satang, e.id, text(req.body.reason, 300)]);
    await audit(db, ctx, "reward.reversed", e.id);
    return { id: r.rows[0].id, reverses: e.id };
  });
}
module.exports = { installGrowth };
