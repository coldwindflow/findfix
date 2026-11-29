# Real-device UAT instructions (iPhone and Android) — NOT YET PERFORMED

Status: automated Chromium viewport tests exist (390 px); **no real device has been used**. Do not report real-device results until this checklist is executed on actual hardware and signed with device, OS and browser versions.

Environment: a staging copy on a device-reachable HTTPS origin with SYNTHETIC data only (no real customers). Service workers and "Add to Home Screen" need HTTPS; localhost works only on the same device.

Devices (minimum): one iPhone (Safari, current iOS and one version back) and one Android phone (Chrome, plus Samsung Internet if available). Test portrait and landscape; text size at default and at the largest accessibility size.

## A. Technician (login as a synthetic technician)
1. Open the app, add it to the home screen, relaunch from the icon: it opens full-screen with the FindFix logo; the home page "หน้าแรกช่าง" loads.
2. Next job shows time, channel, address; "นำทางไปยังลูกค้า" opens the phone's maps app with the destination (the only location use; no GPS tracking runs).
3. Incoming offer: accept, decline, and let one expire; the calendar updates; a conflicting booking is refused.
4. Job flow: confirm → travel → arrive/check-in → upload before/after photos from the camera → checklist → submit completion; the customer confirmation shows in the history.
5. Leave and availability toggles save and survive a reload.
6. Offline: switch to airplane mode and open the app: the shell opens; every action shows a connection error and NOTHING reports success; reconnect and retry works.
7. Logout, then reopen: no previous user's data is visible (caches are cleared on logout).

## B. Landing page and waitlist (synthetic entries only, collection switch on in staging)
1. Form usable one-handed; keyboards: email field shows the email keyboard; required consent blocks submission; success shows the one-time management code.
2. Referral link (`?ref=`) records attribution; a duplicate shows the same thank-you with no code.
3. Management panel: export downloads a file; withdrawal and deletion (with the in-page confirmation) work.

## C. Public directory
Filter, open a profile, view an approved portfolio image, send a report.

## D. Record
Device, OS, browser, build/commit, date, tester, pass/fail per step, screenshots. Failures become defects with the step number.
