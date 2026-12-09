#!/usr/bin/env node
"use strict";
// FF-MOBILE-01: builds one FindFix app from the shared native shell. Run in mobile/:
//   node scripts/configure.js config  --app customer|business|technician [--brand <storefront-slug>] [--origin https://app.findfix.net] [--version 1.0.0] [--build 1]
//   npx cap add android|ios            (native project generated fresh by CI, never committed)
//   node scripts/configure.js native   (permissions, deep links, version, entitlements into the generated projects)
//   node scripts/configure.js icons    (approved FindFix icon, or the business logo for a white-label build) then npx capacitor-assets generate
// The app loads the deployed FindFix web app (server.url): backend, database, API and business logic stay shared, a web deploy reaches the
// apps without a store release, and the app carries no secret: no API key, token or password is ever written into the configuration.
const fs = require("node:fs");
const path = require("node:path");
const HERE = path.join(__dirname, "..");
const APPS = JSON.parse(fs.readFileSync(path.join(HERE, "apps.json"), "utf8"));
const STATE = path.join(HERE, ".build.json");
const args = (argv) => { const o = {}; for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; return o; };
const fail = (m) => { throw new Error(m); };
const FORBIDDEN = /(secret|password|passwd|private[_-]?key|api[_-]?key|token|credential)/i;

function assertNoSecrets(obj) {
  const walk = (v, p) => {
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (FORBIDDEN.test(k)) fail(`refusing to write a secret-like key into the app: ${p}${k}`); walk(x, `${p}${k}.`); }
    else if (typeof v === "string" && FORBIDDEN.test(v) && /[=:]/.test(v)) fail(`refusing to write a secret-like value into the app: ${p}`);
  };
  walk(obj, "");
}
async function brandOf(origin, slug, fetchImpl = fetch) {
  if (!/^[a-z0-9][a-z0-9-]{2,49}$/.test(slug)) fail("invalid --brand slug");
  const r = await fetchImpl(`${origin}/api/public/mobile-brand/${slug}`);
  if (r.status === 404) fail(`white-label is not available for "${slug}": the storefront must be published and its package must include branding`);
  if (!r.ok) fail(`brand lookup failed (${r.status})`);
  return r.json();
}
async function buildConfig(o, fetchImpl) {
  const origin = String(o.origin || APPS.web_origin).replace(/\/$/, "");
  const u = new URL(origin);
  if (u.protocol !== "https:" && !(o.dev && ["10.0.2.2", "localhost", "127.0.0.1"].includes(u.hostname))) fail("--origin must be https (http only with --dev for an emulator)");
  const version = String(o.version || "1.0.0"), build = Number(o.build || 1);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !Number.isInteger(build) || build < 1) fail("--version x.y.z and --build N (positive integer)");
  let app;
  if (o.brand) {
    const b = await brandOf(origin, String(o.brand), fetchImpl);
    app = { variant: "brand", appId: `${APPS.white_label.appIdPrefix}.${b.slug.replace(/-/g, "_")}`, name: String(b.name).slice(0, 30), start: b.start_path, accent: b.accent_color, logo: b.logo };
  } else {
    const a = APPS.apps[o.app] || fail(`--app must be one of ${Object.keys(APPS.apps).join(", ")}`);
    app = { variant: o.app, appId: a.appId, name: a.name, start: a.start };
  }
  const config = {
    appId: app.appId,
    appName: app.name,
    webDir: "www",
    appendUserAgent: `FindFixApp/${app.variant}`,
    server: { url: origin + app.start, cleartext: Boolean(o.dev && u.protocol === "http:"), errorPath: "offline.html" },
    android: { allowMixedContent: false, webContentsDebuggingEnabled: Boolean(o.dev) },
    ios: { contentInset: "never", limitsNavigationsToAppBoundDomains: false },
    plugins: {
      SystemBars: { insetsHandling: "native", initialViewportFitValueHint: "cover", style: "LIGHT" },
      SplashScreen: { launchAutoHide: true, launchShowDuration: 1200, backgroundColor: "#ffffff", showSpinner: false },
      PushNotifications: { presentationOptions: ["badge", "sound", "alert"] },
    },
  };
  assertNoSecrets(config);
  return { config, state: { ...app, origin, host: u.host, version, build } };
}
function patchAndroid(st) {
  const dir = path.join(HERE, "android/app");
  if (!fs.existsSync(dir)) return false;
  const mf = path.join(dir, "src/main/AndroidManifest.xml");
  let m = fs.readFileSync(mf, "utf8");
  const perms = ["android.permission.INTERNET", "android.permission.CAMERA", "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION", "android.permission.POST_NOTIFICATIONS", "android.permission.USE_BIOMETRIC"];
  for (const p of perms) if (!m.includes(`"${p}"`)) m = m.replace("</manifest>", `    <uses-permission android:name="${p}" />\n</manifest>`);
  if (!m.includes("android.hardware.location.gps")) m = m.replace("</manifest>", `    <uses-feature android:name="android.hardware.location.gps" android:required="false" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />\n</manifest>`);
  if (!m.includes('android:autoVerify="true"')) {
    const filter = `\n            <intent-filter android:autoVerify="true">\n                <action android:name="android.intent.action.VIEW" />\n                <category android:name="android.intent.category.DEFAULT" />\n                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="https" android:host="${st.host.replace(/:\d+$/, "")}" />\n            </intent-filter>`;
    m = m.replace(/(<intent-filter>\s*<action android:name="android.intent.action.MAIN" \/>[\s\S]*?<\/intent-filter>)/, `$1${filter}`);
    if (!m.includes('android:autoVerify="true"')) fail("could not add the deep-link intent filter to AndroidManifest.xml");
  }
  fs.writeFileSync(mf, m);
  const gradle = path.join(dir, "build.gradle");
  let g = fs.readFileSync(gradle, "utf8");
  g = g.replace(/versionCode \d+/, `versionCode ${st.build}`).replace(/versionName "[^"]*"/, `versionName "${st.version}"`);
  // Release signing only from CI-provided environment (GitHub secrets -> files on the runner); never stored in the repository.
  if (!g.includes("findfixRelease")) {
    g = g.replace(/android \{/, `android {\n    signingConfigs {\n        findfixRelease {\n            if (System.getenv("FINDFIX_KEYSTORE_FILE")) {\n                storeFile file(System.getenv("FINDFIX_KEYSTORE_FILE"))\n                storePassword System.getenv("FINDFIX_KEYSTORE_PASSWORD")\n                keyAlias System.getenv("FINDFIX_KEY_ALIAS")\n                keyPassword System.getenv("FINDFIX_KEY_PASSWORD")\n            }\n        }\n    }`);
    g = g.replace(/buildTypes \{\s*release \{/, (s) => `${s}\n            if (System.getenv("FINDFIX_KEYSTORE_FILE")) signingConfig signingConfigs.findfixRelease`);
  }
  fs.writeFileSync(gradle, g);
  return true;
}
function patchIos(st) {
  const dir = path.join(HERE, "ios/App/App");
  if (!fs.existsSync(dir)) return false;
  const plist = path.join(dir, "Info.plist");
  let p = fs.readFileSync(plist, "utf8");
  const usage = {
    NSCameraUsageDescription: "ใช้กล้องเพื่อถ่ายรูปงานและหลักฐานการให้บริการ",
    NSPhotoLibraryUsageDescription: "เลือกรูปจากคลังภาพเพื่อแนบกับงาน",
    NSPhotoLibraryAddUsageDescription: "บันทึกรูปที่ถ่ายจาก FindFix",
    NSLocationWhenInUseUsageDescription: "ใช้ตำแหน่งเพื่อหาบริการใกล้คุณและนำทางไปยังสถานที่ทำงาน",
    NSFaceIDUsageDescription: "ใช้ Face ID เพื่อเปิดแอป FindFix อย่างปลอดภัย",
  };
  for (const [k, v] of Object.entries(usage)) if (!p.includes(`<key>${k}</key>`)) p = p.replace(/<dict>/, `<dict>\n\t<key>${k}</key>\n\t<string>${v}</string>`);
  fs.writeFileSync(plist, p);
  fs.writeFileSync(path.join(dir, "App.entitlements"), `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyLists/1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>aps-environment</key>\n\t<string>production</string>\n\t<key>com.apple.developer.associated-domains</key>\n\t<array>\n\t\t<string>applinks:${st.host.replace(/:\d+$/, "")}</string>\n\t</array>\n</dict>\n</plist>\n`);
  const pbx = path.join(HERE, "ios/App/App.xcodeproj/project.pbxproj");
  let x = fs.readFileSync(pbx, "utf8");
  if (!x.includes("CODE_SIGN_ENTITLEMENTS")) x = x.replace(/(INFOPLIST_FILE = App\/Info.plist;)/g, "CODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n\t\t\t\t$1");
  x = x.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${st.version};`).replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${st.build};`);
  fs.writeFileSync(pbx, x);
  return true;
}
async function icons(st, fetchImpl = fetch) {
  const sharp = require("sharp");
  const out = path.join(HERE, "assets");
  fs.mkdirSync(out, { recursive: true });
  let icon;
  if (st.variant === "brand") {
    if (!st.logo) fail("the business has no logo on its storefront: upload one before a white-label build");
    const r = await fetchImpl(st.origin + st.logo);
    if (!r.ok) fail(`logo download failed (${r.status})`);
    const logo = await sharp(Buffer.from(await r.arrayBuffer())).resize(760, 760, { fit: "inside" }).png().toBuffer();
    icon = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: "#ffffff" } }).composite([{ input: logo, gravity: "centre" }]).png().toBuffer();
  } else {
    icon = fs.readFileSync(path.join(HERE, "resources/findfix-app-icon-master.png")); // approved B00 app icon, checksum-tested
  }
  fs.writeFileSync(path.join(out, "icon-only.png"), icon);
  const mark = await sharp(icon).resize(640, 640).png().toBuffer();
  fs.writeFileSync(path.join(out, "splash.png"), await sharp({ create: { width: 2732, height: 2732, channels: 4, background: "#ffffff" } }).composite([{ input: mark, gravity: "centre" }]).png().toBuffer());
}
async function main(argv) {
  const [cmd, ...rest] = argv; const o = args(rest);
  if (cmd === "config") {
    const { config, state } = await buildConfig(o);
    fs.writeFileSync(path.join(HERE, "capacitor.config.json"), JSON.stringify(config, null, 2) + "\n");
    fs.writeFileSync(path.join(HERE, "www/retry.js"), `document.getElementById("retry").href = ${JSON.stringify(config.server.url)};\n`); // offline page: "try again" reopens FindFix
    fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");
    console.log(`configured ${state.appId} "${state.name}" -> ${config.server.url} (${state.version} build ${state.build})`);
  } else if (cmd === "native" || cmd === "icons") {
    const st = JSON.parse(fs.readFileSync(STATE, "utf8"));
    if (cmd === "icons") { await icons(st); console.log("icons ready in mobile/assets"); return; }
    console.log(`android: ${patchAndroid(st) ? "patched" : "not present"}; ios: ${patchIos(st) ? "patched" : "not present"}`);
  } else fail("usage: configure.js config|native|icons [options]");
}
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { buildConfig, assertNoSecrets, patchAndroid, patchIos };
