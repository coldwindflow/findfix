import { el, button, field, form, toast, card, empty, roleName, modal, icon } from "./ui.js";
import { api, post, session, setSession } from "./api.js";
import { accessState } from "./access-state.js";
import { loadPlanAccess, PURCHASERS, upgradeList } from "./plan-access.js";
import { mountSetupBar, reopenGuide } from "./business-setup.js";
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
import { Icon as BusinessIcon } from "./ff-v2.js";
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
import { providerView } from "./customerhome.js";
import { customerHomeView, customerSearchView, customerAccountView } from "./customer-v2.js";
import {techHomeView, techCalendarView, techProfileView} from "./techhome.js";
if ("serviceWorker" in navigator) {
  const workers = navigator.serviceWorker;
  const workerURL = new URL("./sw.js", import.meta.url);
  const registerWorker = () => workers.register(workerURL, { scope: "/", updateViaCache: "none" }).then(registration => {
    // The browser can leave the previous shell in control after the new worker reaches waiting.
    // Activate only the worker for this page's asset graph, including an already installed worker.
    const installing = registration.installing;
    if (installing?.scriptURL === workerURL.href) installing.addEventListener("statechange", () => {
      if (installing.state === "installed") installing.postMessage("activate-shell");
    });
    if (registration.waiting?.scriptURL === workerURL.href) registration.waiting.postMessage("activate-shell");
  }).catch(() => {});
  if (workers.controller?.scriptURL === new URL("/sw.js", location.origin).href) {
    // Let the legacy worker finish handling the page load before replacing its root registration.
    const afterLoad = () => setTimeout(registerWorker, 100);
    if (document.readyState === "complete") afterLoad();
    else window.addEventListener("load", afterLoad, { once: true });
  } else registerWorker();
}
import {automationView, integrationsView} from "./automation.js";
import {growthView} from "./growth.js";
import {insightsView} from "./insights.js";
import {repHomeView, repJobsView, repAssetsView, repBillingView, repActivityView, corporateView} from "./rep.js";
const views = {custhome:customerHomeView,custsearch:customerSearchView,custaccount:customerAccountView,provider:providerView,techhome:techHomeView,techcalendar:techCalendarView,techprofile:techProfileView,automation:automationView,integrations:integrationsView,growth:growthView,insights:insightsView,rep:repHomeView,repjobs:repJobsView,repassets:repAssetsView,repbilling:repBillingView,repactivity:repActivityView,corporate:corporateView,b2b:b2bView,workforce:workforceView,claims:claimsView,network:networkView,analytics:analyticsView,inventory:inventoryView,branches:branchesView,leave:leaveView,storefront:storefrontView,subscription:subscriptionView,hours,notifications,finance:financeView,documents:documentsView,service:serviceView,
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
  custhome: ["⌂", "หน้าแรก"],
  custsearch: ["⌕", "ค้นหา"],
  custaccount: ["☺", "บัญชี"],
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
// Staff create a job from the same booking flow customers use; for them it is "สร้างงาน".
const STAFF = ["owner", "admin", "dispatcher"];
const BUSINESS_ROLES = [...STAFF, "accountant"];
const labelOf = (key) => (key === "booking" && STAFF.includes(session?.role) ? ["＋", "สร้างงาน"] : labels[key]);
const menus = {
  owner: [
    "dashboard",
    "calendar",
    "jobs",
    "booking",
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
    "booking",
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
  dispatcher: ["dashboard", "calendar", "jobs", "booking", "business", "team", "finance", "service", "branches", "inventory", "analytics", "b2b", "workforce", "claims", "network", "insights", "automation", "growth", "corporate", "notifications"],
  technician: ["techhome", "jobs", "techcalendar", "techprofile", "offers", "leave", "inventory", "workforce", "notifications"],
  customer: ["custhome", "custsearch", "jobs", "custaccount", "booking", "locations", "documents", "service", "claims", "notifications"],
  accountant: ["dashboard", "finance", "inventory", "analytics", "subscription", "automation", "notifications"],
  representative: ["rep", "repjobs", "repassets", "repbilling", "documents", "claims", "repactivity"],
};
const businessPath = /^#\/work\/([a-z]+)(?:\?(.*))?$/;
const routeValue = (value) => typeof value === "string" && /^[a-z-]{1,32}$/.test(value) ? value : undefined;
function routeFromHash() {
  const match = businessPath.exec(location.hash);
  if (!match || !BUSINESS_ROLES.includes(session?.role) || !menus[session.role]?.includes(match[1])) return null;
  const query = new URLSearchParams(match[2] || "");
  return { view: match[1], section: routeValue(query.get("tab")), params: { filter: routeValue(query.get("filter")) } };
}
function saveRoute(view, options, replace = false) {
  if (!BUSINESS_ROLES.includes(session?.role) || !menus[session.role]?.includes(view)) return;
  const q = new URLSearchParams();
  const section = routeValue(options.section), filter = routeValue(options.params?.filter);
  if (section) q.set("tab", section);
  if (view === "jobs" && filter && filter !== "all") q.set("filter", filter);
  const hash = `#/work/${view}${q.size ? "?" + q : ""}`;
  if (location.hash === hash) return;
  history[replace ? "replaceState" : "pushState"](null, "", hash);
}
let activeRoute = {};
window.addEventListener("popstate", async () => {
  if (!BUSINESS_ROLES.includes(session?.role) || !document.querySelector(".app-shell")) return;
  const route = routeFromHash();
  await navigate(route?.view || menus[session.role][0], { ...route, fromHistory: true });
});
export async function navigate(view = current, options = {}) {
  // Fix B: leaving a page with unsaved input asks first (menu, shortcuts, guide buttons and re-renders all pass through here).
  if (!(await leaveAllowed())) {
    if (options.fromHistory) saveRoute(current, activeRoute, true);
    return;
  }
  if (view !== current) document.querySelector("#toast").textContent = "";
  current = view;
  activeRoute = options;
  saveRoute(view, options, options.replace || options.fromHistory);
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
    window.dispatchEvent(new Event("ffv2:route")); // FF-V2-B12: decorative motion never survives a route change
    const viewCtx = { navigate, session, section: options.section, params: options.params, from: view, plan: planAccess,
      isCurrent: () => version === renderVersion,
      saveFilter(filter) {
        if (version !== renderVersion) return;
        activeRoute = { ...options, params: { ...options.params, filter } };
        saveRoute(view, activeRoute, true);
      },
    };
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
      label: labelOf(view)?.[1],
      // Only roles that can change the plan are pointed at plans (an accountant can read billing but cannot buy).
      openPlans: PURCHASERS.includes(session.role) ? () => navigate("subscription") : null,
      retry: () => navigate(view, options),
    });
    if (version === renderVersion) main.replaceChildren(state);
  }
}
// FINDFIX-SYS02-FOUNDER-PX-V2 WP03 commercial navigation. Daily work first (overview, calendar, jobs, create a job), then the groups an
// owner thinks in. Pages the plan does not include are not mixed into these groups: for roles that can change the plan they appear in
// Upgrade Discovery (icon, function, one-line benefit, the real plan, a way to the page that explains it); roles that cannot buy do not
// see them at all. Locks come from the backend (plan-access.js); the API enforces them regardless.
const navigationGroups = [
  ["งานประจำวัน", ["dashboard", "calendar", "jobs", "booking"]],
  ["ลูกค้าและบริการ", ["business", "catalog", "storefront"]],
  ["ทีมช่าง", ["team", "workforce", "branches"]],
  ["ตั้งค่ากิจการ", ["settings", "hours", "notifications"]],
  ["การเงินและเอกสาร", ["finance", "inventory", "analytics"]],
  ["หลังการขาย", ["service", "claims", "growth"]],
  ["เครื่องมือเพิ่มเติม", ["corporate", "b2b", "insights", "network", "automation", "integrations", "subscription"]],
];
let planAccess = { status: "pending", locked: {}, partial: {}, upgrades: [] };
let planAccessToken = 0;
const lockedKey = (key) => Boolean(planAccess.locked[key]);
const menuGroups = (menu) => navigationGroups.map(([title, keys]) => [title, keys.filter((key) => menu.includes(key) && !lockedKey(key))]);
const personalNavigation = {
  technician: { primary: ["techhome", "jobs", "techcalendar", "techprofile"], label: "Partner" },
  customer: { primary: ["custhome", "custsearch", "jobs", "custaccount"], label: "ลูกค้า" },
};
// Mobile app shell: overview, calendar, create a job and jobs stay in the bottom bar; everything else opens from "เพิ่มเติม".
function pinnedKeys(menu) {
  const preferred = ["dashboard", "calendar", "booking", "jobs"].filter(key => menu.includes(key));
  return preferred.length >= 3 ? preferred : menu.slice(0, 3);
}
// Upgrade Discovery is shown only to roles that can change the plan, and only for features a self-service plan really includes.
const discoverable = () => (PURCHASERS.includes(session.role) ? planAccess.upgrades || [] : []);
const openUpgrade = (u) => { document.querySelector("dialog[open]")?.close(); navigate(u.page, { section: u.section }); };
function upgradeDialog() {
  const items = discoverable();
  const dialog = modal("ฟีเจอร์ในแพ็กเกจที่สูงขึ้น", el("div", { class: "stack upgrade-sheet" },
    el("p", { class: "hint" }, "แตะรายการเพื่อดูรายละเอียดของฟีเจอร์นั้น ข้อมูลและงานเดิมของกิจการใช้ต่อได้ตามเดิม"),
    upgradeList(items, openUpgrade),
    button("ดูแพ็กเกจและราคา", () => { dialog.close(); navigate("subscription"); }, "primary")));
  return dialog;
}
// Upgrade discovery follows daily tools in the same scroll container.
function upgradeCard() {
  const items = discoverable();
  if (!items.length) return el("div", { class: "upgrade-card", hidden: true });
  return el("section", { class: "upgrade-card", "aria-labelledby": "upgrade-card-title" },
    el("p", { class: "upgrade-card-title", id: "upgrade-card-title" }, "★ ปลดล็อกฟีเจอร์ธุรกิจ"),
    upgradeList(items.slice(0, 3), openUpgrade, { compact: true }),
    el("button", { type: "button", class: "upgrade-more", "aria-haspopup": "dialog", onclick: upgradeDialog }, `ดูทั้งหมด ${items.length} ฟีเจอร์ ›`));
}
const businessIcons = {
  dashboard: "dashboard", calendar: "calendar", jobs: "briefcase", booking: "plus", business: "customers",
  catalog: "pricing-tag", storefront: "storefront", corporate: "business", b2b: "document-approved",
  team: "team", workforce: "wrench", branches: "business", settings: "settings", hours: "clock",
  notifications: "notification", finance: "financial-report", inventory: "warehouse", analytics: "analytics",
  service: "shield", claims: "flag", growth: "revenue-growth", insights: "activity",
  network: "partnership", automation: "workflow", integrations: "server", subscription: "credit-card",
};
const businessNavIcon = key => BusinessIcon(businessIcons[key] || "list", { size: 20 });
function moreSheet(menu) {
  const grouped = STAFF.includes(session.role);
  const groups = grouped ? menuGroups(menu) : [[null, menu.filter((key) => !lockedKey(key))]];
  const pinned = pinnedKeys(menu);
  const item = (key) => el("button", { class: "more-item", "data-more": key, onclick: () => { dialog.close(); navigate(key); } },
    el("span", { class: "nav-icon", "aria-hidden": true }, BUSINESS_ROLES.includes(session.role) ? businessNavIcon(key) : labelOf(key)[0]), labelOf(key)[1]);
  const section = ([title, keys]) => el("section", {}, title ? el("h3", {}, title) : null, el("div", { class: "more-grid" }, keys.map(item)));
  const ups = discoverable();
  const rest = ups.slice(4);
  const restList = rest.length ? upgradeList(rest, openUpgrade) : null;
  if (restList) restList.hidden = true;
  const showRest = rest.length ? el("button", { type: "button", class: "upgrade-more", "aria-expanded": "false", onclick: (e) => { restList.hidden = !restList.hidden; e.currentTarget.setAttribute("aria-expanded", String(!restList.hidden)); e.currentTarget.textContent = restList.hidden ? `ดูอีก ${rest.length} ฟีเจอร์` : "ย่อรายการ"; } }, `ดูอีก ${rest.length} ฟีเจอร์`) : null;
  const discovery = ups.length ? el("section", { class: "upgrade-section", "aria-labelledby": "upgrade-title" },
    el("div", { class: "row spread" }, el("h3", { id: "upgrade-title" }, "★ ปลดล็อกด้วยแพ็กเกจที่สูงขึ้น"), el("button", { type: "button", class: "link-btn", onclick: () => { dialog.close(); navigate("subscription"); } }, "ดูแพ็กเกจ")),
    upgradeList(ups.slice(0, 4), openUpgrade), restList, showRest) : null;
  // pages already in the bottom bar are not repeated in the sheet
  const body = groups.map(([title, keys]) => [title, keys.filter((k) => !pinned.includes(k))]).filter(([, keys]) => keys.length).map(section);
  const dialog = modal("เมนูทั้งหมด", el("div", { class: "more-sheet" }, ...[...body, discovery].filter(Boolean)));
  return dialog;
}
// Phone-app tab icons for the Partner and customer apps (line icons that look the same on every device).
const navIcons = { custhome: "home", booking: "plus-circle", jobs: "list", locations: "user", techhome: "home", techcalendar: "calendar", techprofile: "user" };
// FF-V2-B12: the customer app tab bar uses the approved functional icons (home / search / calendar / account; filled variant for the active tab).
const v2NavIcons = { custhome: "home", custsearch: "search", jobs: "calendar", custaccount: "account" };
const v2NavLabels = { jobs: "การจอง" }; // customer app wording of the approved tab (staff keep "งานบริการ")
function v2Tabs(nav) {
  if (session.role !== "customer") return;
  import("./ff-v2.js").then(({ Icon }) => {
    for (const b of nav.querySelectorAll("[data-nav]")) {
      const name = v2NavIcons[b.dataset.nav], slot = b.querySelector(".nav-icon");
      if (name && slot) slot.replaceChildren(Icon(name, { size: 24 }), Icon(name, { size: 24, filled: true }));
      if (name && slot) slot.classList.add("ffv2-tab-icon");
    }
  }).catch(() => {});
}
function appNavigation(menu, personal) {
  const pinned = personal ? [] : pinnedKeys(menu);
  const pick = key => el("button", { "data-nav": key, class: pinned.includes(key) ? "nav-pin" : undefined, "aria-current": key === current ? "page" : "false", onclick: () => navigate(key) },
    el("span", { class: "nav-icon", "aria-hidden": true }, !personal && BUSINESS_ROLES.includes(session.role) ? businessNavIcon(key)
      : personal && navIcons[key] ? icon(navIcons[key]) : labelOf(key)[0]), el("span", { class: "nav-label" }, (session.role === "customer" && v2NavLabels[key]) || labelOf(key)[1]));
  const group = (links, title, className = "nav-group") => links.length
    ? el("div", { class: className }, title ? el("p", { class: "nav-caption" }, title) : null, links.map(pick))
    : null;
  const grouped = STAFF.includes(session.role);
  const sections = personal
    ? [group(personal.primary, null, "nav-primary"), group(menu.filter(key => !personal.primary.includes(key)), null, "nav-secondary")]
    : grouped ? menuGroups(menu).map(([title, keys]) => group(keys, title))
    : [group(menu.filter(key => !lockedKey(key)))];
  const more = personal ? null : el("button", { class: "nav-more", "aria-haspopup": "dialog", onclick: () => moreSheet(menu) },
    el("span", { class: "nav-icon", "aria-hidden": true }, BusinessIcon("menu", { size: 20 })), "เพิ่มเติม");
  const nav = el("nav", { class: "nav", "aria-label": "เมนูหลัก", "data-plan-access": personal ? undefined : planAccess.status, "data-pins": personal ? undefined : pinned.length }, sections.filter(Boolean), personal ? null : upgradeCard(), more);
  v2Tabs(nav);
  return nav;
}
async function signOut() {
  if (!(await confirmLeave())) return;
  try {
    await post("/logout", {});
    clearUnsaved(); // signed out for real: the draft is no longer protected (a failed sign-out keeps it guarded)
    if (businessPath.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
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
  const incoming = await api("/session");
  if (incoming.tenant_id !== session?.tenant_id) {
    current = "dashboard";
    activeRoute = {};
    if (businessPath.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }
  setSession(incoming);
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
  // WP02: the setup guide can always be opened again from here after it was closed (owner/admin)
  const guide = ["owner", "admin"].includes(session.role) ? el("button", { type: "button", class: "acct-item", "data-reopen-guide": "", onclick: () => { dialog.close(); reopenGuide(); navigate("dashboard"); } }, icon("list"), el("span", {}, "คู่มือตั้งค่ากิจการ")) : null;
  body.append(...[head, current, others, guide, logout].filter(Boolean));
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
  planAccess = { status: "pending", locked: {}, partial: {}, upgrades: [] };
  planAccessToken++;
  root.replaceChildren(
    el(
      "div",
      { class: "app-shell", "data-role": session.role },
      el(
        "aside",
        { class: "sidebar" },
        el("div", { class: "brand-wrap" },
          el("img", { src: "/assets/v2/brand/findfix-logo-horizontal-320.png", srcset: "/assets/v2/brand/findfix-logo-horizontal-320.png 320w, /assets/v2/brand/findfix-logo-horizontal-640.png 640w", sizes: "160px", alt: "FindFix", class: "brand ffv2-brand", width: 160, height: 56 }),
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
            el("div", { class: "mobile-title" }, el("img", { src: "/assets/v2/brand/findfix-logo-horizontal-320.png", srcset: "/assets/v2/brand/findfix-logo-horizontal-320.png 320w, /assets/v2/brand/findfix-logo-horizontal-640.png 640w", sizes: "160px", alt: "FindFix", width: 92, height: 32 }), el("span", {}, personal?.label || "กิจการ")),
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
  const route = routeFromHash();
  navigate(route?.view || current, { ...route, replace: true });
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
  if (!businessPath.test(hash)) history.replaceState(null, "", location.pathname + location.search);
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
  const wants = new URLSearchParams(location.search).get("signup");
  try {
    setSession(await api("/session"));
    shell();
  } catch {
    // FF-V5-02: a visitor without any business context (no ?login, ?signup, ?app, ?store or invitation) starts at the public Marketplace;
    // business, technician and customer sign-in stays here at /?login.
    if (!location.search) { location.replace("/marketplace.html"); return; }
    await channel;
    auth(wants === "business" ? "register" : "login");
  }
}
start();
