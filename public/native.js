// FF-MOBILE-01: the bridge between the FindFix web app and the native app shells (mobile/, Capacitor). In a normal browser this file does
// nothing. Inside a FindFix app the deployed web app runs unchanged (same backend, API and permissions) and gains: safe areas, the Android
// back button, deep links that stay inside FindFix, a role/app mismatch notice, and helpers for push, biometrics, location and camera.
// No secret or API key lives in the app or here: every request is the same session-authenticated call the website makes.
const cap = globalThis.Capacitor;
const native = Boolean(cap?.isNativePlatform?.());
const call = (plugin, method, options = {}) => cap.nativePromise(plugin, method, options);
const has = (plugin) => Boolean(cap?.PluginHeaders?.some((h) => h.name === plugin));
// The shell appends "FindFixApp/<variant>" to the user agent (mobile/scripts/configure.js).
export const appVariant = native ? (/FindFixApp\/(customer|business|technician|brand)\b/.exec(navigator.userAgent)?.[1] || null) : null;
const ROLES = { customer: ["customer"], business: ["owner", "admin", "dispatcher", "accountant"], technician: ["technician"] };
const APP_NAME = { customer: "แอป FindFix (ลูกค้า)", business: "แอป FindFix Business (เจ้าของกิจการ)", technician: "แอป FindFix ช่าง" };
const appFor = (role) => Object.keys(ROLES).find((k) => ROLES[k].includes(role));

export const FindFixNative = {
  available: native,
  platform: native ? cap.getPlatform() : "web",
  variant: appVariant,
  has,
  // Push: asks permission, registers with APNs/FCM and resolves with the device token. Storing the token on the server and sending
  // notifications need the Firebase/APNs project of the Founder (not configured yet), so nothing is sent from here.
  async pushToken() {
    if (!native || !has("PushNotifications")) return null;
    const p = await call("PushNotifications", "requestPermissions");
    if (p.receive !== "granted") return null;
    return new Promise((resolve, reject) => {
      cap.addListener("PushNotifications", "registration", (t) => resolve(t.value));
      cap.addListener("PushNotifications", "registrationError", (e) => reject(new Error(e?.error || "PUSH_REGISTRATION_FAILED")));
      call("PushNotifications", "register").catch(reject);
    });
  },
  // Biometrics only unlock the app on this device; they never replace the server session or its permissions.
  async biometricAvailable() { return native && has("BiometricAuthNative") ? Boolean((await call("BiometricAuthNative", "checkBiometry")).isAvailable) : false; },
  async biometricUnlock(reason = "ยืนยันตัวตนเพื่อเปิด FindFix") {
    await call("BiometricAuthNative", "internalAuthenticate", { reason, cancelTitle: "ยกเลิก", allowDeviceCredential: true, iosFallbackTitle: "ใช้รหัสเครื่อง", androidTitle: "FindFix", androidSubtitle: reason, androidConfirmationRequired: false });
    return true;
  },
  // Location and camera: the native permission prompt, then the result. The web app's own forms (photo upload, map location) also keep
  // working through the standard browser APIs, which the shell grants with the same permissions.
  async position() {
    if (!native || !has("Geolocation")) return new Promise((ok, no) => navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }), no, { enableHighAccuracy: true, timeout: 15000 }));
    const p = await call("Geolocation", "getCurrentPosition", { enableHighAccuracy: true, timeout: 15000 });
    return { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
  },
  async photo() {
    if (!native || !has("Camera")) return null;
    const r = await call("Camera", "getPhoto", { quality: 80, resultType: "dataUrl", source: "PROMPT", width: 1600, correctOrientation: true, saveToGallery: false });
    return r.dataUrl;
  },
};
globalThis.FindFixNative = FindFixNative;

function viewportCover() {
  const m = document.querySelector('meta[name="viewport"]');
  if (m && !/viewport-fit=cover/.test(m.content)) m.content += ",viewport-fit=cover";
}
// Deep links (https://app.findfix.net/... opened from a message or a web page) open inside the app; any other host is ignored.
function deepLinks() {
  cap.addListener("App", "appUrlOpen", ({ url }) => {
    try { const u = new URL(url); if (u.origin === location.origin) location.assign(u.pathname + u.search + u.hash); } catch { /* not a FindFix link */ }
  });
  cap.addListener("App", "backButton", ({ canGoBack }) => {
    const open = document.querySelector("dialog[open]");
    if (open) open.close(); else if (canGoBack) history.back(); else call("App", "exitApp");
  });
}
// Each app is for its own roles. The server enforces permissions whatever the app; this only tells a person who signed in with another
// kind of account which app to use (a partner technician belongs to the partner portal, not to a business's team).
async function roleNotice() {
  if (!ROLES[appVariant] || location.pathname !== "/") return;
  let s = null;
  try { const r = await fetch("/api/session", { credentials: "same-origin" }); if (r.ok) s = await r.json(); } catch { return; }
  if (!s && appVariant === "technician") return partnerLink();
  if (!s?.role || ROLES[appVariant].includes(s.role)) return;
  const right = appFor(s.role);
  const note = document.createElement("div");
  note.className = "ff-native-role"; note.setAttribute("role", "status");
  note.textContent = right ? `บัญชีนี้เป็นบัญชีสำหรับ${APP_NAME[right]} ใช้งานต่อได้ แต่เมนูอาจไม่ตรงกับแอปนี้` : "บัญชีนี้ใช้งานต่อได้ แต่ไม่ใช่บัญชีของแอปนี้";
  document.body.prepend(note);
}
// Technician app, signed out: a business's own technicians sign in here; partner technicians (independent, no shop) use the partner portal.
function partnerLink() {
  const add = () => {
    const box = document.querySelector(".au-public");
    if (!box || box.querySelector("[data-partner-portal]")) return Boolean(box);
    const a = document.createElement("a"); a.href = "/portal.html"; a.dataset.partnerPortal = ""; a.textContent = "ช่างพาร์ทเนอร์: เข้าสู่ระบบที่พอร์ทัลเครือข่าย";
    box.append(a); return true;
  };
  if (add()) return;
  const mo = new MutationObserver(() => { if (add()) mo.disconnect(); });
  mo.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => mo.disconnect(), 15000);
}

if (native) {
  const root = document.documentElement;
  root.classList.add("ff-native", `ff-native--${cap.getPlatform()}`);
  if (appVariant) root.dataset.app = appVariant;
  viewportCover();
  deepLinks();
  if (has("SplashScreen")) call("SplashScreen", "hide").catch(() => {});
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", roleNotice, { once: true }); else roleNotice();
}
