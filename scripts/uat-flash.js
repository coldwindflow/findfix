"use strict";
// FINDFIX-UAT-001: development-only. Urgent (Flash Job) offers live for only 5 minutes, so the seeded one has expired by acceptance time.
// This creates a FRESH urgent booking for the synthetic customer through the real API (real login, real availability, real offer fan-out) and marks the synthetic technicians ready.
// Requires the acceptance app (npm run uat:start). Prints what to do next; nothing is sent outside this machine.
const crypto = require("node:crypto");
const ORIGIN = `http://127.0.0.1:${process.env.UAT_APP_PORT || "3285"}`;
const PW = "Synthetic-password-123";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(ORIGIN)) throw new Error("loopback only");
const call = async (method, p, body, s) => {
  const r = await fetch(ORIGIN + p, { method, headers: { "Content-Type": "application/json", Origin: ORIGIN, "Idempotency-Key": crypto.randomUUID(), ...(s ? { Cookie: s.cookie, "X-CSRF-Token": s.csrf } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, cookie: r.headers.get("set-cookie")?.split(";")[0] };
};
const login = async (email) => { const r = await call("POST", "/api/login", { email, password: PW }); if (r.status >= 300) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.data)}`); return { cookie: r.cookie, csrf: r.data.csrf_token }; };
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
(async () => {
  for (const e of ["uat-p1-tech@example.test", "uat-tech2@example.test", "uat-tech3@example.test"]) await call("POST", "/api/technicians/ready", { ready: true }, await login(e));
  const owner = await login("uat-p1@example.test"), cust = await login("uat-customer1@example.test");
  const profile = (await call("GET", "/api/sites", undefined, cust)).data[0];
  const services = (await call("GET", "/api/services", undefined, owner)).data;
  const svc = services.find((s) => s.name === "ซ่อมแอร์น้ำหยด/ไม่เย็น") || services[0];
  for (let n = 5; n < 20; n++) {
    const items = [{ service_id: svc.id, quantity: 1 }];
    const q = await call("POST", "/api/availability", { date: day(n), items }, cust);
    if (q.status >= 300) continue;
    const job = await call("POST", "/api/jobs", { date: day(n), minute: 1080, site_id: profile.id, items, quote_fingerprint: q.data.quote_fingerprint, mode: "urgent" }, cust);
    if (job.status < 300) { console.log(`Urgent job ${job.data.id} created for ${day(n)} (state ${job.data.state}). Offers last 5 minutes: sign in as uat-p1-tech@example.test (or uat-tech2 / uat-tech3) and open "งานด่วนที่เสนอ" now.`); return; }
  }
  throw new Error("no free urgent slot found in the next 15 days");
})().catch((e) => { console.error(e.message); process.exit(1); });
