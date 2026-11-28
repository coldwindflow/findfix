"use strict";
// M05 Phase F: service-level, growth, provider and platform analytics. Every figure is computed from persisted records; there are no estimates and no composite "scores".
// Each section states its own definition (`basis`). Where a measurement is not recorded (for example, dispatch offers carry no response timestamp) the report says so instead of inventing one.
// Scope: tenant sections are tenant- and branch-scoped by the same rules as /api/analytics; a provider sees only its own awards; the platform sees aggregates only (no customer, consumer or per-person data).
const { fail } = require("./lib");
const { periodOf, branchFilter, rate } = require("./analytics");
const { asEvent } = require("./network");

const counts = (rows, key = "status") => Object.fromEntries(rows.map((r) => [r[key], r.n]));
const minutes = "EXTRACT(EPOCH FROM (a.responded_at-a.awarded_at))/60";
const round1 = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);

async function awardStats(db, where, args) {
  const r = (await db.query(
    `SELECT count(*)::int AS awarded,
            count(*) FILTER (WHERE a.status='ACCEPTED' OR (a.status IN ('REPLACED','RELEASED') AND a.responded_at IS NOT NULL))::int AS accepted_ever,
            count(*) FILTER (WHERE a.status='DECLINED')::int AS declined,count(*) FILTER (WHERE a.status='EXPIRED')::int AS expired,count(*) FILTER (WHERE a.status='REPLACED')::int AS replaced,
            count(*) FILTER (WHERE a.status='AWARDED')::int AS awaiting,count(*) FILTER (WHERE a.responded_at IS NOT NULL)::int AS responded,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY ${minutes}) FILTER (WHERE a.responded_at IS NOT NULL) AS median_min,
            percentile_cont(0.9) WITHIN GROUP (ORDER BY ${minutes}) FILTER (WHERE a.responded_at IS NOT NULL) AS p90_min
       FROM engagement_awards a WHERE ${where}`, args,
  )).rows[0];
  const decided = r.accepted_ever + r.declined + r.expired;
  return {
    awarded: r.awarded, awaiting_response: r.awaiting, accepted: r.accepted_ever, declined: r.declined, expired_without_response: r.expired, replaced_after_award: r.replaced,
    acceptance_rate_bp: rate(r.accepted_ever, decided), acceptance_basis: "accepted / (accepted + declined + expired); awards still awaiting a response are excluded",
    response_time_minutes: { responded: r.responded, median: round1(r.median_min), p90: round1(r.p90_min), basis: "award time to the provider's accept/decline, only for awards that were answered; expired awards have no response time" },
  };
}
async function claimStats(db, where, args) {
  const q = async (sql) => (await db.query(sql, args)).rows;
  const latest = (col) => `SELECT r.${col} AS status,count(*)::int n FROM claims c JOIN LATERAL (SELECT ${col} FROM claim_resolutions x WHERE x.claim_id=c.id ORDER BY version DESC LIMIT 1) r ON true WHERE ${where} GROUP BY 1`;
  return {
    filed: (await q(`SELECT count(*)::int AS n FROM claims c WHERE ${where}`))[0].n,
    by_type: counts(await q(`SELECT claim_type AS status,count(*)::int n FROM claims c WHERE ${where} GROUP BY 1`)),
    by_status: counts(await q(`SELECT status,count(*)::int n FROM claims c WHERE ${where} GROUP BY 1`)),
    by_severity: counts(await q(`SELECT severity AS status,count(*)::int n FROM claims c WHERE ${where} GROUP BY 1`)),
    latest_outcome: counts(await q(latest("outcome"))),
    latest_responsible_party: counts(await q(latest("responsible_party"))),
    basis: "claims filed in the period; outcome and responsible party are those of the latest resolution version; no settlement or payout exists",
  };
}

function installPartnerAnalytics(route) {
  const today = async (db, ctx) => (await db.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].d;

  // --- tenant: service level (dispatch, SLA, replacement, cancellation, claims, warranty) ---
  route("get", "/api/analytics/service-level", ["owner", "admin", "dispatcher"], async (db, req, ctx) => {
    const { from, to } = periodOf(req.query, await today(db, ctx));
    const branches = await branchFilter(db, ctx, req.query.branch_id);
    const base = [ctx.tenant_id, from, to, branches];
    const local = "(j.start_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3";
    const scope = "($4::uuid[] IS NULL OR j.branch_id=ANY($4))";
    const q = async (sql, args = base) => (await db.query(sql, args)).rows;
    const offers = counts(await q(`SELECT o.status,count(*)::int n FROM offers o JOIN jobs j ON j.tenant_id=o.tenant_id AND j.id=o.job_id JOIN tenants t ON t.id=j.tenant_id WHERE o.tenant_id=$1 AND ${local} AND ${scope} GROUP BY 1`));
    const offered = Object.values(offers).reduce((a, b) => a + b, 0);
    const jobsTotal = (await q(`SELECT count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND ${local} AND ${scope}`))[0].n;
    const cancelled = (await q(`SELECT count(*)::int n FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND ${local} AND ${scope} AND j.state='CANCELLED'`))[0].n;
    const sla = await q(`SELECT b.kind,b.status,count(*)::int n FROM sla_breaches b JOIN jobs j ON j.tenant_id=b.tenant_id AND j.id=b.job_id JOIN tenants t ON t.id=j.tenant_id WHERE b.tenant_id=$1 AND ${local} AND ${scope} GROUP BY 1,2`);
    const withSla = (await q(`SELECT count(*) FILTER (WHERE j.sla_response_due_at IS NOT NULL)::int AS response,count(*) FILTER (WHERE j.sla_completion_due_at IS NOT NULL)::int AS completion FROM jobs j JOIN tenants t ON t.id=j.tenant_id WHERE j.tenant_id=$1 AND ${local} AND ${scope} AND j.state<>'CANCELLED'`))[0];
    const breachOf = (kind) => sla.filter((r) => r.kind === kind).reduce((a, r) => a + r.n, 0);
    const transfers = await q(`SELECT tr.kind,tr.reason,tr.status,count(*)::int n FROM job_transfers tr JOIN jobs j ON j.tenant_id=tr.origin_tenant_id AND j.id=tr.origin_job_id JOIN tenants t ON t.id=j.tenant_id WHERE tr.origin_tenant_id=$1 AND ${local} AND ${scope} GROUP BY 1,2,3`);
    const claimWhere = `c.tenant_id=$1 AND (c.filed_at AT TIME ZONE (SELECT timezone FROM tenants WHERE id=$1))::date BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=c.tenant_id AND j.id=c.job_id AND j.branch_id=ANY($4)))`;
    const warrantyIssued = (await q(`SELECT count(*)::int n FROM warranties w JOIN tenants t ON t.id=w.tenant_id WHERE w.tenant_id=$1 AND (w.issued_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($4)))`))[0].n;
    const warrantyReq = await q(`SELECT r.status,count(*)::int n FROM warranty_requests r JOIN warranties w ON w.tenant_id=r.tenant_id AND w.id=r.warranty_id JOIN tenants t ON t.id=r.tenant_id WHERE r.tenant_id=$1 AND (r.requested_at AT TIME ZONE t.timezone)::date BETWEEN $2 AND $3 AND ($4::uuid[] IS NULL OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=w.tenant_id AND j.id=w.job_id AND j.branch_id=ANY($4))) GROUP BY 1`);
    const expiring = (await q(`SELECT count(*)::int n FROM warranties w JOIN tenants t ON t.id=w.tenant_id WHERE w.tenant_id=$1 AND w.status='ACTIVE' AND w.expires_on BETWEEN (now() AT TIME ZONE t.timezone)::date AND (now() AT TIME ZONE t.timezone)::date+30 AND $4::uuid[] IS NULL AND $2::text IS NOT NULL AND $3::text IS NOT NULL`))[0].n;
    const reviews = (await q(`SELECT count(*)::int n,round(avg(r.rating)::numeric,2)::text AS avg FROM reviews r WHERE r.tenant_id=$1 AND r.status='PUBLISHED' AND (r.created_at AT TIME ZONE (SELECT timezone FROM tenants WHERE id=$1))::date BETWEEN $2 AND $3 AND $4::uuid[] IS NULL`))[0];
    const answered = (offers.accepted || 0) + (offers.declined || 0) + (offers.expired || 0);
    return {
      from, to, branch_ids: branches,
      dispatch: { offers_by_status: offers, offers_total: offered, acceptance_rate_bp: rate(offers.accepted || 0, answered), acceptance_basis: "accepted / (accepted + declined + expired) for offers on jobs scheduled in the period", response_time: "not available: an offer records no response timestamp, so no response time is reported" },
      sla: {
        jobs_with_response_target: withSla.response, jobs_with_completion_target: withSla.completion, response_breaches: breachOf("RESPONSE"), completion_breaches: breachOf("COMPLETION"),
        response_compliance_bp: withSla.response ? rate(withSla.response - breachOf("RESPONSE"), withSla.response) : null, completion_compliance_bp: withSla.completion ? rate(withSla.completion - breachOf("COMPLETION"), withSla.completion) : null,
        breaches_by_kind_status: sla, basis: "breaches recorded by the SLA monitor over jobs that carry a target; a job not yet past its due time is not a breach",
      },
      cancellation: { jobs: jobsTotal, cancelled, cancellation_rate_bp: rate(cancelled, jobsTotal), basis: "cancelled / all jobs scheduled in the period" },
      replacement_and_transfer: { by_kind_reason_status: transfers, emergency_replacements: transfers.filter((r) => r.reason === "EMERGENCY_REPLACEMENT").reduce((a, r) => a + r.n, 0), basis: "jobs this business handed to the network (subcontract, referral or transfer) for jobs scheduled in the period" },
      claims: await claimStats(db, claimWhere, base),
      warranty: { issued: warrantyIssued, requests_by_status: counts(warrantyReq), request_rate_bp: rate(warrantyReq.reduce((a, r) => a + r.n, 0), warrantyIssued), request_basis: "warranty requests raised in the period / warranties issued in the period (different cohorts: a trend indicator, not a failure rate)", expiring_within_30_days: branches ? null : expiring },
      reviews: branches ? null : { published: reviews.n, average_rating: reviews.avg, basis: "published reviews created in the period; unpublished and hidden reviews are excluded" },
    };
  });

  // --- tenant: growth (attribution, campaign conversion, partner performance) ---
  route("get", "/api/growth/analytics/overview", ["owner", "admin", "accountant"], async (db, req, ctx) => {
    // Campaign records are not readable by the accountant role (database policy); a section the caller may not read is reported as withheld, never as zero.
    const seesCampaigns = ["owner", "admin", "dispatcher"].includes(ctx.role);
    const { from, to } = periodOf(req.query, await today(db, ctx));
    const base = [ctx.tenant_id, from, to];
    const q = async (sql) => (await db.query(sql, base)).rows;
    const inPeriod = (col) => `(${col} AT TIME ZONE (SELECT timezone FROM tenants WHERE id=$1))::date BETWEEN $2 AND $3`;
    const bySource = await q(`SELECT a.source_kind,count(*)::int AS customers,count(*) FILTER (WHERE EXISTS(SELECT 1 FROM conversions c WHERE c.tenant_id=a.tenant_id AND c.customer_id=a.customer_id AND ${inPeriod("c.recorded_at")}))::int AS converted_customers FROM acquisition_attributions a WHERE a.tenant_id=$1 AND ${inPeriod("a.recorded_at")} GROUP BY 1 ORDER BY 2 DESC`);
    const conv = await q(`SELECT c.kind,count(*)::int AS conversions,COALESCE(sum(j.price_satang) FILTER (WHERE j.state<>'CANCELLED'),0)::bigint AS booked_satang FROM conversions c JOIN jobs j ON j.tenant_id=c.tenant_id AND j.id=c.job_id WHERE c.tenant_id=$1 AND ${inPeriod("c.recorded_at")} GROUP BY 1`);
    const campaigns = !seesCampaigns ? null : await q(`SELECT g.id AS campaign_id,g.name,g.status,g.classification,g.channel,
        count(r.customer_id)::int AS planned,count(r.customer_id) FILTER (WHERE n.status IN ('sent','delivered'))::int AS sent,count(r.customer_id) FILTER (WHERE n.status='delivered')::int AS delivered,
        count(r.customer_id) FILTER (WHERE n.status IN ('suppressed','cancelled','inactive') OR r.skipped_reason IS NOT NULL)::int AS blocked,
        (SELECT count(*)::int FROM conversions c WHERE c.tenant_id=g.tenant_id AND c.campaign_id=g.id) AS conversions
       FROM campaigns g LEFT JOIN campaign_recipients r ON r.tenant_id=g.tenant_id AND r.campaign_id=g.id LEFT JOIN notifications n ON n.tenant_id=r.tenant_id AND n.id=r.notification_id
      WHERE g.tenant_id=$1 AND ${inPeriod("g.created_at")} GROUP BY g.id,g.name,g.status,g.classification,g.channel,g.tenant_id ORDER BY g.created_at DESC LIMIT 50`);
    const partners = await q(`SELECT p.id AS partner_id,p.name,p.kind,p.active,
        (SELECT count(*)::int FROM acquisition_attributions a WHERE a.tenant_id=p.tenant_id AND a.partner_id=p.id) AS attributed_customers,
        (SELECT count(*)::int FROM conversions c WHERE c.tenant_id=p.tenant_id AND c.partner_id=p.id AND ${inPeriod("c.recorded_at")}) AS conversions,
        (SELECT count(*)::int FROM reward_eligibility e JOIN conversions c ON c.tenant_id=e.tenant_id AND c.id=e.conversion_id WHERE c.tenant_id=p.tenant_id AND c.partner_id=p.id) AS reward_eligibility_records
       FROM partners p WHERE p.tenant_id=$1 AND $2::text IS NOT NULL AND $3::text IS NOT NULL ORDER BY p.name`);
    const corrections = (await q(`SELECT count(*)::int n FROM acquisition_attribution_events e WHERE e.tenant_id=$1 AND e.action='CORRECTED' AND ${inPeriod("e.at")}`))[0].n;
    const rewards = counts(await q(`SELECT e.kind AS status,count(*)::int n FROM reward_eligibility e WHERE e.tenant_id=$1 AND ${inPeriod("e.recorded_at")} GROUP BY 1`));
    const repeat = (await q(`WITH s AS (SELECT DISTINCT j.customer_id FROM jobs j WHERE j.tenant_id=$1 AND j.state<>'CANCELLED' AND ${inPeriod("j.start_at")}), l AS (SELECT customer_id,count(*)::int n FROM jobs WHERE tenant_id=$1 AND state<>'CANCELLED' GROUP BY 1)
      SELECT count(*)::int customers,count(*) FILTER (WHERE l.n>=2)::int repeat_customers FROM s JOIN l ON l.customer_id=s.customer_id`))[0];
    return {
      from, to,
      attribution_by_source: bySource,
      conversions: conv.map((c) => ({ kind: c.kind, conversions: c.conversions, booked_value_satang: Number(c.booked_satang) })),
      campaigns, campaigns_withheld: seesCampaigns ? undefined : "role cannot read campaign records", partners,
      reward_eligibility_by_status: rewards,
      attribution_corrections_in_period: corrections,
      repeat: { customers: repeat.customers, repeat_customers: repeat.repeat_customers, repeat_rate_bp: rate(repeat.repeat_customers, repeat.customers) },
      definitions: {
        attribution_by_source: "customers whose acquisition attribution was recorded in the period, by current source; converted = has a recorded conversion in the period",
        conversions: "recorded conversions (one per job) in the period; booked value is the price of the non-cancelled jobs, not revenue",
        campaigns: "planned = recipients selected at launch; sent/delivered = notification outcomes; blocked = send-time rechecks (consent, suppression, frequency) or cancelled by the kill switch",
        partners: "attributed customers are all-time; conversions are for the period; reward_eligibility_records are eligibility records only: no payout exists",
        repeat: "customers served in the period who have two or more non-cancelled jobs in total",
      },
    };
  });

  // --- provider (business or independent): own award performance, own claims and reviews ---
  route("get", "/api/network/analytics", ["owner", "admin"], async (db, req) => {
    const p = (await db.query("SELECT id,kind,display_name FROM provider_profiles ORDER BY created_at LIMIT 1")).rows[0];
    if (!p) fail(404, "PROVIDER_PROFILE_REQUIRED");
    const { from, to } = periodOf(req.query, (await db.query("SELECT (now() AT TIME ZONE 'UTC')::date::text AS d")).rows[0].d);
    const args = [p.id, from, to];
    // Awards, engagements and claims are shared network rows: they are readable only under the signed network event, and only for engagements this provider is a party to.
    return asEvent(db, async () => {
    const awards = await awardStats(db, "a.provider_id=$1 AND (a.awarded_at AT TIME ZONE 'UTC')::date BETWEEN $2 AND $3", args);
    const eng = counts((await db.query("SELECT e.status,count(*)::int n FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id WHERE a.provider_id=$1 AND (a.awarded_at AT TIME ZONE 'UTC')::date BETWEEN $2 AND $3 AND (a.status='ACCEPTED' OR a.responded_at IS NOT NULL) GROUP BY 1", args)).rows);
    const done = eng.COMPLETED || 0, cancelled = eng.CANCELLED || 0;
    const claims = (await db.query("SELECT count(DISTINCT c.id)::int n FROM claims c JOIN engagement_awards a ON a.engagement_id=c.engagement_id AND a.provider_id=$1 WHERE (c.filed_at AT TIME ZONE 'UTC')::date BETWEEN $2 AND $3", args)).rows[0].n;
    const rev = (await db.query("SELECT count(DISTINCT r.id)::int n,round(avg(r.rating)::numeric,2)::text avg FROM reviews r JOIN engagement_awards a ON a.engagement_id=r.engagement_id AND a.provider_id=$1 WHERE r.status='PUBLISHED' AND (r.created_at AT TIME ZONE 'UTC')::date BETWEEN $2 AND $3", args)).rows[0];
    return {
      from, to, provider: { id: p.id, kind: p.kind, name: p.display_name },
      awards, engagements_by_status: eng, completion_rate_bp: rate(done, done + cancelled), completion_basis: "completed / (completed + cancelled) for engagements this provider answered",
      claims_on_engagements: claims, published_reviews: { count: rev.n, average_rating: rev.avg },
      note: "Dates are UTC calendar dates. Only this provider's own awards are counted.",
    };
    });
  }, { network: true });
}

function installPlatformAnalytics(proute) {
  proute("get", "/api/platform/analytics", ["admin", "support"], async (client, req) => {
    const { from, to } = periodOf(req.query, (await client.query("SELECT (now() AT TIME ZONE 'UTC')::date::text AS d")).rows[0].d);
    const base = [from, to];
    const q = async (sql, args = base) => (await client.query(sql, args)).rows;
    const day = (c) => `(${c} AT TIME ZONE 'UTC')::date BETWEEN $1 AND $2`;
    const engagements = await q(`SELECT e.original_channel,e.receiving_channel,e.status,count(*)::int n FROM engagements e WHERE ${day("e.created_at")} GROUP BY 1,2,3`);
    const done = engagements.filter((r) => r.status === "COMPLETED").reduce((a, r) => a + r.n, 0), cancelled = engagements.filter((r) => r.status === "CANCELLED").reduce((a, r) => a + r.n, 0);
    const reviews = (await q(`SELECT count(*)::int n,round(avg(rating)::numeric,2)::text avg FROM reviews WHERE status='PUBLISHED' AND ${day("created_at")}`))[0];
    return {
      from, to,
      network: {
        engagements, completion_rate_bp: rate(done, done + cancelled), completion_basis: "completed / (completed + cancelled) for engagements created in the period",
        awards: await awardStats(client, day("a.awarded_at"), base),
        transfers_by_status: counts(await q(`SELECT tr.status,count(*)::int n FROM job_transfers tr WHERE ${day("tr.created_at")} GROUP BY 1`)),
        claims: await claimStats(client, day("c.filed_at"), base),
        published_reviews: { count: reviews.n, average_rating: reviews.avg },
      },
      subscriptions: {
        by_status_and_plan: await q("SELECT s.status,p.code AS plan,count(*)::int n FROM subscriptions s JOIN plans p ON p.id=s.plan_id GROUP BY 1,2 ORDER BY 1,2", []),
        plan_change_requests_in_period: counts(await q(`SELECT status,count(*)::int n FROM plan_change_requests WHERE ${day("requested_at")} GROUP BY 1`)),
        lifecycle_events_in_period: counts(await q(`SELECT action AS status,count(*)::int n FROM subscription_events WHERE ${day("at")} GROUP BY 1`)),
        tenants_by_status: counts(await q("SELECT status,count(*)::int n FROM tenants GROUP BY 1", [])),
        basis: "current subscription states; lifecycle events are the audited subscription events recorded in the period",
      },
      definitions: "Aggregates only: no customer, consumer, provider or tenant identifiers are returned. Dates are UTC calendar dates. No provider ranking or composite score is computed.",
    };
  });
}
module.exports = { installPartnerAnalytics, installPlatformAnalytics };
