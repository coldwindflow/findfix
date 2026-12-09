"use strict";
// FF-V5-03: every customer booking (Marketplace, storefront, own customer app, invited customer, mobile app) is a REQUEST the shop confirms
// (createBooking writes state REQUESTED with a temporary capacity hold; server/booking-requests.js holds the shop's decision). The public
// paths that FF-V5-02 closed are open again on that basis. FINDFIX_PUBLIC_BOOKING=closed remains an operations switch that closes the
// public request paths (Marketplace booking and storefront sign-up into booking) without a release.
const publicInstantBooking = () => process.env.FINDFIX_PUBLIC_BOOKING !== "closed";
module.exports = { publicInstantBooking };
