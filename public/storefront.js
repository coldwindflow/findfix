import { accessState } from "./access-state.js";
import { el, button, card, empty, toast, check, field, area, table } from "./ui.js";
import { api } from "./api.js";
import { tabs } from "./kit.js";

const send = (path, method, body) => api(path, { method, body });
const toBase64 = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1]); r.onerror = () => reject(new Error("อ่านไฟล์ไม่สำเร็จ")); r.readAsDataURL(file); });

async function brandingCard(refresh) {
  const b = await api("/branding");
  const name = field("ชื่อที่แสดง", "display_name", { value: b.display_name, required: false }), color = el("input", { type: "color", value: b.accent_color || "#06234D", "aria-label": "สีหลักของกิจการ" });
  const phone = field("โทรศัพท์", "contact_phone", { value: b.contact_phone, required: false }), mail = field("อีเมลติดต่อ", "contact_email", { value: b.contact_email, required: false });
  const address = field("ที่อยู่", "address", { value: b.address, required: false }), tagline = field("คำโปรย", "tagline", { value: b.tagline, required: false });
  const preview = el("div", { class: "brand-preview", "data-brand-preview": "" }, el("strong", { class: "preview-name" }, b.display_name || "ชื่อกิจการของคุณ"), el("span", { class: "hint" }, "ตัวอย่างสีหลัก"));
  const sample = el("button", { type: "button", class: "btn primary", tabindex: -1 }, "ปุ่มตัวอย่าง");
  const paint = () => { sample.style.setProperty("background", color.value); sample.style.setProperty("border-color", color.value); preview.querySelector(".preview-name").textContent = name.querySelector("input").value || "ชื่อกิจการของคุณ"; };
  color.oninput = paint; name.querySelector("input").oninput = paint;
  preview.append(sample);
  const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", "aria-label": "เลือกไฟล์โลโก้", "data-logo-input": "", "data-no-dirty": "" }); // a chosen file is sent with its own upload button: not a text draft
  const err = el("p", { class: "error", role: "alert" });
  const logoBox = el("div", { class: "brand-preview" });
  if (b.has_logo) {
    const r = await fetch("/api/branding/logo", { credentials: "same-origin" });
    if (r.ok) logoBox.append(el("img", { alt: "โลโก้ปัจจุบัน", src: URL.createObjectURL(await r.blob()) }));
  }
  logoBox.append(el("span", { class: "hint" }, b.has_logo ? "โลโก้ปัจจุบัน" : "ยังไม่มีโลโก้ (ใช้โลโก้ FindFix ของแพลตฟอร์ม)"));
  file.onchange = () => {
    const f = file.files[0];
    if (!f) return;
    logoBox.replaceChildren(el("img", { alt: "ตัวอย่างโลโก้ใหม่", src: URL.createObjectURL(f) }), el("span", { class: "hint" }, `ตัวอย่าง: ${f.name} (${Math.round(f.size / 1024)} KB) — ยังไม่ได้บันทึก`));
  };
  return card("แบรนด์ของกิจการ", el("div", { class: "stack" },
    el("p", { class: "hint" }, "ใช้กับเอกสาร PDF หน้าร้านออนไลน์ และพอร์ทัลลูกค้า โลโก้ FindFix ของแพลตฟอร์มไม่ถูกแทนที่"),
    name, el("label", { class: "field" }, "สีหลัก", color), phone, mail, address, tagline, preview, err,
    button("บันทึกแบรนด์", async () => {
      err.textContent = "";
      try { await send("/branding", "PUT", { display_name: name.querySelector("input").value, accent_color: color.value, contact_phone: phone.querySelector("input").value, contact_email: mail.querySelector("input").value, address: address.querySelector("input").value, tagline: tagline.querySelector("input").value }); toast("บันทึกแบรนด์แล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh(); } catch (e) { err.textContent = e.message; }
    }, "primary"),
    el("h3", {}, "โลโก้"), logoBox, el("label", { class: "field" }, "ไฟล์โลโก้ (PNG, JPEG หรือ WebP ไม่เกิน 512 KB)", file),
    button("อัปโหลดโลโก้", async () => {
      err.textContent = "";
      const f = file.files[0];
      if (!f) { err.textContent = "กรุณาเลือกไฟล์โลโก้"; return; }
      try { await send("/branding/logo", "POST", { content_type: f.type, data_base64: await toBase64(f) }); toast("อัปโหลดโลโก้แล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh(); } catch (e) { err.textContent = e.message; }
    }, "small"),
    button("รีเซ็ตเป็นค่าเริ่มต้น", async () => {
      if (!confirm("ลบสี ข้อความ และโลโก้ของกิจการ แล้วกลับไปใช้รูปแบบเริ่มต้นของแพลตฟอร์ม?")) return;
      try { await send("/branding", "DELETE", {}); toast("รีเซ็ตแบรนด์แล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh(); } catch (e) { err.textContent = e.message; }
    }, "ghost small")));
}
async function storefrontCard(refresh) {
  const [s, services] = await Promise.all([api("/storefront/settings"), api("/storefront/services")]);
  const on = check("เปิดหน้าร้านออนไลน์", "enabled", s.enabled), signup = check("ให้ลูกค้าสมัครสมาชิกและจองเอง", "signup_enabled", s.signup_enabled), prices = check("แสดงราคาเริ่มต้นของบริการ", "show_prices", s.show_prices);
  const headline = field("หัวข้อหลัก", "headline", { value: s.headline, required: false }), description = area("คำอธิบายร้าน", "description", s.description);
  description.querySelector("textarea").required = false;
  const title = field("ชื่อหน้า (SEO, ไม่เกิน 70 ตัวอักษร)", "meta_title", { value: s.meta_title, required: false, maxlength: 70 }), meta = field("คำอธิบายหน้า (SEO, ไม่เกิน 170 ตัวอักษร)", "meta_description", { value: s.meta_description, required: false, maxlength: 170 });
  const err = el("p", { class: "error", role: "alert" });
  const link = el("input", { readonly: true, value: s.url, "aria-label": "ลิงก์หน้าร้าน", class: "tracking-url" });
  const rows = services.map((v) => {
    const vis = check(`แสดง ${v.name}`, "visible", v.visible), desc = field("คำอธิบายบริการ", "svc_desc", { value: v.description, required: false, maxlength: 1000 });
    return el("div", { class: "card stack", "data-store-service": v.id }, vis, desc, button("บันทึกบริการ", async () => { try { await send(`/storefront/services/${v.id}`, "PUT", { visible: vis.querySelector("input").checked, description: desc.querySelector("input").value, sort_order: 0 }); toast("บันทึกบริการแล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); } catch (e) { err.textContent = e.message; } }, "small"));
  });
  return card("จัดการหน้าร้าน", el("div", { class: "stack" },
    el("p", { role: "status" }, s.public_available ? "หน้าร้านเปิดอยู่" : s.enabled ? "หน้าร้านยังเปิดให้ลูกค้าดูไม่ได้ ตรวจสอบสิทธิ์แพ็กเกจและสถานะกิจการ" : "หน้าร้านปิดอยู่ ลูกค้าจะยังเปิดลิงก์นี้ไม่ได้"),
    s.public_available ? el("a", { class: "btn small", href: s.url, target: "_blank", rel: "noopener noreferrer" }, "ดูมุมมองลูกค้า") : el("p", { class: "hint" }, "ตรวจรายละเอียดและบริการด้านล่าง เมื่อต้องการเผยแพร่ ให้เปิดหน้าร้านแล้วกดบันทึก"),
    el("p", { class: "hint" }, "ลูกค้าเห็นเฉพาะชื่อ รายละเอียด ราคา เวลาทำการ พื้นที่ให้บริการ และข้อมูลติดต่อที่คุณเปิดเผย การจองทั้งหมดผ่านตารางงานจริงและเป็นการจองกับร้านโดยตรง"),
    on, signup, prices, headline, description, title, meta, err,
    button("บันทึกหน้าร้าน", async () => { err.textContent = ""; try { await send("/storefront/settings", "PUT", { enabled: on.querySelector("input").checked, signup_enabled: signup.querySelector("input").checked, show_prices: prices.querySelector("input").checked, headline: headline.querySelector("input").value, description: description.querySelector("textarea").value, meta_title: title.querySelector("input").value, meta_description: meta.querySelector("input").value }); toast("บันทึกหน้าร้านแล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh(); } catch (e) { err.textContent = e.message; } }, "primary"),
    el("label", { class: "field" }, "ลิงก์หน้าร้านของคุณ", link),
    s.public_available ? button("คัดลอกลิงก์หน้าร้าน", async () => { try { await navigator.clipboard.writeText(s.url); toast("คัดลอกลิงก์แล้ว"); } catch { link.select(); toast("เลือกลิงก์แล้ว กด Ctrl+C"); } }, "small") : null,
    el("h3", {}, "บริการที่แสดงบนหน้าร้าน"), services.length ? el("div", { class: "stack" }, rows) : empty("ยังไม่มีบริการ", "เพิ่มบริการในหน้า บริการและราคา")));
}
async function domainCard(refresh) {
  const d = await api("/storefront/domain");
  const input = field("ชื่อโดเมนที่ต้องการใช้ (เช่น shop.example.com)", "domain", { required: false });
  const err = el("p", { class: "error", role: "alert" });
  return card("โดเมนของกิจการ (เตรียมระบบเท่านั้น)", el("div", { class: "stack" },
    el("p", { class: "hint" }, "บันทึกคำขอโดเมนและรหัสยืนยันไว้ล่วงหน้า ยังไม่มีการเปิดใช้ DNS หรือโดเมนจริง การยืนยันและเปิดใช้ต้องผ่านผู้ดูแลแพลตฟอร์มภายหลัง"),
    d ? el("p", { "data-domain-status": d.status }, `${d.domain} · ${d.status === "PENDING_VERIFICATION" ? "รอการยืนยัน" : d.status} · รหัสยืนยัน ${d.verify_token}`) : null,
    input, err, button("บันทึกคำขอโดเมน", async () => { err.textContent = ""; try { await send("/storefront/domain", "POST", { domain: input.querySelector("input").value }); toast("บันทึกคำขอแล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh(); } catch (e) { err.textContent = e.message; } }, "small")));
}
export async function storefrontView(ctx) {
  const refresh = () => ctx.navigate("storefront");
  // three independent cards become tabs (one task at a time); every card keeps its own logic and its own error state
  const part = (make, label) => async () => {
    try { return await make(refresh); }
    catch (e) {
      return accessState(e, { label, openPlans: () => ctx.navigate("subscription"), retry: refresh });
    }
  };
  const t = tabs([
    { id: "brand", label: "แบรนด์และโลโก้", build: part(brandingCard, "แบรนด์และโลโก้") },
    { id: "store", label: "หน้าร้านออนไลน์", build: part(storefrontCard, "หน้าร้านออนไลน์") },
    { id: "domain", label: "โดเมน", build: part(domainCard, "โดเมนของกิจการ") },
  ], "store", undefined, { section: ctx.section });
  return el("div", { class: "stack", "data-guard-unsaved": "" }, el("h1", {}, "หน้าร้านของฉัน"), t.node); // Fix B: unsaved storefront edits are guarded
}
