"use strict";
// Server-side PDF rendering of finance documents with embedded Noto Sans Thai (SIL OFL, @fontsource/noto-sans-thai).
// Thai needs word-aware wrapping (no spaces between words), so lines are broken with Intl.Segmenter and drawn run by run
// (Thai script uses the Thai font file, everything else the Latin file). Multi-page tables repeat their header.
const path = require("node:path");
const PDFDocument = require("pdfkit");

const FONT_DIR = path.join(path.dirname(require.resolve("@fontsource/noto-sans-thai/package.json")), "files");
const FILES = { th: "noto-sans-thai-thai-400-normal.woff", thb: "noto-sans-thai-thai-700-normal.woff", la: "noto-sans-thai-latin-400-normal.woff", lab: "noto-sans-thai-latin-700-normal.woff" };
const THAI = /[฀-๿]/;
const segmenter = new Intl.Segmenter("th", { granularity: "word" });
const KIND = { QUOTATION: "ใบเสนอราคา", INVOICE: "ใบแจ้งหนี้", TAX_INVOICE: "ใบกำกับภาษี", RECEIPT: "ใบเสร็จรับเงิน", CREDIT_NOTE: "ใบลดหนี้" };
const STATUS = { APPROVED: "อนุมัติแล้ว", REJECTED: "ปฏิเสธ", SUPERSEDED: "ถูกแทนที่", VOID: "ยกเลิก" };
const baht = (satang) => new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(satang / 100);
const dateTh = (v, tz = "Asia/Bangkok") => new Intl.DateTimeFormat("th-TH", { timeZone: tz, dateStyle: "medium" }).format(new Date(v));
// DATE columns arrive as Date objects at local midnight (pg) or as "YYYY-MM-DD" text; format without shifting the calendar day.
const dayTh = (d) => {
  if (!d) return "-";
  const iso = d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : String(d).slice(0, 10);
  return dateTh(iso + "T12:00:00Z", "UTC");
};

function register(doc) {
  for (const [name, file] of Object.entries(FILES)) doc.registerFont(name, path.join(FONT_DIR, file));
}
function splitRuns(text) {
  const runs = [];
  for (const ch of String(text)) {
    const thai = THAI.test(ch);
    const last = runs[runs.length - 1];
    if (last && (last.thai === thai || /^\s$/.test(ch))) last.text += ch;
    else runs.push({ text: ch, thai });
  }
  return runs;
}
const fontFor = (thai, bold) => (thai ? (bold ? "thb" : "th") : bold ? "lab" : "la");
function width(doc, text, size, bold) {
  let w = 0;
  for (const r of splitRuns(text)) w += doc.font(fontFor(r.thai, bold)).fontSize(size).widthOfString(r.text);
  return w;
}
function wrap(doc, text, maxWidth, size, bold) {
  const lines = [];
  for (const paragraph of String(text ?? "").split(/\r?\n/)) {
    let line = "";
    for (const { segment } of segmenter.segment(paragraph)) {
      const candidate = line + segment;
      if (line && width(doc, candidate.trimEnd(), size, bold) > maxWidth) {
        lines.push(line.trimEnd());
        line = segment.trimStart();
      } else line = candidate;
    }
    // A single unbreakable token wider than the column is cut by characters so it can never run off the page.
    while (width(doc, line, size, bold) > maxWidth && line.length > 1) {
      let n = line.length;
      while (n > 1 && width(doc, line.slice(0, n), size, bold) > maxWidth) n--;
      lines.push(line.slice(0, n));
      line = line.slice(n);
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
// Draws one line (already wrapped) at x,y; align "right" treats x as the right edge. Returns the line height.
function line(doc, text, x, y, { size = 10, bold = false, color = "#14243B", align = "left" } = {}) {
  const w = width(doc, text, size, bold);
  let cx = align === "right" ? x - w : x;
  doc.fillColor(color);
  for (const r of splitRuns(text)) {
    doc.font(fontFor(r.thai, bold)).fontSize(size).text(r.text, cx, y, { lineBreak: false });
    cx += doc.widthOfString(r.text);
  }
  return size * 1.45;
}
function block(doc, text, x, y, maxWidth, opts = {}) {
  let cy = y;
  for (const l of wrap(doc, text, maxWidth, opts.size || 10, opts.bold)) cy += line(doc, l, opts.align === "right" ? x + maxWidth : x, cy, opts);
  return cy;
}
const colorOf = (hex) => (/^#[0-9A-Fa-f]{6}$/.test(hex || "") ? hex : "#06234D");

// d: document as returned by GET /api/documents/:id (with payments, credit_notes), options: { logo: Buffer|null, relatedNumber }
// options.signatory (documents issued from FINDFIX-SYS02-FOUNDER-PX-V2 on): a signatory box at the end. options.signature/seal: the image
// VERSIONS named in the document snapshot (never the current ones). options.sample: a preview, marked on every page, never signed.
function renderDocumentPdf(d, { logo = null, relatedNumber = null, signatory = null, signature = null, seal = null, sample = false, signatureNote = "" } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margins: { top: 40, left: 40, right: 40, bottom: 10 }, bufferPages: true, info: { Title: `${KIND[d.kind]} ${d.number}`, Author: d.seller?.name || "FindFix", Creator: "FindFix", Producer: "FindFix", CreationDate: new Date(d.issued_at) } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try {
      register(doc);
      const accent = colorOf(d.seller?.accent_color || d.accent_color), L = 40, R = 555, W = R - L, BOTTOM = 842 - 60;
      const cols = { desc: L, qty: L + 290, unit: L + 385, amount: R };
      const seller = d.seller || {}, buyer = d.buyer || {};
      let y = 40;
      let textX = L;
      if (logo) {
        try { doc.image(logo, L, y, { fit: [70, 56] }); textX = L + 82; } catch { /* unreadable logo: fall back to text-only header */ }
      }
      const nameBottom = block(doc, seller.name || "", textX, y, 280, { size: 15, bold: true, color: accent });
      const info = [seller.tax_id ? `เลขประจำตัวผู้เสียภาษี ${seller.tax_id} (สาขา ${seller.branch_code || "00000"})` : "", seller.address || "", seller.phone ? `โทร ${seller.phone}` : ""].filter(Boolean).join("\n");
      const hy = block(doc, info, textX, nameBottom + 2, 280, { size: 9, color: "#52627A" });
      let ty = 40;
      ty += line(doc, KIND[d.kind], R, ty, { size: 20, bold: true, color: accent, align: "right" }) + 2;
      ty += line(doc, `เลขที่ ${d.number}`, R, ty, { align: "right" });
      ty += line(doc, `วันที่ ${dateTh(d.issued_at)}`, R, ty, { align: "right" });
      if (STATUS[d.status]) ty += line(doc, STATUS[d.status], R, ty, { bold: true, color: "#B42318", align: "right" });
      y = Math.max(hy, ty, 40 + 60) + 8;
      doc.moveTo(L, y).lineTo(R, y).lineWidth(2).strokeColor(accent).stroke();
      y += 10;
      y = block(doc, `ลูกค้า: ${buyer.name || ""} ${buyer.phone || ""}`.trim(), L, y, W, { size: 10, bold: false });
      if (relatedNumber) y = block(doc, `อ้างอิงเอกสาร: ${relatedNumber}`, L, y, W, { size: 9, color: "#52627A" });
      if (d.credit_reason) y = block(doc, `เหตุผล: ${d.credit_reason}`, L, y, W, { size: 9, color: "#52627A" });
      y += 8;
      const tableHeader = () => {
        doc.rect(L, y - 3, W, 20).fill("#F5F7FA");
        line(doc, "รายการ", cols.desc + 4, y, { size: 9, bold: true });
        line(doc, "จำนวน", cols.qty + 50, y, { size: 9, bold: true, align: "right" });
        line(doc, "ราคาต่อหน่วย", cols.unit + 80, y, { size: 9, bold: true, align: "right" });
        line(doc, "จำนวนเงิน", cols.amount - 4, y, { size: 9, bold: true, align: "right" });
        y += 22;
      };
      tableHeader();
      for (const l of d.lines) {
        const parts = wrap(doc, l.description, 275, 10, false);
        const h = Math.max(parts.length * 14.5, 16) + 6;
        if (y + h > BOTTOM - 40) { doc.addPage(); y = 40; tableHeader(); }
        let ly = y;
        for (const p of parts) ly += line(doc, p, cols.desc + 4, ly, { size: 10 });
        line(doc, String(l.qty), cols.qty + 50, y, { align: "right" });
        line(doc, baht(l.unit_satang), cols.unit + 80, y, { align: "right" });
        line(doc, baht(l.amount_satang), cols.amount - 4, y, { align: "right" });
        y += h;
        doc.moveTo(L, y - 3).lineTo(R, y - 3).lineWidth(0.4).strokeColor("#D9E1EB").stroke();
      }
      const totals = [["รวมเป็นเงิน", baht(d.subtotal_satang)]];
      if (d.discount_satang) totals.push([`ส่วนลด (${d.discount_reason})`, "-" + baht(d.discount_satang)]);
      if (d.adjustment_satang) totals.push(["เพิ่มเติมตามใบเสนอราคาที่อนุมัติ", baht(d.adjustment_satang)]);
      if (d.vat_mode === "INCLUSIVE") totals.push([`ภาษีมูลค่าเพิ่ม ${d.vat_rate_bp / 100}% (รวมอยู่ในราคา)`, baht(d.vat_satang)]);
      if (d.vat_mode === "EXCLUSIVE") totals.push([`ภาษีมูลค่าเพิ่ม ${d.vat_rate_bp / 100}% (บวกเพิ่ม)`, baht(d.vat_satang)]);
      const extra = [];
      if (d.balance_satang !== null && d.balance_satang !== undefined) {
        if (d.credited_satang) extra.push(["หักใบลดหนี้", "-" + baht(d.credited_satang)]);
        extra.push(["ชำระแล้ว", baht(d.paid_satang)], ["คงค้างชำระ", baht(d.balance_satang)]);
      }
      if (y + (totals.length + extra.length + 2) * 18 > BOTTOM) { doc.addPage(); y = 40; }
      y += 8;
      for (const [k, v] of totals) { line(doc, k, R - 130, y, { size: 10, align: "right" }); line(doc, v, R - 4, y, { size: 10, align: "right" }); y += 17; }
      doc.moveTo(R - 260, y - 2).lineTo(R, y - 2).lineWidth(1.5).strokeColor(accent).stroke();
      line(doc, "จำนวนเงินรวมทั้งสิ้น", R - 130, y + 2, { size: 11, bold: true, align: "right" });
      line(doc, baht(d.total_satang), R - 4, y + 2, { size: 11, bold: true, align: "right" });
      y += 24;
      for (const [k, v] of extra) { line(doc, k, R - 130, y, { size: 10, align: "right" }); line(doc, v, R - 4, y, { size: 10, align: "right" }); y += 17; }
      y += 6;
      const notes = [d.valid_until ? `ใช้ได้ถึง ${dayTh(d.valid_until)}` : "", d.due_date ? `ครบกำหนดชำระ ${dayTh(d.due_date)}` : "", d.notes || "", seller.footer_note || ""].filter(Boolean).join("\n");
      if (notes) {
        const need = wrap(doc, notes, W, 9, false).length * 13;
        if (y + need > BOTTOM) { doc.addPage(); y = 40; }
        y = block(doc, notes, L, y, W, { size: 9, color: "#52627A" });
      }
      if (signatory) {
        // Signatory box on the right: the printed signature only when the snapshot carries one; otherwise an empty line to sign on paper.
        const BW = 200, BH = 110, bx = R - BW;
        if (y + BH + 12 > BOTTOM) { doc.addPage(); y = 40; }
        y += 12;
        if (seal) { try { doc.image(seal, bx - 92, y + 6, { fit: [80, 80] }); } catch { /* unreadable image: box stays */ } }
        if (signature) { try { doc.image(signature, bx + 20, y, { fit: [BW - 40, 56], align: "center", valign: "bottom" }); } catch { /* unreadable image */ } }
        else if (signatureNote) block(doc, signatureNote, bx, y + 18, BW, { size: 8, color: "#8A6D00" });
        doc.moveTo(bx + 10, y + 62).lineTo(R - 10, y + 62).lineWidth(0.8).strokeColor("#9AA8BA").stroke();
        let sy = y + 66;
        sy = block(doc, signatory.name ? `(${signatory.name})` : "(                                        )", bx, sy, BW, { size: 9 , color: "#14243B" });
        block(doc, signatory.title || "ผู้มีอำนาจลงนาม", bx, sy, BW, { size: 8, color: "#52627A" });
        y += BH;
      }
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        line(doc, `${KIND[d.kind]} ${d.number}`, L, 842 - 36, { size: 8, color: "#52627A" });
        line(doc, `หน้า ${i + 1}/${range.count}`, R, 842 - 36, { size: 8, color: "#52627A", align: "right" });
        if (sample) {
          line(doc, "ตัวอย่างเอกสาร · ไม่ใช่เอกสารที่ออกจริง · ไม่มีเลขที่เอกสารและไม่มีผลทางบัญชี", L, 842 - 50, { size: 8, bold: true, color: "#B42318" });
          doc.save().rotate(-30, { origin: [297, 421] }).fillOpacity(0.08);
          line(doc, "ตัวอย่าง", 297 - width(doc, "ตัวอย่าง", 110, true) / 2, 360, { size: 110, bold: true, color: "#B42318" });
          doc.restore();
        }
      }
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}
module.exports = { renderDocumentPdf, wrap, width };
