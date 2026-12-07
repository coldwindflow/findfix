import { el, button, field, form, toast, card, empty, roleName, modal, icon } from "./ui.js";
import { api, post, session, setSession } from "./api.js";
import { accessState } from "./access-state.js";
import { loadPlanAccess, PURCHASERS } from "./plan-access.js";
import { mountSetupBar } from "./business-setup.js";
import { trackUnsaved, leaveAllowed, confirmLeave, clearUnsaved } from "./unsaved.js";
import { renderAuth } from "./auth-screen.js";
import {
  dashboard,
  catalog,
  team,
} from "./workspace.js";
import { settings } from "./settings.js";
import { calendar } from "./scheduler.js";
import { business } from "./crm.js";
import { booking, locations } from "./booking.js";
import { jobs, offers } from "./jobs.js";
const root = document.querySelector("#app");
let current = "dashboard";
let renderVersion = 0;
import {hours} from "./hours.js";
import {notifications} from "./notifications.js";
import {financeView, documentsView} from "./finance.js";
import {serviceView} from "./service.js";
import {subscriptionView} from "./subscription.js";
import {storefrontView} from "./storefront.js";
import {branchesView, leaveView} from "./branches.js";
import {inventoryView} from "./inventory.js";
import {analyticsView} from "./analytics.js";
import {b2bView} from "./b2b.js";
import {workforceView} from "./workforce.js";
import {claimsView} from "./claims.js";
import {networkView} from "./network.js";
import { customerHomeView, providerView } from "./customerhome.js";
import {techHomeView, techCalendarView, techProfileView} from "./techhome.js";
if ("serviceWorker" in navigator) navigator.serviceWorker.register(new URL("./sw.js", import.meta.url), { scope: "/", updateViaCache: "none" }).catch(() => {}); // installable shell; no offline writes
import {automationView, integrationsView} from "./automation.js";
import {growthView} from "./growth.js";
import {insightsView} from "./insights.js";
import {repHomeView, repJobsView, repAssetsView, repBillingView, repActivityView, corporateView} from "./rep.js";
const views = {custhome:customerHomeView,provider:providerView,techhome:techHomeView,techcalendar:techCalendarView,techprofile:techProfileView,automation:automationView,integrations:integrationsView,growth:growthView,insights:insightsView,rep:repHomeView,repjobs:repJobsView,repassets:repAssetsView,repbilling:repBillingView,repactivity:repActivityView,corporate:corporateView,b2b:b2bView,workforce:workforceView,claims:claimsView,network:networkView,analytics:analyticsView,inventory:inventoryView,branches:branchesView,leave:leaveView,storefront:storefrontView,subscription:subscriptionView,hours,notifications,finance:financeView,documents:documentsView,service:serviceView,
  dashboard,
  calendar,
  jobs,
  business,
  catalog,
  team,
  settings,
  booking,
  locations,
  offers,
};
const labels = {
  dashboard: ["◫", "ภาพรวม"],
  calendar: ["▦", "ปฏิทินงาน"],
  jobs: ["▤", "งานบริการ"],
  business: ["◎", "ลูกค้าและสถานที่"],
  catalog: ["◇", "บริการและราคา"],
  team: ["♧", "ทีมช่าง"],
  settings: ["⚙", "ตั้งค่ากิจการ"],
  hours: ["◷", "เวลาทำงานและการรับจอง"],
  booking: ["＋", "จองบริการ"],
  locations: ["☺", "ข้อมูลและสถานที่"],
  offers: ["◷", "งานด่วนที่เสนอ"],
  notifications: ["◔", "การแจ้งเตือน"],
  finance: ["฿", "การเงินและเอกสาร"],
  documents: ["▣", "เอกสารของฉัน"],
  service: ["✓", "หลังการขาย"],
  subscription: ["★", "แพ็กเกจและบิล"],
  storefront: ["⌂", "หน้าร้านของฉัน"],
  branches: ["⌘", "สาขาและกำลังคน"],
  leave: ["☾", "การลา"],
  inventory: ["▤", "คลังและจัดซื้อ"],
  analytics: ["▥", "รายงานและวิเคราะห์"],
  b2b: ["▧", "สัญญาองค์กรและ SLA"],
  workforce: ["✦", "ทักษะและทีมช่าง"],
  claims: ["⚑", "เคลมและข้อร้องเรียน"],
  network: ["⛓", "เครือข่ายผู้ให้บริการ"],
  custhome: ["⌂", "หน้าหลัก"],
  techhome: ["⌂", "หน้าแรกช่าง"],
  techcalendar: ["▦", "ปฏิทิน"],
  techprofile: ["☺", "โปรไฟล์"],
  automation: ["⟳", "งานอัตโนมัติและแจ้งเตือนงานค้าง"],
  growth: ["↗", "การเติบโตและลูกค้าสัมพันธ์"],
  integrations: ["⇄", "การเชื่อมต่อภายนอก"],
  insights: ["◐", "คุณภาพบริการและ SLA"],
  corporate: ["▨", "คำขอจากองค์กร"],
  rep: ["◫", "พอร์ทัลองค์กร"],
  repjobs: ["▤", "งานและ SLA"],
  repassets: ["▣", "อุปกรณ์และการรับประกัน"],
  repbilling: ["฿", "ใบสรุปและการเงิน"],
  repactivity: ["◔", "ประวัติการใช้งาน"],
};
const menus = {
  owner: [
    "dashboard",
    "calendar",
    "jobs",
    "business",
    "catalog",
    "team",
    "settings",
    "hours",
    "finance",
    "service",
    "subscription",
    "storefront",
    "branches",
    "inventory",
    "analytics",
    "b2b",
    "workforce",
    "claims",
    "network",
    "insights",
    "automation",
    "growth",
    "corporate",
    "integrations",
    "notifications",
  ],
  admin: [
    "dashboard",
    "calendar",
    "jobs",
    "business",
    "catalog",
    "team",
    "settings",
    "hours",
    "finance",
    "service",
    "subscription",
    "storefront",
    "branches",
    "inventory",
    "analytics",
    "b2b",
    "workforce",
    "claims",
    "network",
    "insights",
    "automation",
    "growth",
    "corporate",
    "integrations",
    "notifications",
  ],
  dispatcher: ["dashboard", "calendar", "jobs", "business", "team", "finance", "service", "branches", "inventory", "analytics", "b2b", "workforce", "claims", "network", "insights", "automation", "growth", "corporate", "notifications"],
  technician: ["techhome", "jobs", "techcalendar", "techprofile", "offers", "leave", "inventory", "workforce", "notifications"],
  customer: ["custhome", "booking", "jobs", "locations", "documents", "service", "claims", "notifications"],
  accountant: ["dashboard", "finance", "inventory", "analytics", "subscription", "automation", "notifications"],
  representative: ["rep", "repjobs", "repassets", "repbilling", "documents", "claims", "repactivity"],
};
export async function navigate(view = current, options = {}) {
  // Fix B: leaving a page with unsaved input asks first (menu, shortcuts, guide buttons and re-renders all pass through here).
  if (!(await leaveAllowed())) return;
  if (view !== current) document.querySelector("#toast").textContent = "";
  current = view;
  const version = ++renderVersion;
  document
    .querySelectorAll("[data-nav]")
    .forEach((b) =>
      b.setAttribute("aria-current", b.dataset.nav === view ? "page" : "false"),
    );
  const main = document.querySelector("#main");
  main.dataset.view = view;
  main.replaceChildren(
    el("div", { class: "loading", role: "status" }, "กำลังโหลดข้อมูล…"),
  );
  try {
    const viewCtx = { navigate, session, section: options.section, from: view, plan: planAccess, isCurrent: () => version === renderVersion };
    const content = await views[view](viewCtx);
    if (version === renderVersion) { main.replaceChildren(content); mountSetupBar(viewCtx, view, options.section, main); }
  } catch (error) {
    if (version !== renderVersion) return;
    if (error.code === "AUTH_REQUIRED") {
      setSession(null);
      auth();
      return;
    }
    const state = await accessState(error, {
      label: labels[view]?.[1],
      // Only roles that can change the plan are pointed at plans (an accountant can read billing but cannot buy).
      openPlans: PURCHASERS.includes(session.role) ? () => navigate("subscription") : null,
      retry: () => navigate(view, options),
    });
    if (version === renderVersion) main.replaceChildren(state);
  }
}
// WP02 commercial navigation: A–E hold what this business can use now; F holds extra tools, the plan page and (for roles that can buy)
// every page the current plan does not include, each with a lock and the plan that includes it. Roles that cannot change the plan
// do not see locked pages at all (no upsell). Locks come from the backend (plan-access.js); the API enforces them regardless.
const UPGRADE_GROUP = "เครื่องมือเพิ่มเติมและการอัปเกรด";
const navigationGroups = [
  ["งานประจำวัน", ["dashboard", "calendar", "jobs"]],
  ["บริหารกิจการ", ["team", "branches", "workforce", "service", "claims"]],
  ["ลูกค้าและการขาย", ["business", "catalog", "storefront", "growth", "network", "b2b", "corporate"]],
  ["การเงิน", ["finance", "inventory", "analytics", "insights"]],
  ["ตั้งค่า", ["settings", "hours", "notifications"]],
  [UPGRADE_GROUP, ["automation", "integrations", "subscription"]],
];
let planAccess = { status: "pending", locked: {}, partial: {} };
let planAccessToken = 0;
const lockedKey = (key) => Boolean(planAccess.locked[key]);
// Groups for this role and plan: locked pages leave their group and, for buyers, join F after the extra tools.
function menuGroups(menu) {
  const buyer = PURCHASERS.includes(session.role);
  const usable = (key) => menu.includes(key) && !lockedKey(key);
  const locked = navigationGroups.flatMap(([, keys]) => keys).filter((key) => menu.includes(key) && lockedKey(key));
  return navigationGroups.map(([title, keys]) => [title, keys.filter(usable).concat(title === UPGRADE_GROUP && buyer ? locked : [])]);
}
const lockNote = (key) => {
  const l = planAccess.locked[key];
  return l ? (l.plan ? `ต้องใช้แพ็กเกจ ${l.plan}` : "ไม่มีในแพ็กเกจที่เลือกได้ตอนนี้") : "";
};
const personalNavigation = {
  technician: { primary: ["techhome", "jobs", "techcalendar", "techprofile"], label: "Partner" },
  customer: { primary: ["custhome", "booking", "jobs", "locations"], label: "ลูกค้า" },
};
// Mobile app shell: the first three destinations stay in the bottom bar, everything else opens from "เพิ่มเติม".
function pinnedKeys(menu) {
  const preferred = ["dashboard", "calendar", "jobs"].filter(key => menu.includes(key));
  return preferred.length === 3 ? preferred : menu.slice(0, 3);
}
// Phone sheet, progressive: the groups this business uses are open; pages that need a higher plan sit behind one collapsed row.
function moreSheet(menu) {
  const grouped = ["owner", "admin", "dispatcher"].includes(session.role);
  const visible = (key) => !lockedKey(key) || PURCHASERS.includes(session.role);
  const groups = grouped ? menuGroups(menu) : [[null, menu.filter(visible)]];
  const item = (key) => el("button", { class: `more-item${lockedKey(key) ? " locked" : ""}`, "data-more": key, "data-locked": lockedKey(key) ? planAccess.locked[key].feature : undefined,
    "aria-describedby": lockedKey(key) ? `more-lock-${key}` : undefined, onclick: () => { dialog.close(); navigate(key); } },
    el("span", { class: "nav-icon", "aria-hidden": true }, lockedKey(key) ? "🔒" : labels[key][0]), labels[key][1],
    lockedKey(key) ? el("small", { class: "lock-plan", id: `more-lock-${key}`, "aria-hidden": "true" }, lockNote(key)) : null);
  const section = ([title, keys]) => {
    const open = keys.filter((k) => !lockedKey(k)), locked = keys.filter(lockedKey);
    return el("section", {}, title ? el("h3", {}, title) : null,
      open.length ? el("div", { class: "more-grid" }, open.map(item)) : null,
      locked.length ? el("details", { class: "more-locked" }, el("summary", {}, `ฟีเจอร์ในแพ็กเกจที่สูงขึ้น (${locked.length})`), el("div", { class: "more-grid" }, locked.map(item))) : null);
  };
  const dialog = modal("เมนูทั้งหมด", el("div", { class: "more-sheet" }, groups.filter(([, keys]) => keys.length).map(section)));
  return dialog;
}
// Phone-app tab icons for the Partner and customer apps (line icons that look the same on every device).
const navIcons = { custhome: "home", booking: "plus-circle", jobs: "list", locations: "user", techhome: "home", techcalendar: "calendar", techprofile: "user" };
function appNavigation(menu, personal) {
  const pinned = personal ? [] : pinnedKeys(menu);
  const pick = key => el("button", { "data-nav": key, class: [pinned.includes(key) ? "nav-pin" : "", lockedKey(key) ? "nav-locked" : ""].join(" ").trim(),
    "aria-current": key === current ? "page" : "false", "data-locked": lockedKey(key) ? planAccess.locked[key].feature : undefined,
    "aria-describedby": lockedKey(key) ? `nav-lock-${key}` : undefined, onclick: () => navigate(key) },
    el("span", { class: "nav-icon", "aria-hidden": true }, personal && navIcons[key] ? icon(navIcons[key]) : labels[key][0]), el("span", { class: "nav-label" }, labels[key][1]),
    // The badge is described, not named: the button keeps its page name ("คลังและจัดซื้อ"), the lock is read as its description.
    lockedKey(key) ? [el("span", { class: "nav-lock", "aria-hidden": "true" }, "🔒 ", planAccess.locked[key].plan || "ไม่มีในแพ็กเกจ"), el("span", { id: `nav-lock-${key}`, hidden: true }, lockNote(key))] : null);
  const group = (links, title, className = "nav-group") => links.length
    ? el("div", { class: className }, title ? el("p", { class: "nav-caption" }, title) : null, links.map(pick))
    : null;
  const grouped = ["owner", "admin", "dispatcher"].includes(session.role);
  const sections = personal
    ? [group(personal.primary, null, "nav-primary"), group(menu.filter(key => !personal.primary.includes(key)), null, "nav-secondary")]
    : grouped ? menuGroups(menu).map(([title, keys]) => group(keys, title))
    : [group(menu.filter(key => !lockedKey(key) || PURCHASERS.includes(session.role)))];
  const more = personal ? null : el("button", { class: "nav-more", "aria-haspopup": "dialog", onclick: () => moreSheet(menu) },
    el("span", { class: "nav-icon", "aria-hidden": true }, "☰"), "เพิ่มเติม");
  return el("nav", { class: "nav", "aria-label": "เมนูหลัก", "data-plan-access": personal ? undefined : planAccess.status }, sections, more);
}
async function signOut() {
  if (!(await confirmLeave())) return;
  try {
    await post("/logout", {});
    clearUnsaved(); // signed out for real: the draft is no longer protected (a failed sign-out keeps it guarded)
    if ("caches" in window) await caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("findfix-shell-")).map(k => caches.delete(k)))).catch(() => {});
    navigator.serviceWorker?.controller?.postMessage("clear-caches");
    setSession(null);
    auth();
  } catch (e) {
    toast(e.message);
  }
}
// SYS-01 R3 (FF-008): the profile menu is the account and business centre: who I am, the business I am in (logo, plan), every other
// business this account belongs to (logo, role) and "เพิ่มกิจการใหม่". Entering another business or creating one re-verifies the
// password on the server, ends this session and opens a new one in that tenant (POST /session/switch, /session/businesses).
// Only actions that really work are shown: no "ข้อมูลส่วนตัว"/"ตั้งค่าบัญชี" until those features exist.
const bizMark = (b) => {
  const initial = el("span", { class: "biz-initial", "aria-hidden": "true" }, (b.name || "?").trim().slice(0, 1));
  const logo = b.has_logo ? el("img", { class: "biz-logo", src: `/s/${encodeURIComponent(b.slug)}/logo`, alt: "", hidden: true }) : null;
  logo?.addEventListener("load", () => { logo.hidden = false; initial.hidden = true; });
  logo?.addEventListener("error", () => logo.remove());
  return el("span", { class: "biz-mark" }, initial, logo);
};
async function enterBusiness() {
  if ("caches" in window) await caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("findfix-shell-")).map(k => caches.delete(k)))).catch(() => {});
  navigator.serviceWorker?.controller?.postMessage("clear-caches");
  setSession(await api("/session"));
  shell();
}
// Inline password confirmation shared by "switch" and "add business"; one request at a time, errors under the field.
function passwordStep({ title, fields = [], submitLabel, run, onCancel }) {
  const pw = field("ยืนยันรหัสผ่านของคุณ", "password", { type: "password", autocomplete: "current-password" });
  const error = el("p", { class: "biz-error", role: "alert", hidden: true });
  const submit = el("button", { type: "submit", class: "btn primary" }, submitLabel);
  const node = el("form", { class: "biz-step", novalidate: true }, el("strong", { class: "biz-step-title" }, title), ...fields, pw, error,
    el("div", { class: "biz-step-actions" }, button("ยกเลิก", onCancel, "ghost"), submit));
  node.addEventListener("input", () => { error.hidden = true; });
  node.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    const data = Object.fromEntries(new FormData(node));
    const missing = [...node.querySelectorAll("input")].find((i) => !i.value.trim());
    if (missing) { error.textContent = missing.name === "password" ? "กรุณากรอกรหัสผ่าน" : "กรุณากรอกชื่อกิจการ"; error.hidden = false; missing.focus(); return; }
    submit.disabled = true; submit.setAttribute("aria-busy", "true"); submit.textContent = "กำลังดำเนินการ…"; error.hidden = true;
    try {
      await run(data);
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") { setSession(null); document.querySelector("dialog[open]")?.close(); auth(); return; }
      error.textContent = err.code === "INVALID_CREDENTIALS" ? "รหัสผ่านไม่ถูกต้อง" : err.message; error.hidden = false;
      submit.disabled = false; submit.removeAttribute("aria-busy"); submit.textContent = submitLabel;
      node.querySelector("[name=password]").select();
    }
  });
  setTimeout(() => node.querySelector("input")?.focus(), 0);
  return node;
}
function accountSheet() {
  const body = el("div", { class: "account-sheet" });
  const dialog = modal("บัญชีของฉัน", body);
  const head = el("div", { class: "acct-head" }, el("div", { class: "avatar", "aria-hidden": true }, session.name.slice(0, 1)),
    el("div", {}, el("strong", { class: "acct-name" }, session.name), el("div", { class: "role" }, roleName[session.role] || session.role)));
  const current = el("section", { class: "biz-current", "data-current-business": session.slug, "aria-label": "กิจการปัจจุบัน" },
    el("span", { class: "biz-label" }, "กิจการปัจจุบัน"),
    el("div", { class: "biz-row" }, bizMark({ name: session.tenant_name, slug: session.slug }),
      el("span", { class: "biz-text" }, el("strong", {}, session.tenant_name), el("small", {}, `รหัส ${session.slug}`)),
      el("span", { class: "biz-check", title: "กิจการที่ใช้งานอยู่" }, icon("check"), el("span", { class: "sr-only" }, "ใช้งานอยู่"))));
  const others = el("div", { class: "biz-others" }, el("p", { class: "biz-loading" }, "กำลังโหลดกิจการของคุณ…"));
  const logout = el("button", { type: "button", class: "acct-item is-danger", onclick: () => { dialog.close(); signOut(); } }, icon("logout"), el("span", {}, "ออกจากระบบ"));
  body.append(head, current, others, logout);
  const build = document.querySelector('meta[name="findfix-build"]')?.content;
  if (build) body.append(el("p", { class: "hint build-version" }, "เวอร์ชัน ", el("code", {}, build)));
  api("/session/businesses").then((info) => {
    const mine = info.businesses.find((b) => b.current);
    if (mine?.has_logo) current.querySelector(".biz-mark").replaceWith(bizMark(mine));
    if (info.plan) {
      const plan = el("span", { class: "biz-plan", "data-plan": info.plan.code }, icon("tag"), `แพ็กเกจ ${String(info.plan.name).replace(/^FindFix\s+/i, "")}`);
      const canSee = (menus[session.role] || []).includes("subscription");
      current.append(canSee ? el("button", { type: "button", class: "biz-plan-link", onclick: () => { dialog.close(); navigate("subscription"); } }, plan, el("span", { "aria-hidden": "true" }, "ดูแพ็กเกจ ›")) : plan);
    }
    const rest = info.businesses.filter((b) => !b.current);
    const list = rest.map((b) => {
      const item = el("button", { type: "button", class: "acct-item biz-item", "data-business": b.slug }, bizMark(b),
        el("span", { class: "biz-text" }, el("strong", {}, b.name), el("small", {}, roleName[b.role] || b.role)), el("span", { class: "biz-go", "aria-hidden": "true" }, "›"));
      item.addEventListener("click", async () => {
        // ask first, but keep protecting the draft until the switch really happened (cancel, wrong password or a failed request keep it)
        if (!(await confirmLeave())) return;
        const step = passwordStep({
          title: `เข้าสู่ ${b.name}`, submitLabel: "สลับไปกิจการนี้",
          run: async ({ password }) => { await post("/session/switch", { slug: b.slug, password }); clearUnsaved(); dialog.close(); await enterBusiness(); toast(`เข้าสู่ ${b.name} แล้ว`); },
          onCancel: () => step.replaceWith(item),
        });
        item.replaceWith(step);
      });
      return item;
    });
    const canAdd = info.can_add_business && release.signup_open;
    const add = canAdd ? el("button", { type: "button", class: "acct-item biz-add" }, el("span", { class: "biz-mark is-add" }, icon("plus")), el("span", { class: "biz-text" }, el("strong", {}, "เพิ่มกิจการใหม่"), el("small", {}, "ใช้บัญชีนี้ ไม่ต้องสมัครใหม่"))) : null;
    add?.addEventListener("click", async () => {
      if (!(await confirmLeave())) return;
      const name = field("ชื่อกิจการ", "tenant_name", { autocomplete: "organization", maxlength: 200 });
      const step = passwordStep({
        title: "เพิ่มกิจการใหม่", fields: [name, el("p", { class: "hint" }, "เริ่มต้นด้วยแพ็กเกจ Free ระบบสร้างรหัสกิจการให้อัตโนมัติ ข้อมูลแต่ละกิจการแยกจากกัน")], submitLabel: "สร้างกิจการ",
        run: async ({ tenant_name, password }) => { await post("/session/businesses", { tenant_name: tenant_name.trim(), password }, crypto.randomUUID()); clearUnsaved(); dialog.close(); await enterBusiness(); toast(`สร้าง ${tenant_name.trim()} แล้ว`); },
        onCancel: () => step.replaceWith(add),
      });
      add.replaceWith(step);
    });
    // DOM replaceChildren() would print a null as text: pass only real nodes.
    others.replaceChildren(...[
      list.length ? el("div", { class: "biz-switch", role: "group", "aria-label": "สลับกิจการ" }, el("span", { class: "biz-label" }, "สลับกิจการ"), ...list) : null,
      add].filter(Boolean));
  }).catch(() => others.replaceChildren());
}
// WP02: plan rights are read again every time the shell is built (sign-in, reload, business switch); an answer that arrives after the
// user moved to another business is dropped. Until it arrives (or if it fails) no lock is shown: the API still enforces the plan.
const inactiveText = {
  NONE: "กิจการนี้ยังไม่มีแพ็กเกจ",
  PAST_DUE: "แพ็กเกจเลยกำหนดชำระ อยู่ในช่วงผ่อนผัน ใช้งานได้ตามปกติจนสิ้นช่วงผ่อนผัน",
  EXPIRED: "แพ็กเกจหมดอายุ ดูข้อมูลได้ แต่บันทึกหรือแก้ไขไม่ได้",
  SUSPENDED: "แพ็กเกจถูกระงับ",
  CANCELLED: "แพ็กเกจถูกยกเลิกแล้ว",
};
async function refreshPlanAccess(menu, personal) {
  if (personal || !["owner", "admin", "dispatcher", "accountant"].includes(session.role)) return;
  const token = ++planAccessToken, slug = session.slug;
  const access = await loadPlanAccess(session.role);
  if (token !== planAccessToken || session?.slug !== slug) return;
  planAccess = access;
  document.querySelector(".sidebar nav.nav")?.replaceWith(appNavigation(menu, personal));
  document.querySelector(".plan-banner")?.remove();
  const text = inactiveText[access.state];
  if (text) document.querySelector("#main")?.before(el("div", { class: "plan-banner", role: "status", "data-plan-state": access.state },
    el("span", {}, text), PURCHASERS.includes(session.role) ? button("ดูแพ็กเกจ", () => navigate("subscription"), "small") : el("span", { class: "hint" }, "ติดต่อเจ้าของกิจการ")));
}
function shell() {
  const menu = menus[session.role] || [];
  const personal = personalNavigation[session.role];
  planAccess = { status: "pending", locked: {}, partial: {} };
  planAccessToken++;
  root.replaceChildren(
    el(
      "div",
      { class: "app-shell", "data-role": session.role },
      el(
        "aside",
        { class: "sidebar" },
        el("div", { class: "brand-wrap" },
          el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix", class: "brand" }),
          el("span", { class: "workspace-tag" }, personal?.label || "กิจการ"),
        ),
        appNavigation(menu, personal),
      ),
      el(
        "div",
        { class: "main-wrap" },
        el(
          "header",
          { class: "topbar" },
          el(
            "div",
            {},
            el("div", { class: "mobile-title" }, el("img", { src: "/assets/findfix-logo.jpeg", alt: "FindFix" }), el("span", {}, personal?.label || "กิจการ")),
            el("div", { class: "tenant-name" }, session.tenant_name),
            el("div", { class: "role workspace-slug" }, session.slug),
          ),
          el(
            "div",
            { class: "row" },
            el("button", { type: "button", class: "profile-btn", "aria-haspopup": "dialog", "aria-label": "เมนูโปรไฟล์", onclick: accountSheet },
              el("span", { class: "avatar", "aria-hidden": "true" }, session.name.slice(0, 1)),
              el("span", { class: "profile-text" }, el("strong", {}, session.name), el("span", { class: "role" }, roleName[session.role])),
              el("span", { class: "profile-caret", "aria-hidden": "true" }, "▾")),
            session.role === "customer" ? el("button", { type: "button", class: "bell-btn", "aria-label": "การแจ้งเตือน", onclick: () => navigate("notifications") }, icon("bell"), el("span", { class: "bell-count", hidden: true })) : null,
            button("ออกจากระบบ", signOut, "ghost small logout-btn"),
            el("button", { class: "account-btn", "aria-label": "บัญชีของฉัน", "aria-haspopup": "dialog", onclick: accountSheet }, session.name.slice(0, 1)),
          ),
        ),
        el("main", { id: "main", class: "content", tabindex: -1 }),
      ),
    ),
  );
  current = menu.includes(current) ? current : menu[0];
  // A customer arriving from a storefront (?store=slug) lands directly in the booking flow.
  if (session.role === "customer" && new URLSearchParams(location.search).get("store") && menu.includes("booking")) current = "booking";
  trackUnsaved(document.querySelector("#main")); // the shell (and #main) is rebuilt on sign-in and business switch
  navigate(current);
  refreshPlanAccess(menu, personal);
  applyTheme();
  if (session.role === "customer" && menu.includes("notifications")) api("/notifications").then((rows) => {
    const n = (Array.isArray(rows) ? rows : []).filter((r) => !r.read_at).length, c = document.querySelector(".bell-count");
    if (c && n) { c.textContent = n > 9 ? "9+" : String(n); c.hidden = false; document.querySelector(".bell-btn")?.setAttribute("aria-label", `การแจ้งเตือน ${n} รายการที่ยังไม่อ่าน`); }
  }).catch(() => {});
}
// Tenant branding for the signed-in portal: colours, business name and logo. The FindFix logo and platform branding stay as they are.
async function applyTheme() {
  try {
    const theme = await api("/portal-theme");
    if (/^#[0-9A-Fa-f]{6}$/.test(theme.accent_color || "")) document.documentElement.style.setProperty("--blue", theme.accent_color);
    const name = document.querySelector(".tenant-name");
    if (name && theme.display_name) name.textContent = theme.display_name;
    if (name && theme.has_logo && !document.querySelector(".tenant-mark")) {
      const response = await fetch("/api/branding/logo", { credentials: "same-origin" });
      if (response.ok) {
        const img = el("img", { alt: "โลโก้ของกิจการ", src: URL.createObjectURL(await response.blob()), class: "tenant-logo" });
        name.replaceChildren(el("span", { class: "tenant-mark" }, img, theme.display_name || session.tenant_name));
      }
    }
  } catch { /* the default platform look stays */ }
}
// One account can belong to several businesses: after the password is verified the person picks which one to open.
// Deployment channel (server /api/public/release). Unknown = sign-up treated as closed (fail closed).
let release = { channel: "unknown", signup_open: false };
// SYS-01: sign-in, registration, invitation and business choice live in auth-screen.js.
function auth(mode = "login", inviteToken = null) {
  renderAuth(root, {
    mode, inviteToken, release,
    async onSignedIn(result, credentials, tenants) {
      setSession(await api("/session"));
      shell();
    },
  });
}
async function start() {
  const hash = location.hash;
  history.replaceState(null, "", location.pathname + location.search);
  // The release channel matters only for the sign-in screens: fetch it in parallel so a signed-in start is not delayed.
  const channel = fetch("/api/public/release", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => { if (v) release = v; })
    .catch(() => { /* unknown channel: sign-up stays closed */ });
  if (hash.startsWith("#invite=")) {
    await channel;
    auth("invite", hash.slice(8));
    return;
  }
  try {
    setSession(await api("/session"));
    shell();
  } catch {
    await channel;
    auth();
  }
}
start();
