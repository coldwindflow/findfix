"use strict";
// M02 Phase E: quotations, invoices, receipts, manual payments, refunds and document history.
// Money is integer satang. Approved prices are snapshots: invoices are built from the job's stored approved price, never recomputed.
const { fail, text, integer, uuid, audit } = require("./lib");
const { idempotent: replay } = require("./jobs");
const { branchScope } = require("./branches");
const projects = require("./own-project");

// Scope can change between a command and its replay. A cached response must not
// disclose a document, job or payment that the actor can no longer open.
async function idempotent(db, req, ctx, work) {
  const branches = await branchScope(db, ctx);
  if (branches) {
    const b = req.body;
    const visible = async (sql, id) => {
      if (!(await db.query(sql, [ctx.tenant_id, uuid(id)])).rowCount) fail(404, "NOT_FOUND");
    };
    if (b.job_id && !(await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 AND id=$2 AND branch_id=ANY($3::uuid[])",
      [ctx.tenant_id, uuid(b.job_id), branches])).rowCount) fail(404, "NOT_FOUND");
    if (req.params.id && /^\/api\/payments\//i.test(req.path))
      await visible("SELECT 1 FROM payments WHERE tenant_id=$1 AND id=$2", req.params.id);
    for (const id of [b.supersedes, b.invoice_id, b.adjustment?.quotation_id, /^\/api\/documents\//i.test(req.path) && req.params.id]) {
      if (id) await visible("SELECT 1 FROM documents WHERE tenant_id=$1 AND id=$2", id);
    }
  }
  return replay(db, req, ctx, work);
}
const notify = require("./notify");

const finance = ["owner", "admin", "accountant"];
const readers = [...finance, "dispatcher"];
const KINDS = ["QUOTATION", "INVOICE", "TAX_INVOICE", "RECEIPT", "CREDIT_NOTE"];
const METHODS = ["CASH", "BANK_TRANSFER", "PROMPTPAY_MANUAL", "CARD_MANUAL", "OTHER"];
const MAX_SATANG = 2147483647;
const opt = (value, max) => (value === undefined || value === null || value === "" ? "" : text(value, max));

// Thai taxpayer ID: 13 digits, last digit is a mod-11 check digit over the first 12.
function validTaxId(id) {
  if (!/^\d{13}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(id[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(id[12]);
}
// VAT added on top of an ex-VAT base, rounded half up: floor((2*base*rate + 10000) / 20000).
const vatAddedOn = (base, rateBp) => Math.floor((2 * base * rateBp + 10000) / 20000);
const vatOf = (total, rateBp) => Math.floor((2 * total * rateBp + (10000 + rateBp)) / (2 * (10000 + rateBp)));
const DEFAULTS = { legal_name: "", tax_id: "", branch_code: "00000", address: "", phone: "", vat_registered: false, vat_rate_bp: 700, accent_color: "#06234D", footer_note: "", prefixes: { QUOTATION: "QT", INVOICE: "INV", TAX_INVOICE: "TAX", RECEIPT: "RC", CREDIT_NOTE: "CN" }, quote_follow_up_days: 3, prices_include_vat: true, tax_documents_approved: false, version: 0 };
// FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE: one per-tenant lock orders document issue against changes of the issuer images. Issuing takes
// it shared before reading the settings; replacing or revoking a signature, seal or logo takes it exclusive before reading them. So a
// document is either issued before the change (and keeps the version it printed) or after it commits (and reads the new state): a
// document issued after a revocation succeeded can never print the revoked version, and a logo version cannot be removed between the
// read and the insert of a document that prints it. Always taken before any row lock of finance_settings/tenant_branding.
const identityLock = (db, ctx, shared) =>
  db.query(`SELECT pg_advisory_xact_lock${shared ? "_shared" : ""}(hashtextextended('document-identity:'||$1::text,0))`, [ctx.tenant_id]);
// One lock-and-version rule for every editor of the issuer row (business profile, finance settings, signatory/images).
// Locks the issuer row (creating it when missing) and returns its version AS EVERY SCREEN SAW IT: a business without the row is shown
// version 0 (profileOf), so creating it here counts as 0; a row created meanwhile by another editor returns its real version (>= 1).
async function lockFinance(db, ctx) {
  const row = (await db.query("SELECT version FROM finance_settings WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0];
  if (row) return row.version;
  const made = await db.query("INSERT INTO finance_settings(tenant_id,updated_by) VALUES($1,$2) ON CONFLICT(tenant_id) DO NOTHING RETURNING version", [ctx.tenant_id, ctx.user_id]);
  return made.rowCount ? 0 : (await db.query("SELECT version FROM finance_settings WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0].version;
}
async function settingsOf(db, ctx, { issue = false } = {}) {
  if (issue) await identityLock(db, ctx, true);
  const row = (await db.query("SELECT * FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0] || { ...DEFAULTS, tenant_id: ctx.tenant_id };
  // FINDFIX-SYS02-FOUNDER-PX-V2: the issuer identity comes only from the business profile (finance_settings). Tenant branding supplies the
  // document colour and the CURRENT logo version; the public storefront contact copy is never used in place of the issuer's own data.
  const b = (await db.query("SELECT b.display_name,b.accent_color,b.logo_asset_id,a.mime AS logo_mime FROM tenant_branding b LEFT JOIN tenant_assets a ON a.tenant_id=b.tenant_id AND a.id=b.logo_asset_id WHERE b.tenant_id=$1", [ctx.tenant_id])).rows[0];
  const logo = b && ["image/png", "image/jpeg"].includes(b.logo_mime) ? b.logo_asset_id : null; // pdfkit cannot embed WebP
  return { ...row, accent_color: b?.accent_color || row.accent_color, brand_name: b?.display_name, logo_asset_id: logo };
}
// Tax documents (tax invoices and their credit notes) stay blocked until accounting/legal approval is recorded by the platform.
function taxGate(s) {
  if (!s.vat_registered) return;
  if (!taxReady(s)) fail(409, "TAX_PROFILE_INCOMPLETE");
  if (!s.tax_documents_approved) fail(409, "TAX_DOCUMENTS_NOT_APPROVED");
}
function taxReady(s) {
  return !s.vat_registered || (validTaxId(s.tax_id) && s.legal_name.trim() !== "" && s.address.trim() !== "");
}
async function nextNumber(db, ctx, kind, settings, now = new Date()) {
  const period = now.getUTCFullYear();
  const r = await db.query(
    `INSERT INTO document_sequences(tenant_id,kind,period,last_value) VALUES($1,$2,$3,1)
     ON CONFLICT(tenant_id,kind,period) DO UPDATE SET last_value=document_sequences.last_value+1 RETURNING last_value`,
    [ctx.tenant_id, kind, period],
  );
  const prefix = (settings.prefixes?.[kind] || kind.slice(0, 3)).replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || kind.slice(0, 3);
  return `${prefix}${period}-${String(r.rows[0].last_value).padStart(6, "0")}`;
}
async function event(db, ctx, documentId, action, detail = {}) {
  // seq is a database identity: callers (e.g. customers) cannot read earlier events, so they must not compute it.
  await db.query("INSERT INTO document_events(tenant_id,document_id,actor_id,action,detail) VALUES($1,$2,$3,$4,$5)", [ctx.tenant_id, documentId, ctx.user_id, action, detail]);
}
// Queued follow-ups are cancelled the moment a quotation is decided, revised or voided (the notification worker cannot read documents).
async function cancelFollowUps(db, ctx, documentId, reason) {
  await db.query("UPDATE notifications SET status='cancelled',status_reason=$3,updated_at=now() WHERE tenant_id=$1 AND entity_id=$2 AND event_type='quote.follow_up' AND status='queued'", [ctx.tenant_id, documentId, reason]);
}
async function customerOf(db, ctx, id) {
  const c = (await db.query("SELECT c.*,t.name AS tenant_name FROM customers c JOIN tenants t ON t.id=c.tenant_id WHERE c.tenant_id=$1 AND c.id=$2", [ctx.tenant_id, id])).rows[0];
  if (!c) fail(404, "NOT_FOUND");
  return c;
}
// Issuer snapshot stored on every new document. The image references are VERSIONS (immutable asset rows): changing the logo, signatory or
// signature later never changes an issued document. The signature and seal are included only when the owner allowed printing them on
// issued documents (sign_documents) and a current (not revoked) signature exists; otherwise the document carries an unsigned signatory box.
const sellerOf = (s, tenantName) => {
  const signed = Boolean(s.sign_documents && s.signature_asset_id);
  return {
    name: s.legal_name || tenantName, tax_id: s.tax_id, branch_code: s.branch_code, address: s.address, phone: s.phone, email: s.email || "",
    vat_registered: s.vat_registered, accent_color: s.accent_color, footer_note: s.footer_note,
    logo_asset_id: s.logo_asset_id || null,
    signatory: { name: s.signatory_name || "", title: s.signatory_title || "" },
    signature_asset_id: signed ? s.signature_asset_id : null, seal_asset_id: signed && s.seal_asset_id ? s.seal_asset_id : null,
  };
};
const buyerOf = (c) => ({ name: c.name, phone: c.phone, email: c.email });
function money(v, max = MAX_SATANG) {
  return integer(v, 0, max);
}
function parseLines(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) fail(400, "INVALID_LINES");
  return raw.map((l) => {
    const qty = integer(l.qty, 1, 100000), unit = money(l.unit_satang);
    return { description: text(l.description, 300), qty, unit_satang: unit, amount_satang: integer(qty * unit, 0, MAX_SATANG) };
  });
}
// Builds and inserts an immutable document; totals are also verified by the database.
async function issue(db, ctx, settings, tenantName, customer, d) {
  const subtotal = d.lines.reduce((s, l) => s + l.amount_satang, 0);
  const discount = d.discount_satang || 0, adjustment = d.adjustment_satang || 0;
  if (discount > subtotal) fail(400, "DISCOUNT_EXCEEDS_SUBTOTAL");
  const base = integer(subtotal - discount + adjustment, 0, MAX_SATANG);
  const mode = d.vat === false || !settings.vat_registered ? "NONE" : d.vatMode || (settings.prices_include_vat === false ? "EXCLUSIVE" : "INCLUSIVE");
  const vat = mode === "INCLUSIVE" ? vatOf(base, settings.vat_rate_bp) : mode === "EXCLUSIVE" ? vatAddedOn(base, settings.vat_rate_bp) : 0;
  const total = integer(mode === "EXCLUSIVE" ? base + vat : base, 0, MAX_SATANG);
  const number = await nextNumber(db, ctx, d.kind, settings);
  const row = (
    await db.query(
      `INSERT INTO documents(tenant_id,kind,number,status,revision,parent_id,job_id,customer_id,related_document_id,source_quotation_id,payment_id,seller,buyer,lines,subtotal_satang,discount_satang,adjustment_satang,vat_satang,total_satang,vat_mode,vat_rate_bp,discount_reason,notes,valid_until,due_date,issued_by,credit_reason)
       VALUES($1,$2,$3,'ISSUED',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING *`,
      [
        ctx.tenant_id, d.kind, number, d.revision || 1, d.parent_id || null, d.job_id || null, customer.id, d.related_document_id || null, d.source_quotation_id || null, d.payment_id || null,
        sellerOf(settings, tenantName), buyerOf(customer), JSON.stringify(d.lines), subtotal, discount, adjustment,
        vat, total, mode, mode === "NONE" ? 0 : settings.vat_rate_bp,
        d.discount_reason || null, d.notes || "", d.valid_until || null, d.due_date || null, ctx.user_id, d.credit_reason || null,
      ],
    )
  ).rows[0];
  // who issued it and when are the event's actor and time; the signature version printed (if any) is recorded with them
  const signature = row.seller?.signature_asset_id ? { signature_asset_id: row.seller.signature_asset_id, seal_asset_id: row.seller.seal_asset_id } : {};
  await event(db, ctx, row.id, `${d.kind.toLowerCase()}.issued`, { number, total_satang: total, ...signature });
  await audit(db, ctx, `document.${d.kind.toLowerCase()}_issued`, row.id, { number, total_satang: total, ...signature });
  await notify.enqueue(db, ctx, {
    type: "document.available",
    job: { id: row.id, customer_id: customer.id, customer_user: customer.user_id, email: customer.email, phone: customer.phone, technician_id: null },
    vars: { customer_name: customer.name, tenant_name: tenantName, document_name: number, tracking_url: "" },
    key: `document.available:${row.id}`,
  });
  if (d.kind === "QUOTATION") await require("./retention").planQuoteFollowUp(db, ctx, row, customer, tenantName, settings.quote_follow_up_days);
  return row;
}
const creditedSql = `COALESCE((SELECT sum(c.total_satang) FROM documents c WHERE c.tenant_id=d.tenant_id AND c.related_document_id=d.id AND c.kind='CREDIT_NOTE' AND c.status<>'VOID'),0)::int`;
const balanceSql = `COALESCE((SELECT sum(CASE p.kind WHEN 'PAYMENT' THEN p.amount_satang ELSE -p.amount_satang END) FROM payments p WHERE p.tenant_id=d.tenant_id AND p.invoice_id=d.id),0)::int`;
const view = (r) => r;
// Tenant logo for documents (Phase D replaces this with the tenant-scoped asset store).
let brandingLogo = async () => null;
const setBrandingLogo = (fn) => { brandingLogo = fn; };
// Images printed on a document. A document issued with this release names its logo/signature/seal VERSIONS in the seller snapshot: those
// exact rows are used (a revoked signature still renders on the documents issued with it; row security lets only readers of such a document
// read it). Documents issued earlier have no image snapshot: they keep the previous behaviour (current logo, no signatory box); no history
// is invented for them.
async function documentImages(db, ctx, seller) {
  if (!seller || !Object.prototype.hasOwnProperty.call(seller, "logo_asset_id")) return { logo: await brandingLogo(db, ctx) };
  const ids = [seller.logo_asset_id, seller.signature_asset_id, seller.seal_asset_id].filter(Boolean);
  const rows = ids.length ? (await db.query("SELECT id,data,mime FROM tenant_assets WHERE tenant_id=$1 AND id=ANY($2::uuid[])", [ctx.tenant_id, ids])).rows : [];
  const pick = (id) => { const r = id && rows.find((x) => x.id === id); return r && ["image/png", "image/jpeg"].includes(r.mime) ? r.data : null; };
  return { logo: pick(seller.logo_asset_id), signatory: seller.signatory || null, signature: pick(seller.signature_asset_id), seal: pick(seller.seal_asset_id) };
}

function installFinance(route) {
  route("get", "/api/finance-settings", [...readers, "customer"], async (db, req, ctx) => {
    const s = await settingsOf(db, ctx);
    if (ctx.role === "customer") return { accent_color: s.accent_color };
    return { ...s, tax_ready: taxReady(s) };
  });
  // FINDFIX-SYS02-FOUNDER-PX-V2: field-owned partial update. A field missing from the body keeps its STORED value (never a default and
  // never a value borrowed from the storefront), so saving document settings cannot erase the issuer identity kept in the business
  // profile. Older clients that send every field keep working. With "version" the save is refused when someone saved in between.
  route("put", "/api/finance-settings", ["owner", "admin"], async (db, req, ctx) => {
    const b = req.body || {};
    // FINDFIX-SYS02 takeover: lock first (creating the row when missing, which a screen saw as version 0), check the version, then read
    // the stored values under that lock. Without a row there was nothing to lock and the upsert could overwrite a concurrent first save.
    const seen = await lockFinance(db, ctx);
    if (b.version !== undefined && (!Number.isInteger(b.version) || b.version !== seen)) fail(409, "VERSION_CONFLICT");
    const stored = (await db.query("SELECT * FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
    const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
    const next = {
      legal_name: has("legal_name") ? opt(b.legal_name, 200) : stored.legal_name, tax_id: has("tax_id") ? String(b.tax_id ?? "").trim() : stored.tax_id,
      branch_code: has("branch_code") ? String(b.branch_code ?? "00000") : stored.branch_code, address: has("address") ? opt(b.address, 500) : stored.address,
      phone: has("phone") ? opt(b.phone, 50) : stored.phone, vat_registered: has("vat_registered") ? b.vat_registered : stored.vat_registered,
      vat_rate_bp: integer(has("vat_rate_bp") ? b.vat_rate_bp : stored.vat_rate_bp ?? 700, 0, 3000),
      accent_color: has("accent_color") ? String(b.accent_color ?? "#06234D") : stored.accent_color,
      footer_note: has("footer_note") ? opt(b.footer_note, 500) : stored.footer_note,
      quote_follow_up_days: integer(has("quote_follow_up_days") ? b.quote_follow_up_days : stored.quote_follow_up_days ?? 3, 0, 30),
      prices_include_vat: has("prices_include_vat") ? b.prices_include_vat : stored.prices_include_vat !== false,
    };
    if (typeof next.prices_include_vat !== "boolean" || typeof next.vat_registered !== "boolean") fail(400, "INVALID_FINANCE_SETTINGS");
    if (next.tax_id && !validTaxId(next.tax_id)) fail(400, "INVALID_TAX_ID");
    if (!/^[0-9]{5}$/.test(next.branch_code) || !/^#[0-9A-Fa-f]{6}$/.test(next.accent_color)) fail(400, "INVALID_FINANCE_SETTINGS");
    if (next.vat_registered && !taxReady(next)) fail(409, "TAX_PROFILE_INCOMPLETE");
    const prefixes = { ...DEFAULTS.prefixes, ...(stored.prefixes || {}) };
    for (const [k, v] of Object.entries(b.prefixes || {})) if (KINDS.includes(k) && /^[A-Za-z0-9]{1,8}$/.test(String(v))) prefixes[k] = String(v).toUpperCase();
    const r = await db.query(
      `INSERT INTO finance_settings(tenant_id,legal_name,tax_id,branch_code,address,phone,vat_registered,vat_rate_bp,accent_color,footer_note,prefixes,updated_by,quote_follow_up_days,prices_include_vat) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT(tenant_id) DO UPDATE SET legal_name=EXCLUDED.legal_name,tax_id=EXCLUDED.tax_id,branch_code=EXCLUDED.branch_code,address=EXCLUDED.address,
         address_line=CASE WHEN finance_settings.address=EXCLUDED.address THEN finance_settings.address_line ELSE '' END,province_code=CASE WHEN finance_settings.address=EXCLUDED.address THEN finance_settings.province_code END,
         district_code=CASE WHEN finance_settings.address=EXCLUDED.address THEN finance_settings.district_code END,subdistrict_code=CASE WHEN finance_settings.address=EXCLUDED.address THEN finance_settings.subdistrict_code END,
         postcode=CASE WHEN finance_settings.address=EXCLUDED.address THEN finance_settings.postcode END,phone=EXCLUDED.phone,vat_registered=EXCLUDED.vat_registered,vat_rate_bp=EXCLUDED.vat_rate_bp,accent_color=EXCLUDED.accent_color,footer_note=EXCLUDED.footer_note,prefixes=EXCLUDED.prefixes,updated_by=EXCLUDED.updated_by,quote_follow_up_days=EXCLUDED.quote_follow_up_days,prices_include_vat=EXCLUDED.prices_include_vat,version=finance_settings.version+1,updated_at=now() RETURNING *`,
      [ctx.tenant_id, next.legal_name, next.tax_id, next.branch_code, next.address, next.phone, next.vat_registered, next.vat_rate_bp, next.accent_color, next.footer_note, prefixes, ctx.user_id, next.quote_follow_up_days, next.prices_include_vat],
    );
    const identity = ["legal_name", "tax_id", "branch_code", "address", "phone"].filter((k) => next[k] !== stored[k]);
    await audit(db, ctx, "finance.settings_saved", ctx.tenant_id, { vat_registered: next.vat_registered, ...(identity.length ? { identity_fields_changed: identity } : {}) });
    return { ...r.rows[0], tax_ready: taxReady(r.rows[0]) };
  });

  // Quotation (optionally a revision of an earlier one).
  route("post", "/api/quotations", finance, async (db, req, ctx) => {
    return idempotent(db, req, ctx, async () => {
      const b = req.body, settings = await settingsOf(db, ctx, { issue: true });
      if (settings.vat_registered && !taxReady(settings)) fail(409, "TAX_PROFILE_INCOMPLETE");
      let parent = null;
      if (b.supersedes) {
        parent = (await db.query("SELECT * FROM documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(b.supersedes)])).rows[0];
        if (!parent || parent.kind !== "QUOTATION") fail(404, "NOT_FOUND");
        if (await projects.mayRevise(db, ctx, parent)) {
          if (b.job_id) fail(409, "PROJECT_PRICE_FIXED");
          if (settings.vat_registered && settings.prices_include_vat === false) fail(409, "VAT_EXCLUSIVE_JOB_PRICING_UNSUPPORTED");
        }
        if (!["ISSUED", "APPROVED"].includes(parent.status)) fail(409, "QUOTATION_NOT_REVISABLE");
      }
      const customerId = parent ? parent.customer_id : uuid(b.customer_id);
      if (parent && b.customer_id && uuid(b.customer_id) !== parent.customer_id) fail(400, "CUSTOMER_MISMATCH");
      const customer = await customerOf(db, ctx, customerId);
      const tenantName = customer.tenant_name;
      let valid = null;
      if (b.valid_until) {
        valid = String(b.valid_until);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(valid) || Number.isNaN(Date.parse(valid))) fail(400, "INVALID_DATE");
      }
      const discount = b.discount_satang ? money(b.discount_satang) : 0;
      if (discount && !opt(b.discount_reason, 300)) fail(400, "DISCOUNT_REASON_REQUIRED");
      const doc = await issue(db, ctx, settings, tenantName, customer, {
        kind: "QUOTATION", lines: parseLines(b.lines), discount_satang: discount, discount_reason: discount ? opt(b.discount_reason, 300) : null, notes: opt(b.notes, 1000),
        valid_until: valid, job_id: b.job_id ? uuid(b.job_id) : parent?.job_id || null, revision: parent ? parent.revision + 1 : 1, parent_id: parent?.id || null,
      });
      if (parent?.status === "ISSUED") {
        await db.query("UPDATE documents SET status='SUPERSEDED' WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, parent.id]);
        await event(db, ctx, parent.id, "quotation.superseded", { by: doc.id });
        await cancelFollowUps(db, ctx, parent.id, "QUOTATION_REVISED");
      } else if (parent) await event(db, ctx, parent.id, "quotation.revision_issued", { revision: doc.id, note: "approved amount stays in force until the revision is approved" });
      return doc;
    });
  });
  route("post", "/api/documents/:id/decision", [...finance, "customer"], async (db, req, ctx) => {
    return idempotent(db, req, ctx, async () => {
      const doc = (await db.query("SELECT * FROM documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!doc || doc.kind !== "QUOTATION") fail(404, "NOT_FOUND");
      const decision = req.body.decision;
      if (!["APPROVED", "REJECTED"].includes(decision)) fail(400, "INVALID_DECISION");
      if (doc.status !== "ISSUED") fail(409, "DOCUMENT_NOT_PENDING");
      const onBehalf = ctx.role !== "customer";
      if (onBehalf && doc.parent_id && await projects.projectForQuote(db, ctx, doc) &&
          (await db.query("SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2 AND user_id IS NOT NULL", [ctx.tenant_id, doc.customer_id])).rowCount)
        fail(403, "CUSTOMER_APPROVAL_REQUIRED");
      const note = opt(req.body.note, 500);
      if (onBehalf && note.length < 3) fail(400, "DECISION_NOTE_REQUIRED");
      if (doc.valid_until && decision === "APPROVED") {
        // Compared in SQL against the business-local date; JS Date parsing of a DATE column would shift the day.
        const expired = (await db.query("SELECT d.valid_until < (now() AT TIME ZONE t.timezone)::date AS expired FROM documents d JOIN tenants t ON t.id=d.tenant_id WHERE d.tenant_id=$1 AND d.id=$2", [ctx.tenant_id, doc.id])).rows[0].expired;
        if (expired) fail(409, "QUOTATION_EXPIRED");
      }
      const r = await db.query("UPDATE documents SET status=$3,decided_at=now(),decided_by=$4,decision_note=$5 WHERE tenant_id=$1 AND id=$2 RETURNING *", [ctx.tenant_id, doc.id, decision, ctx.user_id, note || null]);
      await cancelFollowUps(db, ctx, doc.id, "QUOTATION_DECIDED");
      await event(db, ctx, doc.id, onBehalf ? `quotation.${decision.toLowerCase()}_on_behalf` : `quotation.${decision.toLowerCase()}`, { note });
      if (decision === "APPROVED" && doc.parent_id) {
        const parent = (await db.query("UPDATE documents SET status='SUPERSEDED' WHERE tenant_id=$1 AND id=$2 AND status='APPROVED' RETURNING id", [ctx.tenant_id, doc.parent_id])).rows[0];
        if (parent) await event(db, ctx, parent.id, "quotation.superseded", { by: doc.id });
      }
      await audit(db, ctx, `quotation.${decision.toLowerCase()}`, doc.id, { on_behalf: onBehalf });
      return r.rows[0];
    });
  });

  route("get", "/api/finance/project-quotes", ["owner"], (db, req, ctx) => projects.choices(db,ctx,req.query.customer_id));
  route("get", "/api/finance/jobs/:id/project", finance, async (db, req, ctx) => {
    const job = (await db.query("SELECT * FROM jobs WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!job?.snapshot.project) fail(404, "NOT_FOUND");
    const { anchor, partial, quote } = await projects.terms(db, ctx, job);
    const invoice = anchor && (await db.query("SELECT id,number FROM documents WHERE tenant_id=$1 AND job_id=$2 AND kind IN ('INVOICE','TAX_INVOICE') AND status<>'VOID'", [ctx.tenant_id, anchor])).rows[0];
    return { anchor, partial, invoice, agreement: quote ? { id: quote.id, number: quote.number, total_satang: quote.total_satang } : null };
  });
  // Invoice from the job's approved price snapshot.
  route("post", "/api/invoices", finance, async (db, req, ctx) => {
    return idempotent(db, req, ctx, async () => {
      const b = req.body, settings = await settingsOf(db, ctx, { issue: true });
      const job = (await db.query("SELECT * FROM jobs WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(b.job_id)])).rows[0];
      if (!job) fail(404, "NOT_FOUND");
      if (!["COMPLETION_SUBMITTED", "ACCEPTED"].includes(job.state)) fail(409, "JOB_NOT_BILLABLE");
      if (b.kind === "TAX_INVOICE" && !settings.vat_registered) fail(409, "TAX_DOCUMENT_NOT_AUTHORIZED");
      taxGate(settings);
      // A VAT-exclusive total would add VAT on top of the price the customer approved at booking; that is not supported for job invoices.
      if (settings.vat_registered && settings.prices_include_vat === false) fail(409, "VAT_EXCLUSIVE_JOB_PRICING_UNSUPPORTED");
      const customer = await customerOf(db, ctx, job.customer_id);
      if (job.snapshot.project) {
        const { anchor, quote } = await projects.terms(db, ctx, job, true);
        if (anchor !== job.id) fail(409, "PROJECT_NOT_DELIVERED");
        if (!quote || quote.id !== b.project_quote_id) fail(409, "PROJECT_QUOTE_REQUIRED");
        if (b.discount_satang || b.adjustment || quote.vat_mode === "EXCLUSIVE") fail(409, "PROJECT_PRICE_FIXED");
        const result = await issue(db, ctx, settings, customer.tenant_name, customer, {
          kind: settings.vat_registered ? "TAX_INVOICE" : "INVOICE", job_id: job.id,
          lines: quote.lines, discount_satang: quote.discount_satang, discount_reason: quote.discount_reason,
          source_quotation_id: quote.id, notes: "โครงการตามใบเสนอราคา " + quote.number,
          due_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
        });
        if (result.total_satang !== quote.total_satang || result.vat_satang !== quote.vat_satang || result.vat_mode !== quote.vat_mode)
          fail(409, "PROJECT_PRICE_FIXED");
        return result;
      }
      if (b.project_quote_id) fail(409, "PROJECT_QUOTE_REQUIRED");
      const lines = (job.snapshot?.lines || []).map((l) => {
        const qty = integer(l.quantity, 1, 100000), unit = integer(l.unit_price_satang, 0, MAX_SATANG);
        return { description: String(l.name).slice(0, 300), qty, unit_satang: unit, amount_satang: qty * unit };
      });
      const afterHours = job.after_hours_satang || 0;
      if (afterHours) lines.push({ description: "ค่าบริการนอกเวลาทำการ", qty: 1, unit_satang: afterHours, amount_satang: afterHours });
      const base = lines.reduce((s, l) => s + l.amount_satang, 0);
      const rest = job.price_satang - base;
      if (rest < 0) fail(409, "PRICE_SNAPSHOT_MISMATCH");
      if (rest > 0) lines.push({ description: "ส่วนที่ลูกค้าอนุมัติเพิ่มระหว่างให้บริการ", qty: 1, unit_satang: rest, amount_satang: rest });
      const discount = b.discount_satang ? money(b.discount_satang) : 0;
      if (discount && !opt(b.discount_reason, 300)) fail(400, "DISCOUNT_REASON_REQUIRED");
      let adjustment = 0, quotation = null;
      if (b.adjustment) {
        quotation = (await db.query("SELECT * FROM documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(b.adjustment.quotation_id)])).rows[0];
        // Anything above the approved price needs the customer's own approved quotation; it can be consumed once.
        if (!quotation || quotation.kind !== "QUOTATION" || quotation.status !== "APPROVED" || quotation.customer_id !== job.customer_id) fail(409, "ADJUSTMENT_NOT_APPROVED");
        if (await projects.projectForQuote(db, ctx, quotation)) fail(409, "PROJECT_QUOTE_USED");
        adjustment = money(b.adjustment.amount_satang, quotation.total_satang);
        if (!adjustment) fail(400, "INVALID_ADJUSTMENT");
      }
      const dueDate = b.due_date && /^\d{4}-\d{2}-\d{2}$/.test(String(b.due_date)) ? b.due_date : new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      const doc = await issue(db, ctx, settings, customer.tenant_name, customer, {
        kind: settings.vat_registered ? "TAX_INVOICE" : "INVOICE", job_id: job.id, lines, discount_satang: discount, discount_reason: discount ? opt(b.discount_reason, 300) : null,
        adjustment_satang: adjustment, source_quotation_id: quotation?.id || null, notes: opt(b.notes, 1000), due_date: dueDate,
      });
      return doc;
    });
  });
  route("post", "/api/documents/:id/void", finance, async (db, req, ctx) => {
    return idempotent(db, req, ctx, async () => {
      const doc = (await db.query("SELECT * FROM documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!doc) fail(404, "NOT_FOUND");
      if (!["INVOICE", "TAX_INVOICE", "QUOTATION"].includes(doc.kind)) fail(409, "DOCUMENT_NOT_VOIDABLE");
      if (doc.kind === "QUOTATION" && doc.status === "APPROVED" && await projects.projectForQuote(db, ctx, doc)) fail(409, "PROJECT_PRICE_FIXED");
      const reason = text(req.body.reason, 500);
      if (doc.kind !== "QUOTATION") {
        const net = (await db.query("SELECT COALESCE(sum(CASE kind WHEN 'PAYMENT' THEN amount_satang ELSE -amount_satang END),0)::int AS n FROM payments WHERE tenant_id=$1 AND invoice_id=$2", [ctx.tenant_id, doc.id])).rows[0].n;
        if (net !== 0) fail(409, "REFUND_BEFORE_VOID");
        if ((await db.query("SELECT 1 FROM documents WHERE tenant_id=$1 AND related_document_id=$2 AND kind='CREDIT_NOTE' AND status<>'VOID'", [ctx.tenant_id, doc.id])).rowCount) fail(409, "CREDIT_NOTES_EXIST");
      }
      const r = await db.query("UPDATE documents SET status='VOID',decided_at=now(),decided_by=$3,decision_note=$4 WHERE tenant_id=$1 AND id=$2 RETURNING *", [ctx.tenant_id, doc.id, ctx.user_id, reason]);
      await cancelFollowUps(db, ctx, doc.id, "QUOTATION_DECIDED");
      await event(db, ctx, doc.id, "document.voided", { reason });
      await audit(db, ctx, "document.voided", doc.id, { reason });
      return r.rows[0];
    });
  });

  // Manual payments: a record of money received outside the system. A receipt is issued for each payment.
  route("post", "/api/payments", finance, async (db, req, ctx) => {
    return idempotent(db, req, ctx, async () => {
      const b = req.body, settings = await settingsOf(db, ctx, { issue: true });
      const invoice = (await db.query("SELECT * FROM documents WHERE tenant_id=$1 AND id=$2 AND kind IN ('INVOICE','TAX_INVOICE') FOR UPDATE", [ctx.tenant_id, uuid(b.invoice_id)])).rows[0];
      if (!invoice) fail(404, "NOT_FOUND");
      const amount = integer(b.amount_satang, 1, MAX_SATANG);
      if (!METHODS.includes(b.method)) fail(400, "INVALID_PAYMENT_METHOD");
      const received = b.received_at ? new Date(b.received_at) : new Date();
      if (Number.isNaN(received.getTime()) || received.getTime() > Date.now() + 86400000) fail(400, "INVALID_RECEIVED_AT");
      const payment = (
        await db.query(
          "INSERT INTO payments(tenant_id,invoice_id,customer_id,kind,amount_satang,method,reference,received_at,recorded_by) VALUES($1,$2,$3,'PAYMENT',$4,$5,$6,$7,$8) RETURNING *",
          [ctx.tenant_id, invoice.id, invoice.customer_id, amount, b.method, opt(b.reference, 200), received, ctx.user_id],
        )
      ).rows[0];
      const customer = await customerOf(db, ctx, invoice.customer_id);
      const receipt = await issue(db, ctx, settings, customer.tenant_name, customer, {
        kind: "RECEIPT", vat: false, job_id: invoice.job_id, related_document_id: invoice.id, payment_id: payment.id,
        lines: [{ description: `ชำระค่าบริการตามเอกสาร ${invoice.number}`, qty: 1, unit_satang: amount, amount_satang: amount }],
      });
      await event(db, ctx, invoice.id, "payment.recorded", { payment_id: payment.id, amount_satang: amount, method: b.method, receipt: receipt.number });
      await audit(db, ctx, "payment.recorded", payment.id, { invoice_id: invoice.id, amount_satang: amount });
      return { payment, receipt };
    });
  });
  route("post", "/api/payments/:id/refund", finance, async (db, req, ctx) => {
    return idempotent(db, req, ctx, async () => {
      const original = (await db.query("SELECT * FROM payments WHERE tenant_id=$1 AND id=$2 AND kind='PAYMENT'", [ctx.tenant_id, uuid(req.params.id)])).rows[0];
      if (!original) fail(404, "NOT_FOUND");
      const amount = integer(req.body.amount_satang, 1, MAX_SATANG), reason = text(req.body.reason, 500);
      const refund = (
        await db.query(
          "INSERT INTO payments(tenant_id,invoice_id,customer_id,kind,amount_satang,method,reference,received_at,reverses_id,reason,recorded_by) VALUES($1,$2,$3,'REFUND',$4,$5,$6,now(),$7,$8,$9) RETURNING *",
          [ctx.tenant_id, original.invoice_id, original.customer_id, amount, original.method, opt(req.body.reference, 200), original.id, reason, ctx.user_id],
        )
      ).rows[0];
      await event(db, ctx, original.invoice_id, "payment.refunded", { payment_id: original.id, refund_id: refund.id, amount_satang: amount, reason });
      await audit(db, ctx, "payment.refunded", refund.id, { payment_id: original.id, amount_satang: amount });
      return refund;
    });
  });

  // Credit note: reduces what the customer owes on an invoice; never edits the invoice. Money already received is returned through a refund.
  route("post", "/api/credit-notes", finance, async (db, req, ctx) =>
    idempotent(db, req, ctx, async () => {
      const b = req.body, settings = await settingsOf(db, ctx, { issue: true });
      const invoice = (await db.query("SELECT * FROM documents WHERE tenant_id=$1 AND id=$2 AND kind IN ('INVOICE','TAX_INVOICE') FOR UPDATE", [ctx.tenant_id, uuid(b.invoice_id)])).rows[0];
      if (!invoice) fail(404, "NOT_FOUND");
      if (invoice.status === "VOID") fail(409, "CREDIT_NOTE_INVOICE_INVALID");
      if (invoice.kind === "TAX_INVOICE") taxGate(settings);
      const customer = await customerOf(db, ctx, invoice.customer_id);
      const doc = await issue(db, ctx, { ...settings, vat_registered: invoice.vat_mode !== "NONE", vat_rate_bp: invoice.vat_rate_bp }, customer.tenant_name, customer, {
        kind: "CREDIT_NOTE", vatMode: invoice.vat_mode === "NONE" ? undefined : invoice.vat_mode, job_id: invoice.job_id, related_document_id: invoice.id,
        lines: parseLines(b.lines), credit_reason: text(b.reason, 500),
      });
      await event(db, ctx, invoice.id, "credit_note.issued", { credit_note: doc.number, total_satang: doc.total_satang });
      return doc;
    }),
  );
  const listSql = `SELECT d.id,d.kind,d.number,d.status,d.revision,d.job_id,d.customer_id,d.buyer->>'name' AS customer_name,d.total_satang,d.vat_satang,d.issued_at,d.due_date,d.valid_until,
    CASE WHEN d.kind IN ('INVOICE','TAX_INVOICE') THEN ${balanceSql} END AS paid_satang,
    CASE WHEN d.kind IN ('INVOICE','TAX_INVOICE') THEN ${creditedSql} END AS credited_satang FROM documents d`;
  route("get", "/api/documents", [...readers, "customer", "representative"], async (db, req, ctx) => {
    const where = ["d.tenant_id=$1"], args = [ctx.tenant_id];
    for (const [key, col] of [["kind", "d.kind"], ["status", "d.status"], ["job_id", "d.job_id"], ["customer_id", "d.customer_id"]]) {
      if (req.query[key] === undefined) continue;
      args.push(key.endsWith("_id") ? uuid(req.query[key]) : String(req.query[key]));
      where.push(`${col}=$${args.length}`);
    }
    return (await db.query(`${listSql} WHERE ${where.join(" AND ")} ORDER BY d.issued_at DESC LIMIT 200`, args)).rows.map((r) => ({ ...r, balance_satang: r.paid_satang === null ? null : r.total_satang - r.credited_satang - r.paid_satang }));
  });
  // Secure download: same authorization as viewing the document (tenant RLS, customers only their own), audited, never cached.
  route("get", "/api/documents/:id/pdf", [...readers, "customer", "representative"], async (db, req, ctx) => {
    const doc = (await db.query(`SELECT d.*,${balanceSql} AS paid_satang,${creditedSql} AS credited_satang FROM documents d WHERE d.tenant_id=$1 AND d.id=$2`, [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!doc) fail(404, "NOT_FOUND");
    const invoice = ["INVOICE", "TAX_INVOICE"].includes(doc.kind);
    const related = doc.related_document_id ? (await db.query("SELECT number FROM documents WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, doc.related_document_id])).rows[0]?.number : null;
    const buffer = await require("./pdf").renderDocumentPdf({ ...doc, balance_satang: invoice ? doc.total_satang - doc.credited_satang - doc.paid_satang : null }, { ...(await documentImages(db, ctx, doc.seller)), relatedNumber: related });
    // view=print opens the same issued PDF in the browser for printing (FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE): one output for print and download
    const print = req.query?.view === "print";
    await audit(db, ctx, "document.downloaded", doc.id, { kind: doc.kind, number: doc.number, ...(print ? { purpose: "print" } : {}) });
    return { __raw: { buffer, type: "application/pdf", filename: `${doc.number}.pdf`, inline: print } };
  });
  // WP09 sample of the document header from the SAVED business profile. Read-only: no number is taken from the sequence, no document,
  // event or accounting row is written. The page is marked as a sample and the signature area shows a note instead of the image, so the
  // sample can never pass for a signed, issued document.
  route("get", "/api/document-preview", finance, async (db, req, ctx) => {
    const kind = ["QUOTATION", "INVOICE", "RECEIPT"].includes(req.query.kind) ? req.query.kind : "INVOICE";
    const s = await settingsOf(db, ctx);
    const tenantName = (await db.query("SELECT name FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0].name;
    const seller = sellerOf(s, tenantName);
    const images = await documentImages(db, ctx, { logo_asset_id: seller.logo_asset_id });
    const sample = { kind, number: "ตัวอย่าง", status: "ISSUED", issued_at: new Date().toISOString(), seller, buyer: { name: "ลูกค้าตัวอย่าง", phone: "" },
      lines: [{ description: "รายการตัวอย่าง (ไม่ใช่รายการจริง)", qty: 1, unit_satang: 100000, amount_satang: 100000 }],
      subtotal_satang: 100000, discount_satang: 0, adjustment_satang: 0, vat_satang: 0, total_satang: 100000, vat_mode: "NONE", vat_rate_bp: 0, balance_satang: null, notes: "" };
    const note = s.sign_documents && s.signature_asset_id ? "ลายเซ็นที่บันทึกไว้จะพิมพ์ในช่องนี้บนเอกสารที่ออกจริง" : "ยังไม่ได้อนุญาตให้พิมพ์ลายเซ็น เอกสารจะมีช่องว่างสำหรับลงนาม";
    const buffer = await require("./pdf").renderDocumentPdf(sample, { logo: images.logo, signatory: seller.signatory, sample: true, signatureNote: note });
    return { __raw: { buffer, type: "application/pdf", filename: "document-preview.pdf", inline: true } };
  });
  route("get", "/api/documents/:id", [...readers, "customer", "representative"], async (db, req, ctx) => {
    const doc = (await db.query(`SELECT d.*,${balanceSql} AS paid_satang,${creditedSql} AS credited_satang FROM documents d WHERE d.tenant_id=$1 AND d.id=$2`, [ctx.tenant_id, uuid(req.params.id)])).rows[0];
    if (!doc) fail(404, "NOT_FOUND");
    const payments = (await db.query("SELECT id,kind,amount_satang,method,reference,received_at,reverses_id,reason FROM payments WHERE tenant_id=$1 AND invoice_id=$2 ORDER BY created_at", [ctx.tenant_id, doc.id])).rows;
    const events = ctx.role === "customer" ? [] : (await db.query("SELECT seq,at,action,detail FROM document_events WHERE tenant_id=$1 AND document_id=$2 ORDER BY seq", [ctx.tenant_id, doc.id])).rows;
    const branding = await settingsOf(db, ctx);
    return { ...doc, balance_satang: ["INVOICE", "TAX_INVOICE"].includes(doc.kind) ? doc.total_satang - doc.credited_satang - doc.paid_satang : null, credit_notes: ["INVOICE", "TAX_INVOICE"].includes(doc.kind) ? (await db.query("SELECT id,number,total_satang,issued_at FROM documents WHERE tenant_id=$1 AND related_document_id=$2 AND kind='CREDIT_NOTE' ORDER BY issued_at", [ctx.tenant_id, doc.id])).rows : [], payments, events, tax_ready: taxReady(branding), accent_color: doc.seller?.accent_color || branding.accent_color };
  });
  // Customer receivables: open invoices and what each customer still owes.
  route("get", "/api/finance/receivables", readers, async (db, req, ctx) => {
    const rows = (await db.query(`SELECT d.id,d.number,d.customer_id,d.buyer->>'name' AS customer_name,d.total_satang,d.due_date,${balanceSql} AS paid_satang,${creditedSql} AS credited_satang FROM documents d WHERE d.tenant_id=$1 AND d.kind IN ('INVOICE','TAX_INVOICE') AND d.status<>'VOID' ORDER BY d.due_date NULLS LAST,d.issued_at`, [ctx.tenant_id])).rows;
    const open = rows.map((r) => ({ ...r, balance_satang: r.total_satang - r.credited_satang - r.paid_satang })).filter((r) => r.balance_satang > 0);
    const byCustomer = {};
    for (const r of open) (byCustomer[r.customer_id] ||= { customer_id: r.customer_id, customer_name: r.customer_name, balance_satang: 0 }).balance_satang += r.balance_satang;
    return { invoices: open, customers: Object.values(byCustomer), total_outstanding_satang: open.reduce((s, r) => s + r.balance_satang, 0) };
  });
}
module.exports = { identityLock, lockFinance, documentImages, sellerOf, creditedSql, balanceSql, vatAddedOn, setBrandingLogo, taxGate, installFinance, validTaxId, vatOf, settingsOf, taxReady, view };
