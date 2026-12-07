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
      const s = await ok("POST", "/api/business-profile/images/signature", upload(png(120, 40, 0)), owner);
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
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { sign_documents: true }, owner, 409)).error, "SIGNATORY_NAME_REQUIRED");
      assert.equal((await req("PUT", "/api/business-profile/signatory", { name: "สมชาย ทดสอบ", sign_documents: true }, adminUser)).status, 403, "admin cannot authorise signing");
      const s = await ok("PUT", "/api/business-profile/signatory", { name: "สมชาย ทดสอบ", title: "กรรมการผู้จัดการ", sign_documents: true }, owner, 200);
      assert.equal(s.sign_documents, true);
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
      const r = await ok("POST", "/api/business-profile/images/signature", upload(png(140, 50, 60)), owner);
      assert.equal(r.sign_documents, false, "a replaced signature must be allowed again");
      v2 = (await admin.query("SELECT signature_asset_id FROM finance_settings WHERE tenant_id=$1", [owner.tenant_id])).rows[0].signature_asset_id;
      assert.notEqual(v2, v1);
      assert.ok((await h.tenantTx(owner, (c) => c.query("SELECT revoked_at FROM tenant_assets WHERE id=$1", [v1]))).rows[0].revoked_at, "old version revoked, kept");
      assert.equal((await seller(qSigned.id)).signature_asset_id, v1, "issued document unchanged");
      assert.equal((await raw(`/documents/${qSigned.id}/pdf`, owner)).status, 200, "old document still renders with its revoked version");
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE finance_settings SET signature_asset_id=$2 WHERE tenant_id=$1", [owner.tenant_id, v1])), /SIGNATURE_VERSION_INVALID/, "a revoked version cannot become current again");
      await ok("PUT", "/api/business-profile/signatory", { sign_documents: true }, owner, 200);
      assert.equal((await seller((await quote()).id)).signature_asset_id, v2);
      const del = await h.tenantTx(owner, (c) => c.query("DELETE FROM tenant_assets WHERE id=ANY($1)", [[v1, v2]]));
      assert.equal(del.rowCount, 0, "signature versions are never deleted");
      const gone = await ok("DELETE", "/api/business-profile/images/signature", {}, owner, 200);
      assert.equal(gone.has_signature, false); assert.equal(gone.sign_documents, false);
      assert.equal((await ok("PUT", "/api/business-profile/signatory", { sign_documents: true }, owner, 409)).error, "SIGNATURE_REQUIRED");
      assert.equal((await seller((await quote()).id)).signature_asset_id, null, "new documents are unsigned after removal");
      assert.equal((await raw("/business-profile/images/signature", owner)).status, 404);
      const actions = (await admin.query("SELECT action FROM audit_log WHERE tenant_id=$1 AND action LIKE 'business.s%'", [owner.tenant_id])).rows.map((x) => x.action);
      for (const a of ["business.signature_uploaded", "business.signatory_saved", "business.signature_removed"]) assert.ok(actions.includes(a), a);
      const detail = JSON.stringify((await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='business.signature_uploaded'", [owner.tenant_id])).rows);
      assert.ok(!detail.includes(png(120, 40, 0).toString("base64").slice(0, 40)), "no image data in the audit trail");
    });

    await t.test("seal: same rules; not printed without a current signature permission", async () => {
      assert.equal((await req("POST", "/api/business-profile/images/seal", upload(png(80, 80, 30)), adminUser)).status, 403);
      const s = await ok("POST", "/api/business-profile/images/seal", upload(png(80, 80, 30)), owner);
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
  } finally {
    await admin.end();
    await h.close();
  }
});
