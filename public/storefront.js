import { accessState } from "./access-state.js";
import { el, button, card, empty, toast, check, field, area, table } from "./ui.js";
import { api } from "./api.js";
import { tabs } from "./kit.js";

const send = (path, method, body) => api(path, { method, body });
const toBase64 = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1]); r.onerror = () => reject(new Error("อ่านไฟล์ไม่สำเร็จ")); r.readAsDataURL(file); });

async function brandingCard(refresh) {
  const b = await api("/branding");
  const name = field("ชื่อที่แสดง", "display_name", { value: b.display_name, required: false }), color = el("input", { type: "color", value: b.accent_color || "#06234D", "aria-label": "สีหลักของกิจการ", disabled: b.advanced_available !== true });
  // FF-V5-03: name, logo and contact are basic branding on every plan; the custom colour is advanced branding (server-checked).
  const colorNote = b.advanced_available ? null : el("small", { class: "hint", "data-advanced-branding": "locked" }, "สีของแบรนด์เป็นสิทธิ์ตกแต่งแบรนด์ขั้นสูงของแพ็กเกจเสียเงิน โลโก้ ชื่อ และข้อมูลติดต่อใช้ได้ทุกแพ็กเกจ");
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
    name, el("label", { class: "field" }, "สีหลัก", color), colorNote, phone, mail, address, tagline, preview, err,
    button("บันทึกแบรนด์", async () => {
      err.textContent = "";
      try { await send("/branding", "PUT", { display_name: name.querySelector("input").value, accent_color: b.advanced_available ? color.value : b.accent_color || null, contact_phone: phone.querySelector("input").value, contact_email: mail.querySelector("input").value, address: address.querySelector("input").value, tagline: tagline.querySelector("input").value }); toast("บันทึกแบรนด์แล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh(); } catch (e) { err.textContent = e.message; }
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
  // FF-V5-02: publish = the page is public; username gives a short address; free themes; hiding the FindFix mark is a package option (server-checked).
  const on = check("เผยแพร่หน้าร้าน (ลูกค้าเปิดดูได้)", "enabled", s.enabled), signup = check("ให้ลูกค้าสมัครสมาชิกและจองเอง", "signup_enabled", s.signup_enabled), prices = check("แสดงราคาเริ่มต้นของบริการ", "show_prices", s.show_prices);
  const username = field("ชื่อผู้ใช้หน้าร้าน (a-z 0-9 และ - ยาว 4–30 ตัว)", "username", { value: s.username || "", required: false, maxlength: 30, pattern: "[a-z0-9][a-z0-9-]{2,28}[a-z0-9]" });
  const theme = el("fieldset", { class: "sf-theme-pick" }, el("legend", {}, "ธีมหน้าร้าน (ฟรี)"), ...s.themes.map((t) => el("label", { class: "check" },
    el("input", { type: "radio", name: "sf-theme", value: t, checked: s.theme === t }), { white: "ขาวพรีเมียม", navy: "กรมท่า", green: "เขียว" }[t] || t)));
  const hide = check("ซ่อนเครื่องหมาย FindFix บนหน้าร้าน (White-label)", "hide_platform_brand", s.hide_platform_brand);
  if (!s.white_label_available) { hide.querySelector("input").disabled = true; hide.append(el("small", { class: "hint" }, " ใช้ได้กับแพ็กเกจที่มีสิทธิ์ตกแต่งแบรนด์")); }
  const headline = field("หัวข้อหลัก", "headline", { value: s.headline, required: false }), description = area("คำอธิบายร้าน", "description", s.description);
  description.querySelector("textarea").required = false;
  const title = field("ชื่อหน้า (SEO, ไม่เกิน 70 ตัวอักษร)", "meta_title", { value: s.meta_title, required: false, maxlength: 70 }), meta = field("คำอธิบายหน้า (SEO, ไม่เกิน 170 ตัวอักษร)", "meta_description", { value: s.meta_description, required: false, maxlength: 170 });
  const err = el("p", { class: "error", role: "alert" });
  const link = el("input", { readonly: true, value: s.short_url || s.url, "aria-label": "ลิงก์หน้าร้าน", class: "tracking-url", "data-store-link": "" });
  const rows = services.map((v) => {
    const vis = check(`แสดง ${v.name}`, "visible", v.visible), desc = field("คำอธิบายบริการ", "svc_desc", { value: v.description, required: false, maxlength: 1000 });
    return el("div", { class: "card stack", "data-store-service": v.id }, vis, desc, button("บันทึกบริการ", async () => { try { await send(`/storefront/services/${v.id}`, "PUT", { visible: vis.querySelector("input").checked, description: desc.querySelector("input").value, sort_order: 0 }); toast("บันทึกบริการแล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); } catch (e) { err.textContent = e.message; } }, "small"));
  });
  const messages = { INVALID_USERNAME: "ชื่อผู้ใช้ต้องเป็น a-z 0-9 หรือ - ยาว 4–30 ตัว และไม่ใช่คำสงวน", USERNAME_TAKEN: "ชื่อผู้ใช้นี้มีร้านอื่นใช้แล้ว", PLAN_FEATURE_REQUIRED: "การซ่อนเครื่องหมาย FindFix ใช้ได้กับแพ็กเกจที่มีสิทธิ์ตกแต่งแบรนด์" };
  const save = async () => {
    err.textContent = "";
    try {
      await send("/storefront/settings", "PUT", { enabled: on.querySelector("input").checked, signup_enabled: signup.querySelector("input").checked, show_prices: prices.querySelector("input").checked,
        headline: headline.querySelector("input").value, description: description.querySelector("textarea").value, meta_title: title.querySelector("input").value, meta_description: meta.querySelector("input").value,
        username: username.querySelector("input").value.trim().toLowerCase() || null, theme: theme.querySelector("input:checked")?.value || "white", hide_platform_brand: hide.querySelector("input").checked });
      toast("บันทึกหน้าร้านแล้ว"); err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); await refresh();
    } catch (e) { err.textContent = messages[e.code] || e.message; }
  };
  const share = async () => { const url = link.value; try { if (navigator.share) await navigator.share({ title: "หน้าร้านของเรา", url }); else { await navigator.clipboard.writeText(url); toast("คัดลอกลิงก์แล้ว"); } } catch { link.select(); toast("เลือกลิงก์แล้ว กด Ctrl+C"); } };
  return card("จัดการหน้าร้าน", el("div", { class: "stack" },
    el("p", { role: "status", "data-store-state": s.public_available ? "published" : s.enabled ? "blocked" : "draft" }, s.public_available ? "เผยแพร่แล้ว ลูกค้าเปิดดูหน้าร้านได้" : s.enabled ? "หน้าร้านยังเปิดให้ลูกค้าดูไม่ได้ ตรวจสอบสิทธิ์แพ็กเกจและสถานะกิจการ" : "ฉบับร่าง ลูกค้ายังมองไม่เห็นหน้าร้าน"),
    el("div", { class: "row" },
      el("a", { class: "btn small", href: "/api/storefront/preview", target: "_blank", rel: "noopener", "data-store-preview": "" }, "ดูตัวอย่างหน้าร้าน"),
      s.public_available ? el("a", { class: "btn small", href: s.url, target: "_blank", rel: "noopener noreferrer" }, "เปิดหน้าร้านจริง") : null),
    s.public_booking ? null : el("p", { class: "hint", "data-booking-paused": "" }, "ช่วงนี้ลูกค้าใหม่จากหน้าร้านส่งคำขอผ่าน FindFix หรือติดต่อร้านโดยตรง ร้านเป็นผู้ยืนยันทุกนัดหมาย (การสมัครและจองเองจะเปิดเมื่อระบบยืนยันนัดโดยร้านพร้อม)"),
    el("p", { class: "hint" }, "ลูกค้าเห็นเฉพาะชื่อ รายละเอียด บริการ ราคา เวลาทำการ พื้นที่ให้บริการ โพสต์ และข้อมูลติดต่อที่คุณเปิดเผย"),
    on, username, theme, hide, signup, prices, headline, description, title, meta, err,
    button("บันทึกหน้าร้าน", save, "primary"),
    el("label", { class: "field" }, "ลิงก์หน้าร้านของคุณ", link),
    s.public_available ? button("แชร์หน้าร้าน", share, "small") : null,
    el("h3", {}, "บริการที่แสดงบนหน้าร้าน"), services.length ? el("div", { class: "stack" }, rows) : empty("ยังไม่มีบริการ", "เพิ่มบริการในหน้า บริการและราคา")));
}
// FF-V5-02: cover image of the storefront (free with the storefront; resized in the browser before upload).
async function coverCard(refresh) {
  const s = await api("/storefront/settings");
  const err = el("p", { class: "error", role: "alert" });
  const box = el("div", { class: "sf-cover-preview", "data-cover": s.has_cover ? "set" : "none" });
  if (s.has_cover) { const r = await fetch("/api/storefront/cover", { credentials: "same-origin" }); if (r.ok) box.append(el("img", { alt: "ภาพหน้าปกปัจจุบัน", src: URL.createObjectURL(await r.blob()) })); }
  else box.append(el("p", { class: "hint" }, "ยังไม่มีภาพหน้าปก หน้าร้านใช้ลวดลายแบรนด์ FindFix แทน"));
  const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", "aria-label": "เลือกภาพหน้าปก", "data-cover-input": "", "data-no-dirty": "" });
  const shrink = (f) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1600 / img.naturalWidth);
      const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("แปลงภาพไม่สำเร็จ"))), "image/jpeg", 0.82);
    };
    img.onerror = () => reject(new Error("อ่านภาพไม่สำเร็จ"));
    img.src = URL.createObjectURL(f);
  });
  return card("ภาพหน้าปกหน้าร้าน", el("div", { class: "stack" },
    el("p", { class: "hint" }, "แนะนำภาพแนวนอน อย่างน้อย 1200×400 พิกเซล ระบบย่อภาพให้อัตโนมัติก่อนอัปโหลด"),
    box, el("label", { class: "field" }, "ไฟล์ภาพ (PNG, JPEG หรือ WebP)", file), err,
    el("div", { class: "row" },
      button("อัปโหลดภาพหน้าปก", async () => {
        err.textContent = "";
        const f = file.files[0];
        if (!f) { err.textContent = "กรุณาเลือกไฟล์ภาพ"; return; }
        try { const blob = await shrink(f); await send("/storefront/cover", "POST", { content_type: "image/jpeg", data_base64: await toBase64(blob) }); toast("อัปโหลดภาพหน้าปกแล้ว"); await refresh(); }
        catch (e) { err.textContent = e.code === "IMAGE_DIMENSIONS_INVALID" ? "ภาพเล็กเกินไป ต้องกว้างอย่างน้อย 600 และสูงอย่างน้อย 200 พิกเซล" : e.message; }
      }, "primary small"),
      s.has_cover ? button("ลบภาพหน้าปก", async () => { try { await send("/storefront/cover", "DELETE", {}); toast("ลบภาพหน้าปกแล้ว"); await refresh(); } catch (e) { err.textContent = e.message; } }, "ghost small") : null)));
}
// FF-V5-02: posts on the storefront (news, promotions in the shop's own words).
async function postsCard(refresh) {
  const posts = await api("/storefront/posts");
  const err = el("p", { class: "error", role: "alert" });
  const body = area("เขียนโพสต์ใหม่", "post_body", "");
  body.querySelector("textarea").maxLength = 2000;
  const draft = check("บันทึกเป็นฉบับร่าง (ยังไม่แสดงบนหน้าร้าน)", "post_draft", false);
  const fmt = (d) => new Date(d).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
  return card("โพสต์บนหน้าร้าน", el("div", { class: "stack" },
    body, draft, err,
    button("โพสต์", async () => {
      err.textContent = "";
      const text = body.querySelector("textarea").value.trim();
      if (!text) { err.textContent = "กรุณาเขียนข้อความ"; return; }
      try { await send("/storefront/posts", "POST", { body: text, published: !draft.querySelector("input").checked }); body.querySelector("textarea").value = ""; err.dispatchEvent(new CustomEvent("ff:saved", { bubbles: true })); toast("บันทึกโพสต์แล้ว"); await refresh(); } catch (e) { err.textContent = e.message; }
    }, "primary"),
    posts.length ? el("ul", { class: "mini-list", "data-posts": "" }, posts.map((p) => el("li", { class: "mini-item", "data-post": p.id },
      el("div", {}, el("small", { class: "hint" }, `${fmt(p.created_at)} · ${p.published ? "แสดงบนหน้าร้าน" : "ฉบับร่าง"}`), el("p", {}, p.body)),
      el("div", { class: "row" },
        button(p.published ? "ซ่อน" : "แสดง", async () => { try { await send(`/storefront/posts/${p.id}`, "PUT", { body: p.body, published: !p.published }); await refresh(); } catch (e) { err.textContent = e.message; } }, "ghost small"),
        button("ลบ", async () => { if (!confirm("ลบโพสต์นี้?")) return; try { await send(`/storefront/posts/${p.id}`, "DELETE", {}); await refresh(); } catch (e) { err.textContent = e.message; } }, "ghost small")))))
      : empty("ยังไม่มีโพสต์", "แจ้งข่าว โปรโมชัน หรือผลงานล่าสุดให้ลูกค้าเห็นบนหน้าร้าน")));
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
    { id: "cover", label: "ภาพหน้าปก", build: part(coverCard, "ภาพหน้าปก") },
    { id: "posts", label: "โพสต์", build: part(postsCard, "โพสต์บนหน้าร้าน") },
    { id: "domain", label: "โดเมน", build: part(domainCard, "โดเมนของกิจการ") },
  ], "store", undefined, { section: ctx.section });
  return el("div", { class: "stack", "data-guard-unsaved": "" }, el("h1", {}, "หน้าร้านของฉัน"), t.node); // Fix B: unsaved storefront edits are guarded
}
