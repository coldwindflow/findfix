"use strict";
// FINDFIX-UAT-001: development-only. Starts the application on the acceptance database (findfix_uat, port 3285) and the acceptance center (port 3290).
// Same server, same authentication: nothing is bypassed. Run `npm run uat:setup` and `npm run uat:seed` once before.
const { assertDevelopmentOnly, start } = require("./uat-center");
assertDevelopmentOnly();
const APP_PORT = process.env.UAT_APP_PORT || "3285";
const DB_NAME = process.env.UAT_DB_NAME || "findfix_uat";
if (!/^findfix_uat[a-z0-9_]*$/.test(DB_NAME)) throw new Error("UAT_DB_NAME must be findfix_uat or findfix_uat_*");
for (const k of ["DATABASE_URL", "MIGRATION_DATABASE_URL"]) { const u = new URL(process.env[k]); u.pathname = "/" + DB_NAME; process.env[k] = u.href; }
process.env.PORT = APP_PORT;
process.env.APP_ORIGIN = `http://127.0.0.1:${APP_PORT}`;
require("../server/main.js");
start().then(() => console.log(`Acceptance center: http://127.0.0.1:${process.env.UAT_CENTER_PORT || 3290}/  (application: ${process.env.APP_ORIGIN})`)).catch((e) => { console.error(e.message); process.exit(1); });
