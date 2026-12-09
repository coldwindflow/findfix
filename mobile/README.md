# FindFix mobile apps (FF-MOBILE-01)

One Capacitor 9 native shell, three store apps plus white-label builds. Every app loads the deployed FindFix web app
(`apps.json` `web_origin`), so backend, database, API, business logic and permissions are the web app's own. A web deploy reaches
the apps without a store release; a store release is needed only when the native shell changes (plugins, permissions, icon, version).

| App | Store id | Starts at | For |
|---|---|---|---|
| customer | `net.findfix.app` | `/` | customers |
| business | `net.findfix.business` | `/?app=business` | owner, admin, dispatcher, accountant |
| technician | `net.findfix.technician` | `/?app=technician` | a business's own technicians; partner technicians are linked to `/portal.html` |
| white-label | `net.findfix.wl.<slug>` | `/s/<slug>` | one business, only if `GET /api/public/mobile-brand/<slug>` allows it (published storefront + `branding` in its package) |

The server decides every permission; the app only tells a person signed in with another kind of account which app fits
(`public/native.js`). In-house technicians and partner technicians stay separate exactly as on the web.

## Native capabilities
`public/native.js` (inactive in a browser) gives the web app: edge-to-edge safe areas, Android back button, verified deep links
(`https://app.findfix.net/...` open in the app, other hosts ignored), push registration (`FindFixNative.pushToken()`), biometrics
(`biometricAvailable()`, `biometricUnlock()`), location (`position()`) and camera (`photo()`). Existing photo upload and map location
forms keep working through the browser APIs with the native permissions declared by `scripts/configure.js native`.

## Build (no Mac needed)
GitHub Actions, manual only: **Mobile Android build** (debug APK always; signed AAB + Play internal testing with secrets) and
**Mobile iOS build** (unsigned simulator compile always; TestFlight with secrets, Apple cloud-managed signing on the macOS runner).
Native projects are generated on the runner and never committed. Locally: `npm ci`, `node scripts/configure.js config --app business`,
`npx cap add android`, `node scripts/configure.js native`, `node scripts/configure.js icons`, `npx capacitor-assets generate --android --assetPath assets`.

## Secrets (GitHub repository secrets, never in the app or the repository)
- Android signing: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`
- Google Play: `PLAY_SERVICE_ACCOUNT_JSON` (the first upload of each app is made by hand in Play Console)
- Push (Android): `ANDROID_GOOGLE_SERVICES_JSON` (Firebase client file; its key is a public client identifier, not a secret)
- Apple: `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64` (App Store Connect API key, Admin role)
- Deep-link trust on the server (public values, deployment environment): `FINDFIX_ANDROID_CERT_SHA256`, `FINDFIX_APPLE_TEAM_ID`

## Not yet built
Server-side push (device-token storage and sending through FCM/APNs) waits for the Firebase project and APNs key. Screens that use
biometric unlock, native camera or GPS beyond the existing web forms are added with the features that need them.

## Before the first store submission (FF-V5-02 note)
The shells currently load the deployed web app through `server.url` (remote). Capacitor documents this as a development feature and store
review may treat a remote web wrapper strictly. Before publishing to the App Store or Google Play, move to a production-ready bundled frontend:
ship the built web assets inside the app (`webDir`), call the same FindFix API over HTTPS, and redesign authentication for a non-browser
origin (no reliance on SameSite=Strict cookies across origins: a short-lived token or an origin-bound session issued to the app, CSRF and CORS
limited to the app origin), keep the native bridge restricted to bundled code, and keep server-driven content updates for non-native changes.
This is a planned release task; nothing in the current apps or web deploys depends on it.
