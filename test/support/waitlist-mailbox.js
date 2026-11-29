"use strict";
// Test-only transport for the existing OTP boundary. Capture synthetic deliveries in memory.
const { otp } = require("../../server/integrations");
module.exports = function waitlistMailbox() {
  const codes = new Map();
  let latest;
  otp.register({ name: "local-test-mailbox", async send(message) {
    if (message.purpose !== "waitlist_contact") throw new Error("Unexpected OTP purpose");
    codes.set(message.challenge_id, message.code);
    latest = message.code;
  } });
  return {
    codeFor(id) { return codes.get(id); },
    async submit(h, body) {
      const path = "/api/public/waitlist";
      const result = await h.request("POST", path, body);
      const id = result.data.challenge_id;
      if (!id) return result;
      return h.request("POST", path, { ...body, challenge_id: id, code: codes.get(id) });
    },
    async confirmPage(page) {
      const input = page.getByLabel("รหัสยืนยันช่องทางติดต่อ");
      await input.waitFor();
      await input.fill(latest);
      await input.press("Enter");
    },
    close() { otp.clear(); codes.clear(); latest = undefined; },
  };
};
