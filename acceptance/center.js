"use strict";
const $ = (s, r = document) => r.querySelector(s);
const el = (t, a = {}, ...kids) => { const n = document.createElement(t); for (const [k, v] of Object.entries(a)) k === "class" ? (n.className = v) : n.setAttribute(k, v); for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(c)); return n; };
const get = (u) => fetch(u, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); });
const tone = (s) => (s.startsWith("COMPLETE") ? "COMPLETE" : s.startsWith("PARTIAL") ? "PARTIAL" : "DS");
const page = document.body.dataset.page;
const main = $("main");
const fail = (e) => main.append(el("p", { class: "banner" }, "โหลดข้อมูลไม่สำเร็จ: " + e.message + " — ตรวจว่าได้รัน npm run uat:seed แล้ว"));

if (page === "home") get("accounts.json").then((d) => {
  $("#pw").textContent = d.accounts[0].password;
  const groups = {};
  for (const a of d.accounts) (groups[a.group] ||= []).push(a);
  const box = $("#accounts");
  for (const [g, list] of Object.entries(groups)) {
    box.append(el("h3", {}, g));
    box.append(el("div", { class: "scroll" }, el("table", {}, el("thead", {}, el("tr", {}, ...["บทบาท", "ชื่อ", "อีเมล", "เปิดที่", "หมายเหตุ"].map((h) => el("th", {}, h)))),
      el("tbody", {}, list.map((a) => el("tr", {}, el("td", {}, a.role), el("td", {}, a.name), el("td", {}, el("code", {}, a.email)), el("td", {}, a.app || "/"), el("td", {}, a.note || "")))))));
  }
  const L = $("#links");
  if (d.links.invitation) L.append(el("li", {}, "ลิงก์คำเชิญช่างใหม่ (ใช้ได้ครั้งเดียว ทดสอบ onboarding): ", el("a", { href: d.links.invitation }, d.links.invitation)));
  if (d.links.tracking) L.append(el("li", {}, "ลิงก์ติดตามงานสาธารณะ (ไม่ต้องล็อกอิน): ", el("a", { href: d.links.tracking }, d.links.tracking)));
}).catch(fail);

if (page === "gallery") get("gallery.json").then((g) => {
  const products = [...new Set(g.screens.map((s) => s.product))];
  const q = $("#q"), p = $("#p"), st = $("#st"), v = $("#v"), list = $("#list");
  p.append(el("option", { value: "" }, "ทุกผลิตภัณฑ์"), ...products.map((x) => el("option", { value: x }, x)));
  st.append(el("option", { value: "" }, "ทุกสถานะ"), ...["COMPLETE", "PARTIAL", "DESIGN SYSTEM ONLY"].map((x) => el("option", { value: x }, x)));
  v.append(el("option", { value: "" }, "ทุกขนาดจอ"), el("option", { value: "mobile" }, "มือถือ"), el("option", { value: "desktop" }, "เดสก์ท็อป"));
  const img = (i) => el("figure", { style: "margin:0" }, el("a", { href: "/evidence/" + i.file, target: "_blank", rel: "noopener" }, el("img", { class: "shot", loading: "lazy", src: "/evidence/" + i.file, alt: `ภาพหน้าจอ ${i.viewport}` })), el("figcaption", { class: "shotcap" }, `${i.viewport === "mobile" ? "มือถือ" : "เดสก์ท็อป"} ${i.w}×${i.h}`));
  const draw = () => {
    const term = q.value.trim().toLowerCase();
    const rows = g.screens.filter((s) => (!p.value || s.product === p.value) && (!st.value || s.status === st.value) && (!v.value || s.images.some((i) => i.viewport === v.value)) && (!term || (s.id + s.name + s.route.menu).toLowerCase().includes(term)));
    $("#count").textContent = `${rows.length} จาก ${g.count} หน้าจอ`;
    list.replaceChildren(...rows.map((s) => el("article", { class: "card" },
      el("h3", {}, s.name), el("div", { class: "mute" }, `${s.product} · `, el("span", { class: tone(s.status) }, s.status), " · ", el("code", {}, s.id)),
      el("div", { class: "shots" + (s.images.length === 1 ? " one" : "") }, s.images.filter((i) => !v.value || i.viewport === v.value).map(img)),
      el("p", { class: "mute" }, el("strong", {}, "เส้นทาง: "), `${s.route.app} · ล็อกอิน ${s.route.login} · เมนู ${s.route.menu}`),
      s.limitation ? el("p", { class: "mute" }, el("strong", {}, "ข้อจำกัด: "), s.limitation) : null,
      el("p", { class: "mute" }, "การตรวจรับจาก Founder: ", el("strong", {}, "ยังไม่ผ่าน (รอดำเนินการ)")))));
  };
  for (const x of [q, p, st, v]) x.addEventListener("input", draw);
  draw();
  const ex = $("#extras");
  for (const e of g.extras) ex.append(el("div", { class: "card" }, el("a", { href: "/evidence/" + e.file, target: "_blank", rel: "noopener" }, el("img", { class: "shot", loading: "lazy", src: "/evidence/" + e.file, alt: e.name })), el("div", { class: "shotcap" }, `${e.group} · ${e.name} · ${e.viewport}`)));
}).catch(fail);

if (page === "scenarios") get("scenarios.json").then((d) => {
  const box = $("#scenarios");
  for (const s of d.scenarios) box.append(el("article", { class: "card", id: s.id }, el("h3", {}, `${s.no}. ${s.title}`),
    el("p", { class: "mute" }, "ล็อกอิน: ", el("code", {}, s.login), s.data ? " · ข้อมูลที่ใช้: " + s.data : ""),
    el("ol", {}, s.steps.map((x) => el("li", {}, x))), el("p", {}, el("strong", {}, "ผลที่คาดหวัง: "), s.expect),
    el("p", { class: "mute" }, "หลักฐานอัตโนมัติเดิม: ", s.evidence), s.note ? el("p", { class: "mute" }, "หมายเหตุ: " + s.note) : null));
}).catch(fail);

if (page === "status") get("status.json").then((d) => {
  const fill = (id, items) => $(id).append(...items.map((x) => el("li", {}, x)));
  fill("#verification", d.verification); fill("#limits", d.limitations); fill("#blockers", d.blockers); fill("#safety", d.safety);
  $("#head").textContent = d.tested_head;
}).catch(fail);
