"use strict";
// Pre-registration administration logic shared by the platform console routes (server/acquisition.js) and the restricted N0 operations CLI (scripts/n0-admin.js).
// Every function takes a database client that already has the right context (platform session in the console, owner connection or signed system context in the N0 tools).
// Erasure-type operations are recorded in the external erasure ledger (server/n0-ledger.js) when one is configured (the N0 edge and its CLI), BEFORE the database change and
// inside the same transaction; a ledger or binding failure aborts the operation. In the N0 database the change itself is refused unless the ledger record was proven to the
// database first (n0_003). Without a configured ledger (Core platform console) nothing changes.
const { fail, text, uuid } = require("./lib");
const catalog = require("./preregistration-catalog");

let ledger = null;
const setLedger = (l) => { ledger = l; };
async function preparePrivacy(c, options) {
  if (ledger) await require("./n0-reconcile").preparePrivacy(c, ledger, options);
}
const getLedger = () => ledger;
async function recordPrivacyOp(c, op, ref, how) {
  if (!ledger) return;
  await require("./n0-reconcile").ledgeredAppend(c, ledger, op, ref, how);
}
const PII_NULLS = "display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now()";
async function withdrawAdminConsents(client, entryId, via = "ADMIN") {
  await client.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) SELECT $1,purpose,'WITHDRAWN',$2 FROM (SELECT DISTINCT ON (purpose) purpose,status FROM waitlist_consents WHERE entry_id=$1 ORDER BY purpose,seq DESC) current_consent WHERE status='GRANTED'", [entryId, via]);
}
async function markMarketingWithdrawn(c, id, via) {
  await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','WITHDRAWN',$2)", [id, via]);
}
async function withdrawMarketing(c, entry, via, how) {
  const { rows: [consent] } = await c.query(
    "SELECT status FROM waitlist_consents WHERE entry_id=$1 AND purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1", [entry.id],
  );
  if (consent?.status !== "GRANTED") return false;
  await recordPrivacyOp(c, "mk_withdraw", entry.ref_code, how);
  await markMarketingWithdrawn(c, entry.id, via);
  return true;
}
// actor = { kind: 'PLATFORM' | 'SYSTEM', id: uuid | null }
async function eraseEntry(client, entry, how, actor, detail = {}) {
  if (how !== "RECONCILE") await recordPrivacyOp(client, "erase", entry.ref_code, how); // a reconciliation re-applies what the ledger already holds
  await client.query(`UPDATE waitlist_entries SET ${PII_NULLS} WHERE id=$1`, [entry.id]);
  await withdrawAdminConsents(client, entry.id);
  await client.query("INSERT INTO waitlist_events(entry_id,action,actor,actor_id,detail) VALUES($1,$2,$3,$4,$5)", [entry.id, how === "RETENTION" ? "retention_purged" : how === "RECONCILE" ? "erased_reconciled" : "erased", actor.kind, actor.id, detail]);
}
async function purge(client, { days, statuses }, actor) {
  if (!Number.isInteger(days) || days < 1 || days > 3650) fail(400, "RETENTION_PERIOD_REQUIRED"); // no default: the Founder sets the retention period
  statuses = Array.isArray(statuses) && statuses.length ? statuses : ["CLOSED"];
  if (statuses.some((s) => !["NEW", "CONTACTED", "INVITED", "CLOSED"].includes(s))) fail(400, "INVALID_STATUS");
  await preparePrivacy(client, { recover: true });
  await client.query("DELETE FROM waitlist_challenges WHERE expires_at<=now()");
  const rows = (await client.query("SELECT id,ref_code FROM waitlist_entries WHERE erased_at IS NULL AND status=ANY($1::text[]) AND created_at<now()-$2::int*interval '1 day' FOR UPDATE", [statuses, days])).rows;
  for (const e of rows) await eraseEntry(client, e, "RETENTION", actor, { older_than_days: days });
  return { purged: rows.length, older_than_days: days, statuses };
}
async function analytics(client) {
  const q = async (sql) => (await client.query(sql)).rows;
  const total = (await q("SELECT count(*)::int n,count(*) FILTER (WHERE erased_at IS NOT NULL)::int erased FROM waitlist_entries"))[0];
  return {
    totals: { entries: total.n - total.erased, erased: total.erased },
    by_kind: await q("SELECT kind,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1"),
    by_status: await q("SELECT status,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1"),
    by_source: await q("SELECT COALESCE(source->>'utm_source','(none)') AS utm_source,COALESCE(source->>'utm_campaign','(none)') AS utm_campaign,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1,2 ORDER BY n DESC,1,2 LIMIT 50"),
    by_trade: await q("SELECT COALESCE(lower(trim(trade)),'(none)') AS trade,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY n DESC,1 LIMIT 50"),
    by_province: await q("SELECT COALESCE(trim(province),'(none)') AS province,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY n DESC,1 LIMIT 80"),
    by_kind_trade: await q("SELECT kind,COALESCE(lower(trim(trade)),'(none)') AS trade,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1,2 ORDER BY n DESC,1,2 LIMIT 100"),
    by_day: await q("SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 60"),
    referrals: (await q("SELECT count(*)::int n FROM waitlist_entries WHERE referred_by IS NOT NULL AND erased_at IS NULL"))[0].n,
    marketing_opt_in: (await q("SELECT count(*)::int n FROM waitlist_entries e WHERE erased_at IS NULL AND (SELECT status FROM waitlist_consents k WHERE k.entry_id=e.id AND k.purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1)='GRANTED'"))[0].n,
    definitions: "Counts of stored, non-erased entries (UTC days). Referrals count entries that arrived with another entry's code. Marketing opt-in is the current state of the separate optional consent. No conversion or forecast is computed.",
  };
}
const STATUSES = ["NEW", "CONTACTED", "INVITED", "CLOSED"];
// Filtered listing shared by the Core console export and the N0 administration CLI (list / export). Filters: kind, status, province (name or code), trade (service code),
// source (utm_source), ref, since / until (YYYY-MM-DD, UTC; until is exclusive), limit. Every value is validated and bound as a parameter. `personal` adds name and contact.
async function queryEntries(client, filters = {}, kinds, { personal = false, max = 5000 } = {}) {
  const where = ["e.erased_at IS NULL"], args = [];
  const add = (sql, value) => { args.push(value); where.push(sql.replace("?", "$" + args.length)); };
  if (filters.kind) { if (!kinds.includes(filters.kind)) fail(400, "INVALID_KIND"); add("e.kind=?", filters.kind); }
  if (filters.status) { if (!STATUSES.includes(filters.status)) fail(400, "INVALID_STATUS"); add("e.status=?", filters.status); }
  if (filters.province) { const p = catalog.province(filters.province); if (!p) fail(400, "INVALID_PROVINCE"); add("e.province=?", p); }
  if (filters.trade) { const t = catalog.service(filters.trade); if (!t) fail(400, "INVALID_TRADE"); add("e.trade=?", t); }
  if (filters.source) { if (!/^[A-Za-z0-9_.-]{1,40}$/.test(filters.source)) fail(400, "INVALID_SOURCE"); add("e.source->>'utm_source'=?", filters.source); }
  if (filters.ref) { if (!/^[A-Z0-9]{8}$/.test(filters.ref)) fail(400, "INVALID_REF"); add("e.ref_code=?", filters.ref); }
  for (const [key, sql] of [["since", "e.created_at>=?::date"], ["until", "e.created_at<?::date"]]) {
    if (filters[key] === undefined) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(filters[key]) || Number.isNaN(Date.parse(filters[key] + "T00:00:00Z"))) fail(400, "INVALID_DATE");
    add(sql, filters[key]);
  }
  const limit = Math.min(Math.max(Number.isInteger(Number(filters.limit)) && Number(filters.limit) > 0 ? Number(filters.limit) : 100, 1), max);
  args.push(limit);
  const rows = (await client.query(`SELECT e.id,e.kind,${personal ? "e.display_name,e.contact_kind,e.contact_value," : ""}e.province,e.trade,e.status,e.source,e.ref_code,e.created_at,
      (SELECT count(*)::int FROM waitlist_entries r WHERE r.referred_by=e.id AND r.erased_at IS NULL) AS referrals,
      COALESCE((SELECT status='GRANTED' FROM waitlist_consents k WHERE k.entry_id=e.id AND k.purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1),false) AS marketing_consent
    FROM waitlist_entries e WHERE ${where.join(" AND ")} ORDER BY e.created_at DESC,e.id LIMIT $${args.length}`, args)).rows;
  return rows.map((r) => ({ ...r, trade_label: catalog.serviceName(r.trade) }));
}
const exportEntries = (client, kind, kinds, filters = {}) => queryEntries(client, { ...filters, kind: kind || filters.kind, limit: 5000 }, kinds, { personal: true, max: 5000 });
async function draftNotice(client, purpose, body, createdBy) {
  if (!["WAITLIST_PROCESSING", "WAITLIST_MARKETING"].includes(purpose)) fail(400, "INVALID_PURPOSE");
  await client.query("SELECT pg_advisory_xact_lock(548001)");
  const next = (await client.query("SELECT COALESCE(max(version),0)+1 AS v FROM privacy_notices WHERE purpose=$1", [purpose])).rows[0].v;
  return (await client.query("INSERT INTO privacy_notices(purpose,version,body,created_by) VALUES($1,$2,$3,$4) RETURNING id,purpose,version,status", [purpose, next, text(body, 8000), createdBy])).rows[0];
}
async function activateNotice(client, id, activatedBy) {
  await client.query("SELECT pg_advisory_xact_lock(548001)");
  const n = (await client.query("SELECT * FROM privacy_notices WHERE id=$1 FOR UPDATE", [uuid(id)])).rows[0];
  if (!n || n.status !== "DRAFT") fail(409, "NOTICE_STATE_INVALID");
  await client.query("UPDATE privacy_notices SET status='RETIRED' WHERE purpose=$1 AND status='ACTIVE'", [n.purpose]);
  await client.query("UPDATE privacy_notices SET status='ACTIVE',activated_by=$2,activated_at=now() WHERE id=$1", [n.id, activatedBy]);
  return { id: n.id, purpose: n.purpose, version: n.version, status: "ACTIVE" };
}
module.exports = { setLedger, getLedger, recordPrivacyOp, preparePrivacy, markMarketingWithdrawn, withdrawMarketing, withdrawAdminConsents, eraseEntry, purge, analytics, exportEntries, queryEntries, STATUSES, draftNotice, activateNotice, PII_NULLS };
