"use strict";
// Review probes F: consumer bridge, Marketplace award/booking concurrency, cross-actor isolation.
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("probe F", async () => {
  const h = await harness(); const out = []; const rec = (k, v) => out.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, hdr) => { const r = await req(m, p, b, s, hdr); if (r.status >= 300) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  const sess = (r) => ({ cookie: r.cookie, csrf: r.data.csrf_token });
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "rvf", second: true });
    const P = Object.fromEntries(fx.providers.map((p) => [p.key, p])), cat = fx.categories.aircon;
    const svcId = (await (await fetch(`${process.env.APP_ORIGIN}/api/public/providers/${P.p1.slug}/services`)).json()).services;
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'review') ON CONFLICT DO NOTHING", [P.p1.tenant.id]);
    const s1 = P.p1.tenant.service;
    await ok("PUT", `/api/marketplace/services/${s1.id}`, { mode: "BOTH", published: true, category_id: cat, headline: "x", price_kind: "FIXED" }, P.p1.tenant.owner);
    const pubs = (await (await fetch(`${process.env.APP_ORIGIN}/api/public/providers/${P.p1.slug}/services`)).json()).services; const pub = pubs[0];
    const mkConsumer = async (n) => sess(await req("POST", "/api/network/register", { email: `rvf-c${n}@example.test`, password: PASSWORD, name: "C" + n, role: "consumer" }));
    const c1 = await mkConsumer(1), c2 = await mkConsumer(2), c3 = await mkConsumer(3);
    // ---- booking through the instant lane + bridge
    const date = day(4), body = { provider_slug: P.p1.slug, service: pub.id, date, quantity: 1 };
    const av = await ok("POST", "/api/consumer/instant/availability", body, c1, NET); const slot = av.slots[1];
    const book = (s, extra = {}) => req("POST", "/api/consumer/instant/book", { ...body, minute: slot.minute, quote_fingerprint: av.quote_fingerprint, after_hours_satang: slot.after_hours_satang, contact_name: "N", contact_phone: "0811110000", address: "1 x", ...extra }, s, NET);
    // race: two consumers + the owner's own booking of the same slot/technician
    const own = async () => { const items = [{ service_id: s1.id, quantity: 1 }]; const q = await ok("POST", "/api/availability", { date, items }, P.p1.tenant.owner); const tech = (await ok("GET", "/api/technicians", undefined, P.p1.tenant.owner))[0]; return req("POST", "/api/jobs", { date, minute: slot.minute, site_id: (await ok("POST", "/api/sites", { name: "S", address: "x", customer_id: (await ok("POST", "/api/customers", { name: "walk" }, P.p1.tenant.owner)).id }, P.p1.tenant.owner)).id, customer_id: (await admin.query("SELECT id FROM customers WHERE tenant_id=$1 AND name='walk' LIMIT 1", [P.p1.tenant.id])).rows[0].id, items, quote_fingerprint: q.quote_fingerprint, technician_id: tech.user_id || tech.id }, P.p1.tenant.owner); };
    const race = await Promise.all([book(c1), book(c2), own()]);
    rec("F1 same slot: 2 instant consumers + owner booking (statuses)", race.map((r) => r.status).sort());
    rec("F1 jobs occupying the slot", (await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND state<>'CANCELLED' AND start_at=($2::date + $3*interval '1 minute') AT TIME ZONE 'Asia/Bangkok'", [P.p1.tenant.id, date, slot.minute])).rows[0].n);
    // ---- bridge
    const winner = race.findIndex((r, i) => i < 2 && r.status === 201) === 0 ? c1 : c2; const loser = winner === c1 ? c2 : c1;
    rec("F2 bridge without membership (consumer 3)", (await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, c3, NET)).status);
    rec("F2 bridge to other tenant's provider (member of p1 only)", (await req("POST", "/api/consumer/bridge", { provider_slug: P.p6.slug }, winner, NET)).status);
    rec("F2 bridge unauthenticated", (await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, undefined, NET)).status);
    const br = await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, winner, NET); rec("F2 bridge member", br.status);
    const bridged = { cookie: br.cookie, csrf: br.data?.csrf_token };
    const probes = [["GET", "/api/customers"], ["GET", "/api/technicians"], ["GET", "/api/finance/summary?from=" + day(-30) + "&to=" + day(30)], ["GET", "/api/documents"], ["POST", "/api/crm/import", { source_label: "x", rows: [{ name: "x" }] }], ["GET", "/api/inventory/items"], ["GET", "/api/compensation-records"], ["PUT", "/api/finance-settings", { legal_name: "x" }], ["POST", "/api/invitations", { email: "x@example.test", role: "owner" }], ["GET", "/api/memberships"], ["GET", "/api/audit"]];
    const bad = []; for (const [m, p, b] of probes) { const r = await req(m, p, b, bridged); if (r.status < 300) bad.push(`${m} ${p} -> ${r.status} ${JSON.stringify(r.data).slice(0, 120)}`); }
    rec("F2 bridged customer session on staff endpoints (2xx = problem)", bad);
    const jobsB = await req("GET", "/api/jobs", undefined, bridged); rec("F2 bridged session sees jobs", (jobsB.data || []).length);
    const ownerJobs = (await admin.query("SELECT id,customer_id FROM jobs WHERE tenant_id=$1", [P.p1.tenant.id])).rows; rec("F2 tenant jobs total vs visible to bridged consumer", { total: ownerJobs.length, visible: (jobsB.data || []).length });
    const brL = await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, loser, NET); rec("F2 loser bridge", brL.status);
    // bridged session of the other consumer cannot read the winner's job
    const winnerJob = (await admin.query("SELECT j.id FROM jobs j JOIN engagements e ON e.id=j.engagement_id WHERE j.tenant_id=$1 LIMIT 1", [P.p1.tenant.id]).catch(() => ({ rows: [] }))).rows[0] || ownerJobs[0];
    if (brL.status === 201) rec("F2 other consumer's bridged session reads job of the winner", (await req("GET", `/api/jobs/${winnerJob.id}`, undefined, { cookie: brL.cookie, csrf: brL.data.csrf_token })).status);
    // cookie from the bridge used on a different tenant's API? (same host, tenant fixed by session)
    rec("F2 bridged cookie on p6 data (customers of p6 via owner path)", (await req("GET", "/api/customers", undefined, bridged)).status);
    // ---- award concurrency
    const rq = await ok("POST", "/api/consumer/requests", { mode: "OPEN_REQUEST", category_id: cat, title: "ติดตั้งแอร์ 1 เครื่อง รีวิว", region_code: "bangkok", contact_name: "คุณทดสอบ", contact_phone: "0811110000", address_text: "1 ถนนสมมติ" }, c3, NET);
    const q1 = await ok("POST", `/api/network/requests/${rq.id}/quotations`, { price_satang: 100000, duration_min: 60 }, P.p2.session, NET);
    const q2 = await ok("POST", `/api/network/requests/${rq.id}/quotations`, { price_satang: 90000, duration_min: 60 }, P.p3.session, NET).catch(async () => ok("POST", `/api/network/requests/${rq.id}/quotations`, { price_satang: 90000, duration_min: 60 }, P.p1.tenant.owner));
    rec("F3 other consumer selects on c3's request", (await req("POST", `/api/consumer/requests/${rq.id}/select`, { quotation_id: q1.id }, c1, NET)).status);
    const sel = await Promise.all([q1, q2, q1, q2].map((q) => req("POST", `/api/consumer/requests/${rq.id}/select`, { quotation_id: q.id }, c3, NET)));
    rec("F3 4 parallel selects (2 quotations)", sel.map((r) => r.status).sort());
    rec("F3 awards/engagements created for the request", (await admin.query("SELECT (SELECT count(*) FROM engagements WHERE request_id=$1)::int e, (SELECT count(*) FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id WHERE e.request_id=$1 AND a.status IN ('AWARDED','ACCEPTED'))::int a", [rq.id])).rows[0]);
    const aw = (await admin.query("SELECT a.id, p.owner_tenant_id FROM engagement_awards a JOIN engagements e ON e.id=a.engagement_id JOIN provider_profiles p ON p.id=a.provider_id WHERE e.request_id=$1 AND a.status='AWARDED'", [rq.id])).rows[0];
    if (aw) {
      const winnerSession = aw.owner_tenant_id ? P.p1.tenant.owner : P.p2.session; const hdr = aw.owner_tenant_id ? {} : NET;
      rec("F3 wrong provider answers the award", (await req("POST", `/api/network/awards/${aw.id}/respond`, { accept: true }, aw.owner_tenant_id ? P.p2.session : P.p1.tenant.owner, aw.owner_tenant_id ? NET : {})).status);
      const rr = await Promise.all([1, 2, 3].map(() => req("POST", `/api/network/awards/${aw.id}/respond`, { accept: true }, winnerSession, hdr)));
      rec("F3 3 parallel acceptances by the right provider", rr.map((r) => r.status).sort());
      rec("F3 contact disclosed to the other (losing) provider", (await req("GET", `/api/network/awards/${aw.id}/contact`, undefined, aw.owner_tenant_id ? P.p2.session : P.p1.tenant.owner, aw.owner_tenant_id ? NET : {})).status);
    } else rec("F3 no award row found", "skip");
    // ---- public listing leaks
    const pubList = JSON.stringify(await (await fetch(`${process.env.APP_ORIGIN}/api/public/providers`)).json());
    rec("F4 public directory exposes tenant ids/e-mails/phones", { tenant_id: pubList.includes(P.p1.tenant.id), email: /@example\.test/.test(pubList), phone: /0800000000/.test(pubList) });
    rec("F4 unpublished draft provider listed", pubList.includes("ร่างที่ยังไม่เผยแพร่"));
  } catch (e) { out.push("PROBE ERROR " + e.message.slice(0, 400)); } finally { console.log("PROBE-OUTPUT\n" + out.join("\n")); await admin.end(); await h.close(); }
});
