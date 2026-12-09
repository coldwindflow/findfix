"use strict";
// FF-V5-02: the Founder's rule is that every booking is confirmed by the shop (FF-V5-03 builds the pending request with a temporary capacity
// hold). Until then the PUBLIC paths that would confirm a booking on the shop's behalf are closed: Marketplace instant booking and storefront
// self sign-up into booking. The code stays (FF-V5-03 reuses the engine); a deployment opens it only with FINDFIX_PUBLIC_INSTANT_BOOKING=open.
// Shop-invited customers keep their existing OWN customer app.
const publicInstantBooking = () => process.env.FINDFIX_PUBLIC_INSTANT_BOOKING === "open";
module.exports = { publicInstantBooking };
