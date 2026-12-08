"use strict";
// FINDFIX-SYS02-FOUNDER-PX-V2 WP07–WP09: one business identity for documents (field-owned saves that never erase each other, stale-screen
// refusal), the authorized signatory with versioned private signature/seal images (owner only, never public, revoked versions never
// reused, issued documents keep the version they were issued with), the read-only document preview, and the VAT gate kept as it was.
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

// A synthetic PNG (generated, not a real person's signature): w x h, one colour per call so versions differ.
function png(w, h, shade) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = (x + y) % 7 ? 255 : shade;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const upload = (buf, type = "image/png") => ({ content_type: type, data_base64: buf.toString("base64") });

test("SYS-02 document identity and signatory", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => { const r = await req(m, p, b, s); assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const raw = async (p, s) => { const r = await fetch(`${require("../../server/config").config().origin}/api${p}`, { headers: { Cookie: s.cookie } }); return { status: r.status, type: r.headers.get("content-type"), cache: r.headers.get("cache-control"), body: Buffer.from(await r.arrayBuffer()) }; };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("di1"), other = await h.register("di2");
    const adminUser = await h.invite(owner, "admin", "di-admin"), dispatcher = await h.invite(owner, "dispatcher", "di-disp");
    const accountant = await h.invite(owner, "accountant", "di-acc"), technician = await h.invite(owner, "technician", "di-tech");
    const profile = (s = owner) => ok("GET", "/api/business-profile", undefined, s, 200);
    const finance = () => ok("GET", "/api/finance-settings", undefined, owner, 200);
    const customer = await ok("POST", "/api/customers", { name: "ลูกค้าเอกสาร", phone: "000-000-0002" }, owner);
    const quote = () => ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "ล้างแอร์", qty: 1, unit_satang: 50000 }] }, owner);
    const seller = async (id) => (await admin.query("SELECT seller FROM documents WHERE id=$1", [id])).rows[0].seller;
    // every signatory/image write names the finance version the owner's screen was loaded with
    const fv = async () => (await profile()).finance_version;
    const up = async (buf, type) => ({ ...upload(buf, type), version: await fv() });

    await t.test("identity saved once; saving document settings keeps it, saving the profile keeps document settings", async () => {
      const p = await profile();
      await ok("PUT", "/api/business-profile", { version: p.version, name: "ร้านเอกสารครบ", timezone: "Asia/Bangkok", legal_name: "บริษัท เอกสารครบ จำกัด", branch_code: "00002", tax_id: "1101700230708",
        address_line: "99/1 ถนนติวานนท์", province_code: "12", district_code: "1206", subdistrict_code: "120601", phone: "000-000-0001", email: "doc@example.test", public: { phone: true, email: false, address: false } }, owner, 200);
      const id1 = await profile();
      const f1 = await finance();
      assert.equal(f1.vat_registered, false, "a tax id alone never turns VAT on");
      // document-only save (what the finance page sends now): identity fields absent
      await ok("PUT", "/api/finance-settings", { version: f1.version, footer_note: "ขอบคุณที่ใช้บริการ", prefixes: { INVOICE: "IV" }, prices_include_vat: false, quote_follow_up_days: 5 }, owner, 200);
      const id2 = await profile();
      for (const k of ["legal_name", "tax_id", "branch_code", "phone", "email", "address_line", "province_code", "district_code", "subdistrict_code", "postcode", "printed_address"]) assert.equal(id2[k], id1[k], `finance save kept ${k}`);
      // profile-only save of one field (what the business tab sends): document settings, VAT approval and the other fields stay
      await ok("PUT", "/api/business-profile", { version: id2.version, phone: "000-000-0009" }, owner, 200);
      const id3 = await profile(), f3 = await finance();
      assert.equal(id3.phone, "000-000-0009");
      for (const k of ["name", "legal_name", "tax_id", "branch_code", "email", "printed_address", "district_code"]) assert.equal(id3[k], id2[k], `partial profile save kept ${k}`);
      assert.deepEqual(id3.public, id2.public, "public choices unchanged when not sent");
      assert.equal(f3.footer_note, "ขอบคุณที่ใช้บริการ"); assert.equal(f3.prefixes.INVOICE, "IV"); assert.equal(f3.prices_include_vat, false); assert.equal(f3.quote_follow_up_days, 5);
      assert.equal(f3.tax_documents_approved, false, "tax approval is never granted by a save");
      // an old client that still sends every field keeps working
      await ok("PUT", "/api/finance-settings", { legal_name: f3.legal_name, tax_id: f3.tax_id, branch_code: f3.branch_code, address: f3.address, phone: f3.phone, vat_registered: false, footer_note: "x", prices_include_vat: false, quote_follow_up_days: 5 }, owner, 200);
      assert.equal((await profile()).district_code, id3.district_code, "same printed address keeps the structured address");
    });

    await t.test("stale screens are refused; invalid tax id refused; VAT needs a complete profile and stays behind the approval gate", async () => {
      const f = await finance();
      assert.equal((await ok("PUT", "/api/finance-settings", { version: f.version - 1, footer_note: "stale" }, owner, 409)).error, "VERSION_CONFLICT");
      const p = await profile();
      assert.equal((await ok("PUT", "/api/business-profile", { version: p.version - 1, phone: "1" }, owner, 409)).error, "VERSION_CONFLICT");
      assert.equal((await ok("PUT", "/api/business-profile", { version: p.version, tax_id: "1234567890123" }, owner, 400)).error, "INVALID_TAX_ID");
      const blank = await h.register("di3");
      assert.equal((await ok("PUT", "/api/finance-settings", { vat_registered: true }, blank, 409)).error, "TAX_PROFILE_INCOMPLETE", "VAT needs name, address and tax id");
      const vat = await ok("PUT", "/api/finance-settings", { vat_registered: true }, owner, 200);
      assert.equal(vat.tax_documents_approved, false, "registering VAT does not approve tax documents");
      const tax = (await profile()).tax;
      assert.deepEqual([tax.vat_registered, tax.tax_ready, tax.tax_documents_approved], [true, true, false], "profile reports VAT on, data complete, tax documents still not approved");
      assert.equal((await profile(adminUser)).tax.tax_documents_approved, false);
      await ok("PUT", "/api/finance-settings", { vat_registered: false }, owner, 200);
      assert.equal((await profile()).tax.vat_registered, false);
    });

    let v1, v2;
    await t.test("signature upload: owner only, real PNG/JPEG within limits, never turns printing on by itself", async () => {
      for (const s of [adminUser, dispatcher, accountant, technician]) assert.equal((await req("POST", "/api/business-profile/images/signature", upload(png(120, 40, 0)), s)).status, 403);
      assert.equal((await ok("POST", "/api/business-profile/images/signature", { content_type: "image/svg+xml", data_base64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>x</script></svg>").toString("base64") }, owner, 400)).error, "UNSUPPORTED_IMAGE_TYPE");
      assert.equal((await ok("POST", "/api/business-profile/images/signature", { content_type: "image/png", data_base64: Buffer.alloc(530000, 1).toString("base64") }, owner, 400)).error, "IMAGE_SIZE_INVALID");
      assert.equal((await ok("POST", "/api/business-profile/images/signature", upload(png(2100, 20, 0)), owner, 400)).error, "IMAGE_DIMENSIONS_INVALID");
      assert.equal((await ok("POST", "/api/business-profile/images/signature", upload(png(120, 40, 0), "image/jpeg"), owner, 400)).error, "IMAGE_TYPE_MISMATCH");
      assert.equal((await ok("POST", "/api/business-profile/images/stamp", upload(png(120, 40, 0)), owner, 404)).error, "NOT_FOUND");
      assert.equal((await ok("POST", "/api/business-profile/images/signature", upload(png(120, 40, 0)), owner, 409)).error, "VERSION_CONFLICT", "a write without the screen's version is refused");
      const s = await ok("POST", "/api/business-profile/images/signature", await up(png(120, 40, 0)), owner);
      assert.equal(s.has_signature, true); assert.equal(s.sign_documents, false, "upload is not permission to sign");
      v1 = (await admin.query("SELECT signature_asset_id FROM finance_settings WHERE tenant_id=$1", [owner.tenant_id])).rows[0].signature_asset_id;
      const q = await quote();
      assert.equal((await seller(q.id)).signature_asset_id, null, "not printed until the owner allows it");
      assert.deepEqual((await seller(q.id)).signatory, { name: "", title: "" }, "unsigned signatory box");
    });

    await t.test("raw signature: owner only, never cached, not reachable from another tenant or a public route", async () => {
      const mine = await raw("/business-profile/images/signature", owner);
      assert.equal(mine.status, 200); assert.equal(mine.type, "image/png"); assert.equal(mine.cache, "no-store");
      for (const s of [adminUser, dispatcher, accountant, technician]) assert.equal((await raw("/business-profile/images/signature", s)).status, 403);
      assert.equal((await raw("/business-profile/images/signature", other)).status, 404, "another tenant only reaches its own (none)");
      assert.equal((await raw("/branding/logo", owner)).status, 404, "the logo route never serves the signature");
      const pub = await fetch(`${require("../../server/config").config().origin}/s/${owner.slug}/logo`);
      assert.notEqual(pub.status, 200, "no public image for this tenant");
      const otherDb = await h.tenantTx(other, (c) => c.query("SELECT count(*)::int n FROM tenant_assets WHERE id=$1", [v1]));
      assert.equal(otherDb.rows[0].n, 0, "cross-tenant row security");
      const disp = await h.tenantTx(dispatcher, (c) => c.query("SELECT count(*)::int n FROM tenant_assets WHERE kind='SIGNATURE'"));
      assert.equal(disp.rows[0].n, 0, "staff cannot read an image no readable document uses");
      await assert.rejects(h.tenantTx(adminUser, (c) => c.query("INSERT INTO tenant_assets(tenant_id,kind,mime,size_bytes,width,height,sha256,data,created_by) VALUES($1,'SIGNATURE','image/png',3,16,16,$2,'\\x010203',$3)", [owner.tenant_id, "a".repeat(64), adminUser.user_id])), /row-level security/, "only the owner adds signature rows");
      await assert.rejects(h.tenantTx(adminUser, (c) => c.query("UPDATE finance_settings SET signatory_name='x' WHERE tenant_id=$1", [owner.tenant_id])), /SIGNATORY_OWNER_ONLY/, "only the owner changes the signatory");
    });

    let qSigned;
    await t.test("signing: owner allows it explicitly; documents record the version, actor and time", async () => {
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { version: await fv(), sign_documents: true }, owner, 409)).error, "SIGNATORY_NAME_REQUIRED");
      assert.equal((await req("PUT", "/api/business-profile/signatory", { version: await fv(), name: "สมชาย ทดสอบ", sign_documents: true }, adminUser)).status, 403, "admin cannot authorise signing");
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { version: await fv(), name: "สมชาย ทดสอบ", title: "กรรมการผู้จัดการ", sign_documents: true }, owner, 409)).error, "SIGNATORY_CONSENT_REQUIRED", "permission is never given together with a change of the set");
      const named = await ok("PUT", "/api/business-profile/signatory", { version: await fv(), name: "สมชาย ทดสอบ", title: "กรรมการผู้จัดการ" }, owner, 200);
      assert.equal(named.sign_documents, false);
      const s = await ok("PUT", "/api/business-profile/signatory", { version: named.finance_version, sign_documents: true }, owner, 200);
      assert.equal(s.sign_documents, true);
      const consent = (await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='business.signatory_saved' ORDER BY created_at DESC LIMIT 1", [owner.tenant_id])).rows[0].detail.consent;
      assert.deepEqual(consent, { name: "สมชาย ทดสอบ", title: "กรรมการผู้จัดการ", signature_asset_id: v1, seal_asset_id: null }, "the audit names the exact set the permission covers");
      qSigned = await ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "ล้างแอร์", qty: 1, unit_satang: 50000 }] }, accountant);
      const sl = await seller(qSigned.id);
      assert.equal(sl.signature_asset_id, v1); assert.deepEqual(sl.signatory, { name: "สมชาย ทดสอบ", title: "กรรมการผู้จัดการ" });
      const ev = (await admin.query("SELECT actor_id,at,detail FROM document_events WHERE document_id=$1 AND action='quotation.issued'", [qSigned.id])).rows[0];
      assert.equal(ev.detail.signature_asset_id, v1); assert.equal(ev.actor_id, accountant.user_id); assert.ok(ev.at);
      const disp = await h.tenantTx(dispatcher, (c) => c.query("SELECT count(*)::int n FROM tenant_assets WHERE id=$1", [v1]));
      assert.equal(disp.rows[0].n, 1, "a reader of the signed document can render its signature");
      const pdf = await raw(`/documents/${qSigned.id}/pdf`, dispatcher);
      assert.equal(pdf.status, 200); assert.equal(pdf.type, "application/pdf");
    });

    await t.test("replace and remove: old documents keep their version; revoked versions are never reused; audit trail", async () => {
      const r = await ok("POST", "/api/business-profile/images/signature", await up(png(140, 50, 60)), owner);
      assert.equal(r.consent_reset, true, "the screen is told the permission was withdrawn");
      assert.equal(r.sign_documents, false, "a replaced signature must be allowed again");
      v2 = (await admin.query("SELECT signature_asset_id FROM finance_settings WHERE tenant_id=$1", [owner.tenant_id])).rows[0].signature_asset_id;
      assert.notEqual(v2, v1);
      assert.ok((await h.tenantTx(owner, (c) => c.query("SELECT revoked_at FROM tenant_assets WHERE id=$1", [v1]))).rows[0].revoked_at, "old version revoked, kept");
      assert.equal((await seller(qSigned.id)).signature_asset_id, v1, "issued document unchanged");
      assert.equal((await raw(`/documents/${qSigned.id}/pdf`, owner)).status, 200, "old document still renders with its revoked version");
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE finance_settings SET signature_asset_id=$2 WHERE tenant_id=$1", [owner.tenant_id, v1])), /SIGNATURE_VERSION_INVALID/, "a revoked version cannot become current again");
      await ok("PUT", "/api/business-profile/signatory", { version: await fv(), sign_documents: true }, owner, 200);
      assert.equal((await seller((await quote()).id)).signature_asset_id, v2);
      const del = await h.tenantTx(owner, (c) => c.query("DELETE FROM tenant_assets WHERE id=ANY($1)", [[v1, v2]]));
      assert.equal(del.rowCount, 0, "signature versions are never deleted");
      const gone = await ok("DELETE", "/api/business-profile/images/signature", { version: await fv() }, owner, 200);
      assert.equal(gone.has_signature, false); assert.equal(gone.sign_documents, false);
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { version: await fv(), sign_documents: true }, owner, 409)).error, "SIGNATURE_REQUIRED");
      assert.equal((await seller((await quote()).id)).signature_asset_id, null, "new documents are unsigned after removal");
      assert.equal((await raw("/business-profile/images/signature", owner)).status, 404);
      const actions = (await admin.query("SELECT action FROM audit_log WHERE tenant_id=$1 AND action LIKE 'business.s%'", [owner.tenant_id])).rows.map((x) => x.action);
      for (const a of ["business.signature_uploaded", "business.signatory_saved", "business.signature_removed"]) assert.ok(actions.includes(a), a);
      const detail = JSON.stringify((await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='business.signature_uploaded'", [owner.tenant_id])).rows);
      assert.ok(!detail.includes(png(120, 40, 0).toString("base64").slice(0, 40)), "no image data in the audit trail");
    });

    await t.test("seal: same rules; not printed without a current signature permission", async () => {
      assert.equal((await req("POST", "/api/business-profile/images/seal", upload(png(80, 80, 30)), adminUser)).status, 403);
      const s = await ok("POST", "/api/business-profile/images/seal", await up(png(80, 80, 30)), owner);
      assert.equal(s.has_seal, true);
      assert.equal((await seller((await quote()).id)).seal_asset_id, null, "no seal without a signature allowed to print");
      const disp = await h.tenantTx(dispatcher, (c) => c.query("SELECT count(*)::int n FROM tenant_assets WHERE kind='SEAL'"));
      assert.equal(disp.rows[0].n, 0);
    });

    await t.test("document preview: a marked PDF from saved data; no number, document or event is written", async () => {
      const count = async () => (await admin.query("SELECT (SELECT count(*) FROM documents WHERE tenant_id=$1)::int d,(SELECT count(*) FROM document_events WHERE tenant_id=$1)::int e,(SELECT COALESCE(sum(last_value),0) FROM document_sequences WHERE tenant_id=$1)::int s", [owner.tenant_id])).rows[0];
      const before = await count();
      for (const kind of ["QUOTATION", "INVOICE", "RECEIPT"]) {
        const r = await raw(`/document-preview?kind=${kind}`, owner);
        assert.equal(r.status, 200); assert.equal(r.type, "application/pdf"); assert.ok(r.body.subarray(0, 5).toString() === "%PDF-");
      }
      assert.equal((await raw("/document-preview", accountant)).status, 200);
      for (const s of [dispatcher, technician]) assert.equal((await raw("/document-preview", s)).status, 403);
      assert.deepEqual(await count(), before, "preview creates no accounting record");
    });

    await t.test("legacy documents without an image snapshot still render; storefront contact is not used as issuer data", async () => {
      // issued documents are immutable (database guard), so a pre-release snapshot is exercised directly: no signatory box, current logo rule
      const { documentImages } = require("../../server/finance");
      const legacy = { name: "ร้านเดิม", tax_id: "", branch_code: "00000", address: "ที่อยู่เดิม", phone: "", vat_registered: false };
      const images = await h.tenantTx(owner, (c) => documentImages(c, { tenant_id: owner.tenant_id }, legacy));
      assert.deepEqual(Object.keys(images), ["logo"], "legacy snapshot: no invented signatory or signature");
      const pdf = await require("../../server/pdf").renderDocumentPdf({ kind: "INVOICE", number: "INV-LEGACY", status: "ISSUED", issued_at: new Date().toISOString(), seller: legacy, buyer: { name: "x" },
        lines: [{ description: "x", qty: 1, unit_satang: 100, amount_satang: 100 }], subtotal_satang: 100, discount_satang: 0, adjustment_satang: 0, vat_satang: 0, total_satang: 100, vat_mode: "NONE", vat_rate_bp: 0, balance_satang: null }, images);
      assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      const fresh = await h.register("di4");
      await admin.query("INSERT INTO tenant_branding(tenant_id,display_name,contact_phone,address) VALUES($1,'ชื่อหน้าร้าน','000-999-9999','ที่อยู่หน้าร้าน')", [fresh.tenant_id]);
      const c2 = await ok("POST", "/api/customers", { name: "ลูกค้า", phone: "000-000-0003" }, fresh);
      const q2 = await ok("POST", "/api/quotations", { customer_id: c2.id, lines: [{ description: "x", qty: 1, unit_satang: 1000 }] }, fresh);
      const s2 = await seller(q2.id);
      assert.equal(s2.name, "Synthetic tenant di4", "issuer name falls back to the business name, not the storefront name");
      assert.equal(s2.phone, ""); assert.equal(s2.address, "", "public storefront contact is not copied into documents");
    });
    await t.test("logo: a document keeps the logo version it was issued with; replacing or resetting the logo keeps that version", async () => {
      const l1 = await ok("POST", "/api/branding/logo", upload(png(64, 64, 10)), owner);
      assert.equal(l1.has_logo, true);
      const q = await quote();
      const logo1 = (await seller(q.id)).logo_asset_id;
      assert.ok(logo1, "new documents name their logo version");
      await ok("POST", "/api/branding/logo", upload(png(64, 64, 200)), owner);
      const q2 = await quote();
      assert.notEqual((await seller(q2.id)).logo_asset_id, logo1, "new documents use the new logo");
      const kept = await h.tenantTx(owner, (c) => c.query("SELECT count(*)::int n FROM tenant_assets WHERE id=$1", [logo1]));
      assert.equal(kept.rows[0].n, 1, "the old logo version stays for the issued document");
      await ok("DELETE", "/api/branding", {}, owner, 200);
      const still = await h.tenantTx(owner, (c) => c.query("SELECT kind,count(*)::int n FROM tenant_assets GROUP BY kind ORDER BY kind"));
      assert.ok(still.rows.find((r) => r.kind === "LOGO")?.n >= 2, "printed logo versions survive a branding reset");
      assert.ok(still.rows.find((r) => r.kind === "SIGNATURE")?.n >= 2, "signature versions survive a branding reset");
      assert.equal((await raw(`/documents/${q.id}/pdf`, owner)).status, 200);
    });

    // ---------------- FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE ----------------
    await t.test("FIX 01 cross-editor: every issuer/signatory editor is refused on a stale finance version; concurrent saves never merge", async () => {
      const p0 = await profile(), f0 = await finance();
      assert.equal(p0.finance_version, f0.version, "one version for the issuer identity, shown to every editor");
      // editor A (finance tab) saves; every other editor still holds the screen loaded before it
      await ok("PUT", "/api/finance-settings", { version: f0.version, footer_note: "แก้จากแท็บการเงิน" }, owner, 200);
      const stale = { version: p0.version, finance_version: p0.finance_version };
      assert.equal((await ok("PUT", "/api/business-profile", { ...stale, legal_name: "ชื่อจากหน้าจอเก่า" }, owner, 409)).error, "VERSION_CONFLICT", "document identity editor");
      assert.equal((await ok("PUT", "/api/business-profile", { ...stale, phone: "000-000-0077" }, owner, 409)).error, "VERSION_CONFLICT", "business profile editor");
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { version: p0.finance_version, title: "x" }, owner, 409)).error, "VERSION_CONFLICT", "signatory editor");
      assert.equal((await ok("POST", "/api/business-profile/images/seal", { ...upload(png(80, 80, 90)), version: p0.finance_version }, owner, 409)).error, "VERSION_CONFLICT", "seal upload");
      assert.equal((await ok("DELETE", "/api/business-profile/images/seal", { version: p0.finance_version }, owner, 409)).error, "VERSION_CONFLICT", "seal removal");
      assert.equal((await ok("POST", "/api/business-profile/images/signature", { ...upload(png(80, 30, 90)), version: p0.finance_version }, owner, 409)).error, "VERSION_CONFLICT", "signature upload");
      assert.equal((await ok("DELETE", "/api/business-profile/images/signature", { version: p0.finance_version }, owner, 409)).error, "VERSION_CONFLICT", "signature removal");
      const p1 = await profile();
      for (const k of ["legal_name", "phone", "tax_id", "printed_address"]) assert.equal(p1[k], p0[k], `refused saves changed nothing (${k})`);
      assert.deepEqual(p1.signatory, p0.signatory, "refused signatory/image writes changed nothing");
      // the other direction: a signatory change makes finance and document screens stale
      await ok("PUT", "/api/business-profile/signatory", { version: p1.finance_version, title: "หุ้นส่วนผู้จัดการ" }, owner, 200);
      assert.equal((await ok("PUT", "/api/finance-settings", { version: p1.finance_version, footer_note: "stale" }, owner, 409)).error, "VERSION_CONFLICT");
      assert.equal((await ok("PUT", "/api/business-profile", { version: p1.version, finance_version: p1.finance_version, tax_id: "" }, owner, 409)).error, "VERSION_CONFLICT");
      // truly concurrent: three editors loaded the same versions and send at the same moment; exactly one wins, the others get 409
      for (let round = 0; round < 4; round++) {
        const p = await profile();
        const res = await Promise.all([
          req("PUT", "/api/business-profile", { version: p.version, finance_version: p.finance_version, legal_name: `ชื่อผู้ออกเอกสาร ${round}` }, owner),
          req("PUT", "/api/finance-settings", { version: p.finance_version, footer_note: `หมายเหตุ ${round}` }, owner),
          req("PUT", "/api/business-profile/signatory", { version: p.finance_version, title: `ตำแหน่ง ${round}` }, owner),
        ]);
        const statuses = res.map((r) => r.status);
        assert.equal(statuses.filter((x) => x === 200).length, 1, `round ${round}: exactly one editor saves (${statuses})`);
        assert.equal(statuses.filter((x) => x === 409).length, 2, `round ${round}: the others are told to reload (${statuses})`);
        const after = await profile(), fa = await finance(), won = statuses.indexOf(200);
        assert.equal(after.legal_name === `ชื่อผู้ออกเอกสาร ${round}`, won === 0, "issuer name only from the winner");
        assert.equal(fa.footer_note === `หมายเหตุ ${round}`, won === 1, "footer only from the winner");
        assert.equal(after.signatory.title === `ตำแหน่ง ${round}`, won === 2, "signatory only from the winner");
        assert.equal(after.finance_version, p.finance_version + 1, "one write per round");
        for (const k of ["tax_id", "printed_address", "phone", "email"]) assert.equal(after[k], p[k], `unedited ${k} never reset`);
      }
      // a business without an issuer row is shown version 0; the first save with 0 works, a second screen still holding 0 is refused
      const nb = await h.register("di5");
      const np = await profile(nb);
      assert.equal(np.finance_version, 0);
      await ok("PUT", "/api/business-profile/signatory", { version: 0, title: "เจ้าของ" }, nb, 200);
      assert.equal((await ok("PUT", "/api/business-profile", { version: np.version, finance_version: 0, legal_name: "ทับ" }, nb, 409)).error, "VERSION_CONFLICT");
      const nb2 = await h.register("di6"), np2 = await profile(nb2);
      await ok("PUT", "/api/business-profile", { version: np2.version, finance_version: np2.finance_version, legal_name: "ร้านใหม่ จำกัด" }, nb2, 200);
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { version: 0, title: "ทับ" }, nb2, 409)).error, "VERSION_CONFLICT");
      // first save of a business without an issuer row while another editor's first save is in flight (forced interleaving): the
      // finance save must not overwrite the other save's issuer name with defaults; it is refused because the row it saw (none) changed
      const nt = await h.register("di-first"), np0 = await profile(nt);
      assert.equal(np0.finance_version, 0);
      const inflight = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
      await inflight.connect();
      try {
        await inflight.query("BEGIN");
        await inflight.query("INSERT INTO finance_settings(tenant_id,legal_name,updated_by,version) VALUES($1,'ร้านบันทึกก่อน จำกัด',$2,2)", [nt.tenant_id, nt.user_id]);
        const pending = req("PUT", "/api/finance-settings", { version: 0, footer_note: "บันทึกจากหน้าจอการเงิน" }, nt);
        for (let i = 0; ; i++) { // wait until the request is blocked behind the in-flight row
          if ((await admin.query("SELECT count(*)::int n FROM pg_locks l JOIN pg_database d ON d.oid=l.database OR l.database IS NULL WHERE l.locktype='transactionid' AND NOT l.granted")).rows[0].n > 0) break;
          if (i > 400) assert.fail("finance save never waited for the in-flight first save");
          await new Promise((r) => setTimeout(r, 25));
        }
        await inflight.query("COMMIT");
        const res = await pending;
        assert.equal(res.status, 409, `the screen that saw no row is refused (${JSON.stringify(res.data)})`);
      } finally { await inflight.query("ROLLBACK").catch(() => {}); await inflight.end(); }
      const kept = (await req("GET", "/api/finance-settings", undefined, nt)).data;
      assert.equal(kept.legal_name, "ร้านบันทึกก่อน จำกัด", "the other editor's issuer name is not erased");
      assert.equal(kept.footer_note, "", "the refused save wrote nothing");
    });

    await t.test("FIX 02 consent: changing name, title, signature or seal withdraws the permission; the database refuses keeping it", async () => {
      await ok("POST", "/api/business-profile/images/signature", await up(png(150, 50, 20)), owner);
      const allow = async () => { const r = await ok("PUT", "/api/business-profile/signatory", { version: await fv(), sign_documents: true }, owner, 200); assert.equal(r.sign_documents, true); };
      const signedNow = async () => Boolean((await seller((await quote()).id)).signature_asset_id);
      await allow(); assert.equal(await signedNow(), true);
      let r = await ok("PUT", "/api/business-profile/signatory", { version: await fv(), name: "สมหญิง แทนที่" }, owner, 200);
      assert.deepEqual([r.sign_documents, r.consent_reset], [false, true], "a new signatory never borrows the previous person's signature");
      assert.equal(await signedNow(), false, "documents issued after the name change are unsigned until confirmed");
      await allow();
      r = await ok("PUT", "/api/business-profile/signatory", { version: await fv(), title: "ผู้รับมอบอำนาจ" }, owner, 200);
      assert.deepEqual([r.sign_documents, r.consent_reset], [false, true], "title change");
      await allow();
      r = await ok("POST", "/api/business-profile/images/seal", await up(png(80, 80, 120)), owner);
      assert.deepEqual([r.sign_documents, r.consent_reset], [false, true], "a new seal");
      assert.equal(await signedNow(), false);
      await allow();
      assert.ok((await seller((await quote()).id)).seal_asset_id, "the confirmed set prints the seal");
      r = await ok("DELETE", "/api/business-profile/images/seal", { version: await fv() }, owner, 200);
      assert.deepEqual([r.sign_documents, r.consent_reset], [false, true], "seal removed");
      await allow();
      r = await ok("PUT", "/api/business-profile/signatory", { version: await fv(), name: "สมหญิง แทนที่", title: "ผู้รับมอบอำนาจ" }, owner, 200);
      assert.deepEqual([r.sign_documents, r.consent_reset], [true, false], "re-saving identical values keeps the permission");
      // the permission confirms only the set the owner saw: a change made in between makes that confirmation stale
      const seen = await fv();
      await ok("PUT", "/api/business-profile/signatory", { version: seen, sign_documents: false }, owner, 200);
      await ok("PUT", "/api/business-profile/signatory", { version: seen + 1, name: "ชื่อจากอีกแท็บ" }, owner, 200);
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { version: seen + 1, sign_documents: true }, owner, 409)).error, "VERSION_CONFLICT", "consent from the older screen is refused");
      await ok("PUT", "/api/business-profile/signatory", { version: await fv(), name: "สมหญิง แทนที่" }, owner, 200);
      await allow();
      // defence in depth: the database refuses any write that changes the set but keeps the permission
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE finance_settings SET signatory_name='ไม่ผ่านการยืนยัน' WHERE tenant_id=$1", [owner.tenant_id])), /SIGNATORY_CONSENT_REQUIRED/);
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE finance_settings SET signatory_title='อื่น' WHERE tenant_id=$1", [owner.tenant_id])), /SIGNATORY_CONSENT_REQUIRED/);
      const trail = (await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action LIKE 'business.s%'", [owner.tenant_id])).rows.map((x) => x.detail);
      assert.ok(trail.some((d) => d.consent_reset === true) && trail.some((d) => d.sign_documents_reset === true), "withdrawals are in the audit trail");
    });

    await t.test("FIX 02 issue vs revocation: one lock orders them; after a revocation commits no new document prints the revoked version", async () => {
      const key = `document-identity:${owner.tenant_id}`;
      const holder = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
      await holder.connect();
      const waiting = async (n) => {
        for (let i = 0; i < 400; i++) {
          if ((await admin.query("SELECT count(*)::int n FROM pg_locks l JOIN pg_database d ON d.oid=l.database WHERE d.datname=current_database() AND l.locktype='advisory' AND NOT l.granted")).rows[0].n >= n) return;
          await new Promise((res) => setTimeout(res, 25));
        }
        assert.fail(`expected ${n} waiting requests`);
      };
      const hold = async () => { await holder.query("BEGIN"); await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]); };
      const current = async () => (await admin.query("SELECT signature_asset_id FROM finance_settings WHERE tenant_id=$1", [owner.tenant_id])).rows[0].signature_asset_id;
      try {
        // 1) the revocation is queued first: the document queued behind it reads the committed revocation
        const v = await current(); assert.ok(v);
        const ver = await fv();
        await hold();
        const revoke = req("DELETE", "/api/business-profile/images/signature", { version: ver }, owner);
        await waiting(1);
        const late = quote();
        await waiting(2);
        await holder.query("COMMIT");
        assert.equal((await revoke).status, 200);
        assert.equal((await seller((await late).id)).signature_asset_id, null, "issued after the revocation committed: never the revoked version");
        // 2) the document is queued first: it is issued before the revocation and keeps the version it printed
        await ok("POST", "/api/business-profile/images/signature", await up(png(150, 50, 70)), owner);
        await allowAgain();
        const v2b = await current(), ver2 = await fv();
        await hold();
        const early = quote();
        await waiting(1);
        const revoke2 = req("DELETE", "/api/business-profile/images/signature", { version: ver2 }, owner);
        await waiting(2);
        await holder.query("COMMIT");
        const d2 = await early;
        assert.equal((await revoke2).status, 200);
        assert.equal((await seller(d2.id)).signature_asset_id, v2b, "issued before the revocation: snapshot keeps that version");
        assert.ok((await admin.query("SELECT revoked_at FROM tenant_assets WHERE id=$1", [v2b])).rows[0].revoked_at, "and the version is now revoked");
        assert.equal((await seller((await quote()).id)).signature_asset_id, null, "the next document is unsigned");
        assert.equal((await raw(`/documents/${d2.id}/pdf`, owner)).status, 200, "the earlier document still renders its version");
        // FIX 03: the print view is the same authorised PDF: other tenants and roles without document access get nothing
        const print = await raw(`/documents/${d2.id}/pdf?view=print`, owner);
        assert.equal(print.status, 200); assert.equal(print.type, "application/pdf"); assert.equal(print.cache, "no-store");
        assert.equal((await raw(`/documents/${d2.id}/pdf?view=print`, other)).status, 404, "another tenant cannot print it");
        assert.equal((await raw(`/documents/${d2.id}/pdf?view=print`, technician)).status, 403, "a technician cannot print finance documents");
        const printed = (await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='document.downloaded' AND entity_id=$2", [owner.tenant_id, d2.id])).rows.map((x) => x.detail.purpose);
        assert.ok(printed.includes("print"), "printing is audited");
      } finally {
        await holder.query("ROLLBACK").catch(() => {});
        await holder.end();
      }
      async function allowAgain() { await ok("PUT", "/api/business-profile/signatory", { version: await fv(), sign_documents: true }, owner, 200); }
    });

    await t.test("FIX 04 a logo version printed on a document is kept whatever the deleting role may read", async () => {
      const logoRef = (await admin.query("SELECT seller->>'logo_asset_id' id FROM documents WHERE tenant_id=$1 AND seller->>'logo_asset_id' IS NOT NULL LIMIT 1", [owner.tenant_id])).rows[0].id;
      const tech = await h.tenantTx(technician, (c) => c.query("SELECT (SELECT count(*) FROM documents)::int docs, public.asset_on_issued_document($1,$2) printed", [owner.tenant_id, logoRef]));
      assert.deepEqual(tech.rows[0], { docs: 0, printed: true }, "the guard sees every document of the tenant, even for a role that reads none");
      const foreign = await h.tenantTx(other, (c) => c.query("SELECT public.asset_on_issued_document($1,$2) printed", [owner.tenant_id, logoRef]));
      assert.equal(foreign.rows[0].printed, false, "another tenant learns nothing through the guard");
      assert.equal((await h.tenantTx(owner, (c) => c.query("DELETE FROM tenant_assets WHERE id=$1", [logoRef]))).rowCount, 0, "the printed logo version is not deleted");
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenant_assets WHERE id=$1", [logoRef])).rows[0].n, 1);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
