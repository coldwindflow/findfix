"use strict";
// M05 Phase H: tenant-scoped import tooling for CWF-shaped data. Synthetic fixtures only until a real migration is separately approved (no real CWF data is read or imported by this code).
// Flow: preview (validate, map, detect duplicates, check references; nothing stored) -> dry-run (full import inside a rolled-back savepoint) -> import (idempotent, needs the
// checksum of the previewed payload) -> reconciliation -> optional rollback while nothing depends on the import.
// Mapping v0 is derived from docs/CWF_REUSE_ASSESSMENT.md (Thai job statuses, technician_username, service codes) and is UNVERIFIED against a real CWF export: the Founder/CWF owner must
// confirm the columns before any real use. Deliberately NOT imported: the service catalog and booking durations (the shop configures them in FindFix), prepaid balances (unsupported),
// open/active jobs (they would bypass the shared calendar; re-book them in FindFix), contact consent (imported customers have no marketing permission).
const crypto = require("node:crypto");
const { fail, text, uuid, audit } = require("./lib");

const MAPPING_VERSION = "cwf-shape-v0-synthetic";
const MAX_ROWS = 2000;
const admins = ["owner", "admin"];
const DONE = new Set(["เสร็จสิ้น", "เสร็จ", "COMPLETED", "completed"]);
const CANCELLED = new Set(["ยกเลิก", "CANCELLED", "cancelled"]);
const MAPPING = {
  version: MAPPING_VERSION,
  verified_against_real_cwf_export: false,
  customers: { customer_id: "source key", customer_name: "customers.name", phone: "customers.phone (digits, +66 -> 0)", email: "customers.email (lower case)", address: "sites.address (one site, only for a newly created customer or an address not yet on file)" },
  services: { service_code: "lookup key for history", service_name: "migrated_history.service_name", price: "not imported", duration_min: "not imported (FindFix owns booking duration rules)" },
  jobs: { booking_code: "source key", customer_id: "must reference a customer in the file or an earlier import", service_code: "must reference the services list", appointment_datetime: "migrated_history.performed_on (date)", job_status: "COMPLETED/CANCELLED only; any other status is skipped", total_price: "price_satang (integer; decimal string with at most 2 places)", technician_username: "technician_label (text only; no user is created)", note: "note" },
  prepaid: "not supported: never imported, no balance is created",
};

const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",")}}` : JSON.stringify(v));
const checksumOf = (payload) => crypto.createHash("sha256").update(stable(payload)).digest("hex");
const str = (v, max) => (v === undefined || v === null ? "" : String(v).trim().slice(0, max));
const phoneOf = (v) => {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.startsWith("66") && d.length >= 11) d = "0" + d.slice(2);
  return /^0\d{8,9}$/.test(d) ? d : null;
};
const emailOf = (v) => {
  const e = str(v, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};
const satangOf = (v) => {
  const s = String(v ?? "").trim().replace(/,/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0) : null;
};
const dateOf = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

function shapeCheck(p) {
  if (!p || typeof p !== "object") fail(400, "INVALID_PAYLOAD");
  for (const k of ["customers", "services", "jobs", "prepaid"]) {
    if (p[k] !== undefined && (!Array.isArray(p[k]) || p[k].length > MAX_ROWS)) fail(400, "INVALID_PAYLOAD");
  }
  if (!(p.customers?.length || p.jobs?.length || p.prepaid?.length)) fail(400, "EMPTY_PAYLOAD");
  return { customers: p.customers || [], services: p.services || [], jobs: p.jobs || [], prepaid: p.prepaid || [], source_label: str(p.source_label, 120) };
}

// Pure analysis: no writes. `existing` = this tenant's customers (id, name, phone digits, email) and already-imported source keys.
function analyze(p, existing) {
  const out = { customers: [], jobs: [], prepaid: [], warnings: [] };
  const warn = (entity, key, code) => out.warnings.length < 200 && out.warnings.push({ entity, key, code });
  const byPhone = new Map(), byEmail = new Map();
  for (const c of existing.customers) {
    if (c.phone) (byPhone.get(c.phone) || byPhone.set(c.phone, []).get(c.phone)).push(c.id);
    if (c.email) (byEmail.get(c.email) || byEmail.set(c.email, []).get(c.email)).push(c.id);
  }
  const seenFile = new Map(); // normalized identity -> source key of the first row
  const keyOf = new Map(); // source key -> { action, target?, firstKey? }
  for (const row of p.customers) {
    const key = str(row?.customer_id, 120);
    const name = str(row?.customer_name, 200);
    const phone = phoneOf(row?.phone), email = emailOf(row?.email), address = str(row?.address, 500);
    const r = { key, name, phone, email, address, action: "IMPORT", reason: null };
    if (!key) { r.action = "REJECT"; r.reason = "MISSING_SOURCE_KEY"; }
    else if (!name) { r.action = "REJECT"; r.reason = "MISSING_NAME"; }
    else if (keyOf.has(key)) { r.action = "DUPLICATE_IN_FILE"; r.reason = "REPEATED_SOURCE_KEY"; r.first = key; }
    else if (existing.imported.get("customer:" + key)) { r.action = "SKIP"; r.reason = "ALREADY_IMPORTED"; r.target = existing.imported.get("customer:" + key); }
    else {
      if (row.phone && !phone) warn("customer", key, "INVALID_PHONE_DROPPED");
      if (row.email && !email) warn("customer", key, "INVALID_EMAIL_DROPPED");
      const ident = phone ? "p:" + phone : email ? "e:" + email : null;
      const matches = [...new Set([...(phone ? byPhone.get(phone) || [] : []), ...(email ? byEmail.get(email) || [] : [])])];
      if (ident && seenFile.has(ident)) { r.action = "DUPLICATE_IN_FILE"; r.reason = "SAME_PHONE_OR_EMAIL"; r.first = seenFile.get(ident); }
      else if (matches.length > 1) { r.action = "REJECT"; r.reason = "AMBIGUOUS_EXISTING_MATCH"; }
      else if (matches.length === 1) { r.action = "MATCH_EXISTING"; r.reason = "SAME_PHONE_OR_EMAIL"; r.target = matches[0]; if (ident) seenFile.set(ident, key); }
      else { if (!phone && !email) warn("customer", key, "NO_CONTACT_FOR_DEDUPLICATION"); if (ident) seenFile.set(ident, key); }
    }
    if (key && !keyOf.has(key)) keyOf.set(key, r);
    out.customers.push(r);
  }
  const resolve = (key) => {
    let r = keyOf.get(key);
    if (r && r.action === "DUPLICATE_IN_FILE" && r.first) r = keyOf.get(r.first) || r;
    return r;
  };
  const services = new Map(p.services.map((s) => [str(s?.service_code, 80), str(s?.service_name, 200)]));
  const seenJobs = new Set();
  for (const row of p.jobs) {
    const key = str(row?.booking_code, 120);
    const r = { key, action: "IMPORT", reason: null, customer_key: str(row?.customer_id, 120) };
    const status = str(row?.job_status, 40), price = satangOf(row?.total_price), date = dateOf(row?.appointment_datetime), service = services.get(str(row?.service_code, 80));
    const cust = resolve(r.customer_key);
    if (!key) { r.action = "REJECT"; r.reason = "MISSING_SOURCE_KEY"; }
    else if (seenJobs.has(key)) { r.action = "DUPLICATE_IN_FILE"; r.reason = "REPEATED_SOURCE_KEY"; }
    else if (existing.imported.get("history:" + key)) { r.action = "SKIP"; r.reason = "ALREADY_IMPORTED"; }
    else if (!DONE.has(status) && !CANCELLED.has(status)) { r.action = "SKIP"; r.reason = "OPEN_JOB_NOT_IMPORTED"; }
    else if (!cust || cust.action === "REJECT") { r.action = "REJECT"; r.reason = "ORPHAN_CUSTOMER"; }
    else if (!service) { r.action = "REJECT"; r.reason = "UNKNOWN_SERVICE"; }
    else if (!date) { r.action = "REJECT"; r.reason = "INVALID_DATE"; }
    else if (price === null) { r.action = "REJECT"; r.reason = "INVALID_PRICE"; }
    else Object.assign(r, { status: DONE.has(status) ? "COMPLETED" : "CANCELLED", price_satang: price, performed_on: date, service_name: service, technician_label: str(row?.technician_username, 120) || null, note: str(row?.note, 1000) || null, customer_ref: cust });
    if (key) seenJobs.add(key);
    out.jobs.push(r);
  }
  for (const row of p.prepaid) out.prepaid.push({ key: str(row?.customer_id, 120) || "?", action: "SKIP", reason: "PREPAID_NOT_SUPPORTED" });
  return out;
}
const tally = (rows) => rows.reduce((m, r) => ((m[r.action] = (m[r.action] || 0) + 1), m), {});
const summary = (plan, p) => {
  const c = tally(plan.customers), j = tally(plan.jobs), pp = tally(plan.prepaid);
  const total = (t) => Object.values(t).reduce((a, b) => a + b, 0);
  return {
    source: { customers: p.customers.length, jobs: p.jobs.length, prepaid: p.prepaid.length },
    customers: { would_import: c.IMPORT || 0, match_existing: c.MATCH_EXISTING || 0, duplicate_in_file: c.DUPLICATE_IN_FILE || 0, already_imported: c.SKIP || 0, rejected: c.REJECT || 0 },
    history: { would_import: j.IMPORT || 0, duplicate_in_file: j.DUPLICATE_IN_FILE || 0, already_imported: (plan.jobs.filter((r) => r.reason === "ALREADY_IMPORTED").length), open_jobs_not_imported: plan.jobs.filter((r) => r.reason === "OPEN_JOB_NOT_IMPORTED").length, rejected: j.REJECT || 0 },
    prepaid: { not_imported: pp.SKIP || 0, note: "prepaid balances are never migrated" },
    balanced: total(c) === p.customers.length && total(j) === p.jobs.length && total(pp) === p.prepaid.length,
    reasons: [...plan.customers, ...plan.jobs, ...plan.prepaid].filter((r) => r.reason).reduce((m, r) => ((m[r.reason] = (m[r.reason] || 0) + 1), m), {}),
  };
};
async function loadExisting(db, ctx) {
  const customers = (await db.query("SELECT id,NULLIF(regexp_replace(phone,'\\D','','g'),'') AS phone,NULLIF(lower(email),'') AS email FROM customers WHERE tenant_id=$1", [ctx.tenant_id])).rows;
  const imported = new Map((await db.query("SELECT entity,source_key,target_id FROM migration_rows WHERE tenant_id=$1 AND outcome IN ('IMPORTED','MATCHED_EXISTING')", [ctx.tenant_id])).rows.map((r) => [`${r.entity}:${r.source_key}`, r.target_id]));
  return { customers: customers.map((c) => ({ ...c, phone: c.phone && /^66\d{9,}$/.test(c.phone) ? "0" + c.phone.slice(2) : c.phone })), imported };
}

// Writes the plan. Returns the reconciliation computed from the database itself (not from the plan).
async function apply(db, ctx, plan, p, checksum) {
  const imp = (await db.query("INSERT INTO crm_imports(tenant_id,imported_by,source_label,row_count) VALUES($1,$2,$3,$4) RETURNING id", [ctx.tenant_id, ctx.user_id, p.source_label || "cwf-import", Math.max(1, p.customers.length)])).rows[0];
  const counts = summary(plan, p);
  const batch = (await db.query("INSERT INTO migration_batches(tenant_id,source_label,mapping_version,payload_checksum,counts,crm_import_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [ctx.tenant_id, p.source_label || "cwf-import", MAPPING_VERSION, checksum, counts, imp.id, ctx.user_id])).rows[0];
  const row = (entity, key, target, outcome, reason) => db.query("INSERT INTO migration_rows(tenant_id,batch_id,entity,source_key,target_id,outcome,reason) VALUES($1,$2,$3,$4,$5,$6,$7)", [ctx.tenant_id, batch.id, entity, key, target || null, outcome, reason || null]);
  const targetOf = new Map(), siteOf = new Map();
  // Ledger keys of rows that were NOT imported carry their position, so repeated or missing source keys cannot collide.
  const idx = new Map([...plan.customers, ...plan.jobs].map((r, i) => [r, i]));
  for (const c of plan.customers) {
    if (c.action === "IMPORT") {
      const id = (await db.query("INSERT INTO customers(tenant_id,name,phone,email,import_id) VALUES($1,$2,$3,$4,$5) RETURNING id", [ctx.tenant_id, c.name, c.phone || "", c.email || "", imp.id])).rows[0].id;
      targetOf.set(c.key, id);
      await row("customer", c.key, id, "IMPORTED");
    } else if (c.action === "MATCH_EXISTING") { targetOf.set(c.key, c.target); await row("customer", c.key, c.target, "MATCHED_EXISTING", c.reason); }
    else if (c.action === "SKIP") { targetOf.set(c.key, c.target); await row("customer", `${c.key}#${idx.get(c)}`, null, "SKIPPED", c.reason); }
    else await row("customer", `${c.key || "(missing)"}#${idx.get(c)}`, null, c.action === "DUPLICATE_IN_FILE" ? "DUPLICATE_IN_FILE" : "REJECTED", c.reason);
  }
  for (const c of plan.customers) {
    if (!["IMPORT", "MATCH_EXISTING"].includes(c.action) || !c.address) continue;
    const id = targetOf.get(c.key);
    const have = (await db.query("SELECT id FROM sites WHERE tenant_id=$1 AND customer_id=$2 AND lower(trim(address))=lower($3) LIMIT 1", [ctx.tenant_id, id, c.address])).rows[0];
    if (have) { siteOf.set(c.key, have.id); continue; }
    const sid = (await db.query("INSERT INTO sites(tenant_id,customer_id,name,address) VALUES($1,$2,'สถานที่ (นำเข้า)',$3) RETURNING id", [ctx.tenant_id, id, c.address])).rows[0].id;
    siteOf.set(c.key, sid);
    await row("site", c.key, sid, "IMPORTED");
  }
  for (const j of plan.jobs) {
    if (j.action !== "IMPORT") { await row("history", `${j.key || "(missing)"}#${idx.get(j)}`, null, j.action === "DUPLICATE_IN_FILE" ? "DUPLICATE_IN_FILE" : j.action === "SKIP" ? "SKIPPED" : "REJECTED", j.reason); continue; }
    const ref = j.customer_ref, ckey = ref.action === "DUPLICATE_IN_FILE" ? ref.first : ref.key;
    const customer = targetOf.get(ckey);
    const id = (await db.query("INSERT INTO migrated_history(tenant_id,batch_id,source_key,customer_id,site_id,service_name,performed_on,status,price_satang,technician_label,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
      [ctx.tenant_id, batch.id, j.key, customer, siteOf.get(ckey) || null, j.service_name, j.performed_on, j.status, j.price_satang, j.technician_label, j.note])).rows[0].id;
    await row("history", j.key, id, "IMPORTED");
  }
  const db_counts = (await db.query("SELECT entity,outcome,count(*)::int n FROM migration_rows WHERE tenant_id=$1 AND batch_id=$2 GROUP BY 1,2", [ctx.tenant_id, batch.id])).rows;
  const actual = {
    customers_created: (await db.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND import_id=$2", [ctx.tenant_id, imp.id])).rows[0].n,
    history_created: (await db.query("SELECT count(*)::int n FROM migrated_history WHERE tenant_id=$1 AND batch_id=$2", [ctx.tenant_id, batch.id])).rows[0].n,
    ledger: db_counts,
  };
  const match = actual.customers_created === counts.customers.would_import && actual.history_created === counts.history.would_import
    && db_counts.filter((r) => r.entity === "customer").reduce((a, r) => a + r.n, 0) === p.customers.length && db_counts.filter((r) => r.entity === "history").reduce((a, r) => a + r.n, 0) === p.jobs.length;
  return { batch_id: batch.id, expected: counts, actual, reconciled: match };
}

function installMigration(route) {
  const prepare = async (db, ctx, body) => {
    const p = shapeCheck(body.payload);
    const checksum = checksumOf(body.payload);
    return { p, checksum, plan: analyze(p, await loadExisting(db, ctx)) };
  };
  route("get", "/api/migration/mapping", admins, async () => MAPPING);
  route("post", "/api/migration/preview", admins, async (db, req, ctx) => {
    const { p, checksum, plan } = await prepare(db, ctx, req.body);
    return { mapping_version: MAPPING_VERSION, payload_checksum: checksum, ...summary(plan, p), warnings: plan.warnings, rejected_examples: [...plan.customers, ...plan.jobs].filter((r) => r.action === "REJECT").slice(0, 50).map((r) => ({ key: r.key, reason: r.reason })),
      note: "Nothing was stored. Imported customers get no marketing permission; open jobs, the service catalog, booking durations and prepaid balances are not imported." };
  });
  route("post", "/api/migration/dry-run", admins, async (db, req, ctx) => {
    const { p, checksum, plan } = await prepare(db, ctx, req.body);
    await db.query("SAVEPOINT migration_dry_run");
    try {
      const rec = await apply(db, ctx, plan, p, checksum);
      return { dry_run: true, payload_checksum: checksum, reconciled: rec.reconciled, expected: rec.expected, actual: rec.actual, note: "Executed against the real constraints and rolled back: nothing was stored." };
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT migration_dry_run");
    }
  });
  route("post", "/api/migration/import", admins, async (db, req, ctx) => {
    const { p, checksum, plan } = await prepare(db, ctx, req.body);
    if (req.body.confirm_checksum !== checksum) fail(409, "CHECKSUM_MISMATCH"); // what is imported is exactly what was previewed
    if ((await db.query("SELECT 1 FROM migration_batches WHERE tenant_id=$1 AND payload_checksum=$2 AND status='IMPORTED'", [ctx.tenant_id, checksum])).rowCount) fail(409, "ALREADY_IMPORTED");
    const rec = await apply(db, ctx, plan, p, checksum);
    if (!rec.reconciled) fail(500, "RECONCILIATION_FAILED"); // the whole transaction rolls back
    await audit(db, ctx, "migration.imported", rec.batch_id, { checksum, ...rec.expected.customers, history: rec.expected.history.would_import });
    return rec;
  });
  route("get", "/api/migration/batches", admins, async (db, req, ctx) => (await db.query("SELECT id,source_label,mapping_version,status,counts,created_at,rolled_back_at FROM migration_batches WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100", [ctx.tenant_id])).rows);
  route("get", "/api/migration/batches/:id", admins, async (db, req, ctx) => {
    const b = (await db.query("SELECT * FROM migration_batches WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!b) fail(404, "NOT_FOUND");
    return { ...b, ledger: (await db.query("SELECT entity,outcome,reason,count(*)::int n FROM migration_rows WHERE tenant_id=$1 AND batch_id=$2 GROUP BY 1,2,3 ORDER BY 1,2,3", [ctx.tenant_id, b.id])).rows };
  });
  // Rollback removes only what the batch created, and only if nothing depends on it; otherwise nothing changes.
  route("post", "/api/migration/batches/:id/rollback", admins, async (db, req, ctx) => {
    const b = (await db.query("SELECT * FROM migration_batches WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!b) fail(404, "NOT_FOUND");
    if (b.status !== "IMPORTED") fail(409, "BATCH_STATE_INVALID");
    const reason = text(req.body.reason, 300);
    // A later batch that matched one of this batch's customers depends on it too.
    if ((await db.query("SELECT 1 FROM migration_rows r WHERE r.tenant_id=$1 AND r.batch_id<>$2 AND r.outcome='MATCHED_EXISTING' AND r.entity='customer' AND r.target_id IN (SELECT id FROM customers WHERE tenant_id=$1 AND import_id=$3) LIMIT 1", [ctx.tenant_id, b.id, b.crm_import_id])).rowCount) fail(409, "ROLLBACK_BLOCKED");
    await db.query("SAVEPOINT migration_rollback");
    try {
      await db.query("DELETE FROM migrated_history WHERE tenant_id=$1 AND batch_id=$2", [ctx.tenant_id, b.id]);
      await db.query("DELETE FROM sites WHERE tenant_id=$1 AND id IN (SELECT target_id FROM migration_rows WHERE tenant_id=$1 AND batch_id=$2 AND entity='site' AND outcome='IMPORTED')", [ctx.tenant_id, b.id]);
      await db.query("DELETE FROM customers WHERE tenant_id=$1 AND import_id=$2", [ctx.tenant_id, b.crm_import_id]);
    } catch (e) {
      await db.query("ROLLBACK TO SAVEPOINT migration_rollback");
      if (e.code === "23503") fail(409, "ROLLBACK_BLOCKED"); // later records (jobs, documents, ...) reference imported customers or sites
      throw e;
    }
    await db.query("UPDATE migration_rows SET outcome='ROLLED_BACK' WHERE tenant_id=$1 AND batch_id=$2 AND outcome IN ('IMPORTED','MATCHED_EXISTING')", [ctx.tenant_id, b.id]);
    await db.query("UPDATE migration_batches SET status='ROLLED_BACK',rolled_back_by=$3,rolled_back_at=now(),rollback_reason=$4 WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, b.id, ctx.user_id, reason]);
    await audit(db, ctx, "migration.rolled_back", b.id, { reason });
    return { id: b.id, status: "ROLLED_BACK", note: "Customers and sites matched to existing records were never touched." };
  });
  route("get", "/api/migration/history", [...admins, "dispatcher", "accountant"], async (db, req, ctx) =>
    (await db.query("SELECT h.id,h.source_key,h.customer_id,c.name AS customer_name,h.service_name,h.performed_on::text,h.status,h.price_satang,h.technician_label,h.note FROM migrated_history h JOIN customers c ON c.tenant_id=h.tenant_id AND c.id=h.customer_id WHERE h.tenant_id=$1 ORDER BY h.performed_on DESC LIMIT 500", [ctx.tenant_id])).rows);
}
module.exports = { installMigration, analyze, checksumOf, phoneOf, satangOf, MAPPING_VERSION };
