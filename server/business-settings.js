"use strict";
// SYS-02 Business Settings R1.
// Business profile = ONE editor over the records that already exist (no second copy):
//   tenants.name / timezone                       business name and its time zone
//   finance_settings (legal name, tax id, branch, address, phone, e-mail, structured address)
//                                                 the issuer identity; documents snapshot it when issued, so changing the profile
//                                                 never rewrites an issued document
//   tenant_branding contact_phone/contact_email/address
//                                                 the PUBLIC copy shown on the storefront: written only for the items the owner
//                                                 chooses to publish, cleared otherwise (internal and public data stay separate)
// Service areas = the tenant's operational zones (service_regions) chosen by district from the national master (geo_areas); the
// internal zone code is generated here and never shown. Coordinate zones created earlier keep working unchanged.
const { fail, text, audit } = require("./lib");
const geo = require("./geo");
const { validTaxId, taxReady, identityLock } = require("./finance");
const { calendarLock } = require("./scheduling/core");
const sub = require("./subscription");

const admins = ["owner", "admin"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Locks the issuer row (creating it when missing) and returns its version AS EVERY SCREEN SAW IT: a business without the row is shown
// version 0 (profileOf), so creating it here counts as 0; a row created meanwhile by another editor returns its real version (>= 1).
async function lockFinance(db, ctx) {
  const row = (await db.query("SELECT version FROM finance_settings WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0];
  if (row) return row.version;
  const made = await db.query("INSERT INTO finance_settings(tenant_id,updated_by) VALUES($1,$2) ON CONFLICT(tenant_id) DO NOTHING RETURNING version", [ctx.tenant_id, ctx.user_id]);
  return made.rowCount ? 0 : (await db.query("SELECT version FROM finance_settings WHERE tenant_id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0].version;
}
const opt = (v, max) => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > max) fail(400, "INVALID_TEXT");
  return v.trim();
};
const zoneCode = (district) => `D${district}`;

async function profileOf(db, ctx) {
  const t = (await db.query("SELECT name,slug,timezone,version FROM tenants WHERE id=$1", [ctx.tenant_id])).rows[0];
  const f = (await db.query("SELECT legal_name,tax_id,branch_code,address,phone,email,address_line,province_code,district_code,subdistrict_code,postcode,vat_registered,vat_rate_bp,prices_include_vat,tax_documents_approved,signatory_name,signatory_title,signature_asset_id,seal_asset_id,sign_documents,version FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0]
    || { legal_name: "", tax_id: "", branch_code: "00000", address: "", phone: "", email: "", address_line: "", province_code: null, district_code: null, subdistrict_code: null, postcode: null, vat_registered: false, vat_rate_bp: 700, prices_include_vat: true, tax_documents_approved: false, signatory_name: "", signatory_title: "", signature_asset_id: null, seal_asset_id: null, sign_documents: false, version: 0 };
  const b = (await db.query("SELECT contact_phone,contact_email,address,logo_asset_id IS NOT NULL AS has_logo FROM tenant_branding WHERE tenant_id=$1", [ctx.tenant_id])).rows[0] || {};
  const e = await sub.entitlements(db, ctx);
  const structured = Boolean(f.province_code || f.address_line);
  return {
    name: t.name, slug: t.slug, timezone: t.timezone, version: t.version,
    legal_name: f.legal_name, tax_id: f.tax_id, branch_code: f.branch_code, phone: f.phone, email: f.email,
    // An address typed before SYS-02 (free text only) is offered back as the address line so nothing is lost.
    address_line: structured ? f.address_line : f.address, province_code: f.province_code, district_code: f.district_code,
    subdistrict_code: f.subdistrict_code, postcode: f.postcode, printed_address: f.address, vat_registered: f.vat_registered,
    has_logo: Boolean(b.has_logo), can_upload_logo: sub.featureOnPublic(e, "branding"),
    public: { phone: Boolean(b.contact_phone), email: Boolean(b.contact_email), address: Boolean(b.address) },
    // HQ R1 privacy: what the storefront shows today, and whether it differs from the internal value. A different public value
    // (e.g. a hotline set on the branding page) is kept until the owner explicitly replaces it.
    public_values: { phone: b.contact_phone || "", email: b.contact_email || "", address: b.address || "" },
    public_differs: { phone: Boolean(b.contact_phone) && b.contact_phone !== f.phone, email: Boolean(b.contact_email) && b.contact_email !== f.email, address: Boolean(b.address) && b.address !== f.address },
    // WP07/WP08: who signs documents and whether a signature/seal is on file (the images themselves: owner only, see the image routes),
    // and the tax status read from the same record (changing VAT stays in the finance document settings and its approval gate).
    signatory: { name: f.signatory_name, title: f.signatory_title, has_signature: Boolean(f.signature_asset_id), has_seal: Boolean(f.seal_asset_id), sign_documents: f.sign_documents, can_manage: ctx.role === "owner" },
    tax: { vat_registered: f.vat_registered, vat_rate_bp: f.vat_rate_bp, prices_include_vat: f.prices_include_vat !== false, tax_ready: taxReady({ vat_registered: true, tax_id: f.tax_id, legal_name: f.legal_name, address: f.address }), tax_documents_approved: f.tax_documents_approved === true },
    finance_version: f.version,
  };
}

function installBusinessSettings(route) {
  route("get", "/api/business-profile", admins, async (db, req, ctx) => profileOf(db, ctx));

  route("put", "/api/business-profile", admins, async (db, req, ctx) => {
    // FINDFIX-SYS02-FOUNDER-PX-V2: field-owned partial update. The settings page saves the business details and the document details
    // separately; a field (or the whole address, or a public flag) missing from the body keeps its saved value. Older clients that send
    // every field behave as before. The tenant version still refuses a save made from a stale screen.
    // FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE: both rows this save writes are locked FIRST and both versions are checked under those locks,
    // before the stored values are read: "version" (business: tenants) and "finance_version" (issuer identity: finance_settings, which
    // the finance and signatory editors also change). A screen loaded before another editor saved is refused with 409, never merged.
    const raw = req.body || {};
    const tv = (await db.query("SELECT version FROM tenants WHERE id=$1 FOR UPDATE", [ctx.tenant_id])).rows[0]?.version;
    if (!Number.isInteger(raw.version) || raw.version !== tv) fail(409, "VERSION_CONFLICT");
    const fv = await lockFinance(db, ctx);
    if (raw.finance_version !== undefined && raw.finance_version !== fv) fail(409, "VERSION_CONFLICT");
    const before = await profileOf(db, ctx);
    const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
    const addressKeys = ["address_line", "province_code", "district_code", "subdistrict_code", "postcode"];
    const b = { ...raw };
    for (const k of ["name", "timezone", "legal_name", "phone", "email", "tax_id", "branch_code"]) if (!has(k)) b[k] = before[k];
    if (!addressKeys.some(has)) for (const k of addressKeys) b[k] = before[k];
    b.public = { ...before.public, ...(raw.public || {}) };
    const name = text(b.name, 200), timezone = text(b.timezone, 80);
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { fail(400, "INVALID_TIMEZONE"); }
    const next = {
      legal_name: opt(b.legal_name, 200), phone: opt(b.phone, 50), email: opt(b.email, 200).toLowerCase(),
      tax_id: String(b.tax_id ?? "").replace(/[\s-]/g, ""), branch_code: String(b.branch_code ?? "00000"), address_line: opt(b.address_line, 300),
    };
    if (next.email && !EMAIL.test(next.email)) fail(400, "INVALID_EMAIL");
    if (next.tax_id && !validTaxId(next.tax_id)) fail(400, "INVALID_TAX_ID");
    if (!/^[0-9]{5}$/.test(next.branch_code)) fail(400, "INVALID_BRANCH_CODE");
    const chain = await geo.addressChain(db, b);
    const printed = geo.printedAddress(next.address_line, chain);
    if (printed.length > 500) fail(400, "INVALID_TEXT");
    const pub = b.public || {};
    const replace = b.public_replace || {};
    for (const k of ["phone", "email", "address"]) if ((pub[k] !== undefined && typeof pub[k] !== "boolean") || (replace[k] !== undefined && typeof replace[k] !== "boolean")) fail(400, "INVALID_PUBLIC_FLAGS");
    if (before.vat_registered && !taxReady({ vat_registered: true, tax_id: next.tax_id, legal_name: next.legal_name, address: printed })) fail(409, "TAX_PROFILE_INCOMPLETE");
    if (timezone !== before.timezone) {
      // Same rule as PATCH /api/settings: the time zone is fixed once the business has jobs.
      await calendarLock(db, ctx);
      if ((await db.query("SELECT 1 FROM jobs WHERE tenant_id=$1 LIMIT 1", [ctx.tenant_id])).rowCount) fail(409, "TIMEZONE_LOCKED_WITH_JOBS");
    }
    const t = await db.query("UPDATE tenants SET name=$2,timezone=$3,version=version+1 WHERE id=$1 AND version=$4 RETURNING version", [ctx.tenant_id, name, timezone, Number.isInteger(b.version) ? b.version : -1]);
    if (!t.rowCount) fail(409, "VERSION_CONFLICT");
    await db.query(
      `INSERT INTO finance_settings(tenant_id,legal_name,tax_id,branch_code,address,phone,email,address_line,province_code,district_code,subdistrict_code,postcode,updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT(tenant_id) DO UPDATE SET legal_name=EXCLUDED.legal_name,tax_id=EXCLUDED.tax_id,branch_code=EXCLUDED.branch_code,address=EXCLUDED.address,phone=EXCLUDED.phone,
         email=EXCLUDED.email,address_line=EXCLUDED.address_line,province_code=EXCLUDED.province_code,district_code=EXCLUDED.district_code,subdistrict_code=EXCLUDED.subdistrict_code,
         postcode=EXCLUDED.postcode,updated_by=EXCLUDED.updated_by,updated_at=now(),version=finance_settings.version+1`,
      [ctx.tenant_id, next.legal_name, next.tax_id, next.branch_code, printed, next.phone, next.email, next.address_line, chain.province?.code ?? null, chain.district?.code ?? null, chain.sub?.code ?? null, chain.postcode, ctx.user_id],
    );
    // Public copy for the storefront: only what the owner chose to publish.
    // Public copy, per item: unticked = hidden (explicit choice); ticked and empty today = publish the internal value (explicit tick);
    // ticked and equal to the old internal value = follow the internal value; ticked and DIFFERENT (legacy/custom public value) = keep it
    // unless public_replace[item] === true. Internal data is never published in place of an existing public value automatically.
    const internalNew = { phone: next.phone, email: next.email, address: printed };
    const internalOld = { phone: before.phone, email: before.email, address: before.printed_address };
    const show = {};
    for (const k of ["phone", "email", "address"]) {
      const cur = before.public_values[k];
      show[k] = pub[k] !== true ? "" : !cur || cur === internalOld[k] || replace[k] === true ? internalNew[k] : cur;
    }
    await db.query(
      `INSERT INTO tenant_branding(tenant_id,contact_phone,contact_email,address,updated_by) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(tenant_id) DO UPDATE SET contact_phone=EXCLUDED.contact_phone,contact_email=EXCLUDED.contact_email,address=EXCLUDED.address,updated_by=EXCLUDED.updated_by,updated_at=now(),version=tenant_branding.version+1`,
      [ctx.tenant_id, show.phone, show.email, show.address, ctx.user_id],
    );
    const after = await profileOf(db, ctx);
    // Audit: before/after for the readable fields only; the tax id is recorded as changed, not repeated.
    const changes = {};
    for (const k of ["name", "timezone", "legal_name", "branch_code", "phone", "email", "printed_address"]) if (before[k] !== after[k]) changes[k] = [before[k], after[k]];
    for (const k of ["phone", "email", "address"]) if (before.public[k] !== after.public[k]) changes[`public_${k}`] = [before.public[k], after.public[k]];
    if (before.tax_id !== after.tax_id) changes.tax_id = "changed";
    await audit(db, ctx, "business.profile_saved", ctx.tenant_id, { changes });
    return after;
  });

  // --- WP08 authorized signatory, signature and seal (owner only) ---
  // Images live in the existing private tenant asset store (tenant_assets, row security per tenant). They are never served by a public
  // or storefront endpoint and never by the logo route. Each upload is a new immutable version; the previous one is revoked, not deleted,
  // so documents issued with it keep rendering it, and a revoked version can never be printed on a new document (only the current
  // pointer in finance_settings is used at issue).
  // Consent (FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE): "sign_documents" is the owner's permission for ONE exact set — signatory name, title,
  // signature version and seal version. Any change to the set (here or by upload/removal) turns it off in the same write (the database
  // refuses otherwise), and turning it on is a separate request that names the finance version the owner was shown, so it can only
  // confirm the set on the owner's screen. Every write here requires that version, takes the document-identity lock (ordered against
  // document issue) and then the row lock, and checks the version under the lock.
  const owner = ["owner"];
  const IMAGE = { signature: ["SIGNATURE", "signature_asset_id"], seal: ["SEAL", "seal_asset_id"] };
  const imageKind = (k) => IMAGE[k] || fail(404, "NOT_FOUND");
  const lockedSignatory = async (db, ctx, version) => {
    await identityLock(db, ctx);
    const seen = await lockFinance(db, ctx);
    if (!Number.isInteger(version) || version !== seen) fail(409, "VERSION_CONFLICT");
    return (await db.query("SELECT signatory_name,signatory_title,signature_asset_id,seal_asset_id,sign_documents,version FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
  };
  const consentSet = (r) => ({ name: r.signatory_name, title: r.signatory_title, signature_asset_id: r.signature_asset_id, seal_asset_id: r.seal_asset_id });
  const result = async (db, ctx, extra = {}) => ({ ...(await profileOf(db, ctx)).signatory, finance_version: (await db.query("SELECT version FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0].version, ...extra });
  route("put", "/api/business-profile/signatory", owner, async (db, req, ctx) => {
    const b = req.body || {};
    if (b.sign_documents !== undefined && typeof b.sign_documents !== "boolean") fail(400, "INVALID_SIGNATORY");
    const cur = await lockedSignatory(db, ctx, b.version);
    const name = b.name === undefined ? cur.signatory_name : opt(b.name, 200), title = b.title === undefined ? cur.signatory_title : opt(b.title, 120);
    const changed = name !== cur.signatory_name || title !== cur.signatory_title;
    // permission is never given together with a change: the owner confirms the saved set, which the screen shows
    if (changed && b.sign_documents === true) fail(409, "SIGNATORY_CONSENT_REQUIRED");
    const sign = changed ? false : b.sign_documents === undefined ? cur.sign_documents : b.sign_documents;
    if (sign && !cur.signature_asset_id) fail(409, "SIGNATURE_REQUIRED");
    if (sign && !name) fail(409, "SIGNATORY_NAME_REQUIRED");
    await db.query("UPDATE finance_settings SET signatory_name=$2,signatory_title=$3,sign_documents=$4,updated_by=$5,updated_at=now(),version=version+1 WHERE tenant_id=$1", [ctx.tenant_id, name, title, sign, ctx.user_id]);
    const changes = {};
    if (name !== cur.signatory_name) changes.signatory_name = [cur.signatory_name, name];
    if (title !== cur.signatory_title) changes.signatory_title = [cur.signatory_title, title];
    if (sign !== cur.sign_documents) changes.sign_documents = [cur.sign_documents, sign];
    // the audit names the exact set the permission covers (versions only, never image data)
    await audit(db, ctx, "business.signatory_saved", ctx.tenant_id, { changes, consent: sign ? consentSet({ ...cur, signatory_name: name, signatory_title: title }) : null, consent_reset: cur.sign_documents && !sign && changed });
    return result(db, ctx, { consent_reset: cur.sign_documents && !sign && changed });
  });
  route("post", "/api/business-profile/images/:kind", owner, async (db, req, ctx) => {
    const [kind, column] = imageKind(req.params.kind);
    const img = require("./storefront").parseLogo(req.body || {});
    if (!["image/png", "image/jpeg"].includes(img.mime)) fail(400, "UNSUPPORTED_IMAGE_TYPE"); // documents embed PNG/JPEG only; never SVG
    if (img.width > 2000 || img.height > 2000) fail(400, "IMAGE_DIMENSIONS_INVALID");
    const cur = await lockedSignatory(db, ctx, (req.body || {}).version);
    const asset = (await db.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id", [ctx.tenant_id, kind, img.mime, img.data.length, img.width, img.height, img.sha256, img.data, ctx.user_id])).rows[0];
    if (cur[column]) await db.query("UPDATE tenant_assets SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL", [ctx.tenant_id, cur[column], ctx.user_id]);
    // a new signature OR seal changes the consented set: the permission to print is withdrawn until the owner confirms the new set
    await db.query(`UPDATE finance_settings SET ${column}=$2,sign_documents=false,updated_by=$3,updated_at=now(),version=version+1 WHERE tenant_id=$1`, [ctx.tenant_id, asset.id, ctx.user_id]);
    // the audit names the versions only; the image itself is never written to logs or audit
    await audit(db, ctx, `business.${req.params.kind}_uploaded`, asset.id, { previous: cur[column], mime: img.mime, size: img.data.length, width: img.width, height: img.height, sign_documents_reset: cur.sign_documents });
    return result(db, ctx, { consent_reset: cur.sign_documents });
  });
  route("delete", "/api/business-profile/images/:kind", owner, async (db, req, ctx) => {
    const [kind, column] = imageKind(req.params.kind);
    const cur = await lockedSignatory(db, ctx, (req.body || {}).version);
    if (!cur[column]) fail(404, "NOT_FOUND");
    await db.query(`UPDATE finance_settings SET ${column}=NULL,sign_documents=false,updated_by=$2,updated_at=now(),version=version+1 WHERE tenant_id=$1`, [ctx.tenant_id, ctx.user_id]);
    await db.query("UPDATE tenant_assets SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL", [ctx.tenant_id, cur[column], ctx.user_id]);
    await audit(db, ctx, `business.${req.params.kind}_removed`, cur[column], { kind, sign_documents_reset: cur.sign_documents });
    return result(db, ctx, { consent_reset: cur.sign_documents });
  });
  // The current image for the owner's own settings screen (no id in the URL: nothing to enumerate). Never cached.
  route("get", "/api/business-profile/images/:kind", owner, async (db, req, ctx) => {
    const [, column] = imageKind(req.params.kind);
    const a = (await db.query(`SELECT a.mime,a.data FROM finance_settings f JOIN tenant_assets a ON a.tenant_id=f.tenant_id AND a.id=f.${column} WHERE f.tenant_id=$1 AND a.revoked_at IS NULL`, [ctx.tenant_id])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    return { __raw: { buffer: a.data, type: a.mime, filename: req.params.kind, inline: true } };
  });

  // --- service areas (districts from the national master) ---
  const areasOf = async (db, ctx) => {
    const rows = (await db.query(
      `SELECT r.code,r.area_code,r.label,r.active,r.version,r.priority,r.area_code IS NULL AS coordinate_zone,d.name_th AS district,d.prefix_th,p.code AS province_code,p.name_th AS province,p.slug AS province_slug
         FROM service_regions r LEFT JOIN geo_areas d ON d.code=r.area_code LEFT JOIN geo_areas p ON p.code=d.parent_code
        WHERE r.tenant_id=$1 ORDER BY p.name_th NULLS LAST,d.name_th,r.priority`, [ctx.tenant_id])).rows;
    return rows.map((r) => ({ id: r.code, area_code: r.area_code, name: r.area_code ? r.district : r.label || r.code, prefix: r.prefix_th, province_code: r.province_code, province: r.province, province_slug: r.province_slug, active: r.active, version: r.version, coordinate_zone: r.coordinate_zone }));
  };
  // Read-only list for the technician and location zone pickers (dispatchers assign work); changes stay owner/admin.
  route("get", "/api/service-areas", [...admins, "dispatcher"], async (db, req, ctx) => areasOf(db, ctx));
  route("put", "/api/service-areas", admins, async (db, req, ctx) => {
    const list = req.body?.areas;
    const mode = req.body?.mode ?? "replace";
    if (!["replace", "merge"].includes(mode)) fail(400, "INVALID_AREAS");
    if (!Array.isArray(list) || list.length > 1000) fail(400, "INVALID_AREAS");
    const wanted = new Map();
    for (const a of list) {
      if (!a || typeof a.active !== "boolean") fail(400, "INVALID_AREAS");
      if (!/^[0-9]{4}$/.test(String(a.area_code))) fail(400, "INVALID_AREA");
      if (Object.hasOwn(a, "expected_version") && (mode !== "merge" ||
        (a.expected_version !== null && (!Number.isSafeInteger(a.expected_version) || a.expected_version < 1))))
        fail(400, "INVALID_AREAS");
      wanted.set(String(a.area_code), { active: a.active, expectedVersion: a.expected_version });
    }
    const districts = new Map((await db.query("SELECT code,name_th FROM geo_areas WHERE level='district' AND code=ANY($1::text[])", [[...wanted.keys()]])).rows.map(d => [d.code, d.name_th]));
    if (districts.size !== wanted.size) fail(400, "INVALID_AREA");
    // Zones feed dispatch: serialize with bookings like the coordinate-zone editor does.
    await calendarLock(db, ctx);
    const existing = new Map((await db.query("SELECT code,area_code,active,version FROM service_regions WHERE tenant_id=$1 AND area_code IS NOT NULL", [ctx.tenant_id])).rows.map((r) => [r.area_code, r]));
    // Compare all reviewed rows before writing anything, under the same lock as other area updates.
    for (const [code, { expectedVersion }] of wanted) {
      if (expectedVersion !== undefined && (existing.get(code)?.version ?? null) !== expectedVersion)
        fail(409, "AREA_REVIEW_CHANGED");
    }
    const added = [], enabled = [], disabled = [];
    let priority = (await db.query("SELECT COALESCE(max(priority),0)::int AS p FROM service_regions WHERE tenant_id=$1", [ctx.tenant_id])).rows[0].p;
    for (const [code, intent] of wanted) {
      const w = { ...intent, name: districts.get(code) };
      const e = existing.get(code);
      if (!e) {
        if (++priority > 9999) fail(409, "TOO_MANY_AREAS");
        await db.query("INSERT INTO service_regions(tenant_id,code,priority,area_code,label,active) VALUES($1,$2,$3,$4,$5,$6)", [ctx.tenant_id, zoneCode(code), priority, code, w.name, w.active]);
        added.push(w.name);
      } else if (e.active !== w.active) {
        await db.query("UPDATE service_regions SET active=$3,version=version+1 WHERE tenant_id=$1 AND code=$2", [ctx.tenant_id, e.code, w.active]);
        (w.active ? enabled : disabled).push(w.name);
      }
    }
    // An area left out of the list is switched off, never deleted: technicians, branches and locations may still refer to it.
    for (const [code, e] of existing) if (mode === "replace" && !wanted.has(code) && e.active) {
      await db.query("UPDATE service_regions SET active=false,version=version+1 WHERE tenant_id=$1 AND code=$2", [ctx.tenant_id, e.code]);
      disabled.push((await geo.area(db, code, "district")).name_th);
    }
    if (added.length || enabled.length || disabled.length) await audit(db, ctx, "service_area.updated", ctx.tenant_id, { added, enabled, disabled });
    return areasOf(db, ctx);
  });
  // Suggestions to CONFIRM (never applied automatically): the district of the business address, then districts found in addresses
  // typed as free text (business, branches). Ambiguous text returns every candidate.
  route("get", "/api/service-areas/suggestions", admins, async (db, req, ctx) => {
    const out = [], seen = new Set();
    const push = (c, source, ambiguous) => { if (!seen.has(c.code + source)) { seen.add(c.code + source); out.push({ ...c, source, ambiguous }); } };
    const f = (await db.query("SELECT district_code,address FROM finance_settings WHERE tenant_id=$1", [ctx.tenant_id])).rows[0];
    if (f?.district_code) {
      const d = await geo.area(db, f.district_code, "district"), p = await geo.area(db, d.parent_code, "province");
      push({ code: d.code, name: d.name_th, prefix: d.prefix_th, province_code: p.code, province: p.name_th }, "business_address", false);
    } else if (f?.address) {
      const m = await geo.matchDistricts(db, f.address);
      for (const c of m.candidates) push(c, "business_address_text", m.ambiguous);
    }
    for (const br of (await db.query("SELECT name,address FROM branches WHERE tenant_id=$1 ORDER BY name", [ctx.tenant_id])).rows) {
      const m = await geo.matchDistricts(db, br.address || "");
      for (const c of m.candidates) push({ ...c, branch: br.name }, "branch_address_text", m.ambiguous);
    }
    return out;
  });
}
module.exports = { installBusinessSettings, profileOf, zoneCode };
