"use strict";
// Session cookies carry `Secure` whenever the application's public origin is https. Decided per response from the app that handles it (createApp sets res.locals.secureCookies),
// so several app instances in one process (tests) cannot influence each other. Local development over http stays usable.
module.exports = { secureAttr: (res) => (res && res.locals && res.locals.secureCookies ? "; Secure" : "") };
