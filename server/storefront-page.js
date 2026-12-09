"use strict";
// FF-V5-02: the public storefront as the business's own profile page (FINDFIX SIGNATURE WHITE PREMIUM; an original FindFix layout).
// Everything shown comes from the storefront projection: services with real prices/options/warranty/tags, approved portfolio, the shop's own
// posts, REAL followers and reviews from its Marketplace profile (none invented: "ยังไม่มีรีวิว" when there are none), contacts, hours, areas.
// Server-rendered HTML, no inline script or style (strict CSP); behaviour (share, sign-up when open) is in public/store.js.
const DAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const baht = (n) => new Intl.NumberFormat("th-TH", { style: "currency", currency: "THB", maximumFractionDigits: 0 }).format(n / 100);
const minutes = (m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const thaiDate = (d) => new Date(d).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" });
const THEMES = ["white", "navy", "green"];

function hoursRows(layer) {
  if (!layer) return [];
  return [1, 2, 3, 4, 5, 6, 0].map((d) => {
    const rule = layer[`w${d}`];
    if (!rule) return [DAYS[d], "ตามที่ร้านแจ้ง"];
    if (!rule.regular?.length) return [DAYS[d], "ปิด"];
    return [DAYS[d], rule.regular.map(([a, b]) => (a === 0 && b === 1440 ? "เปิดตลอด 24 ชั่วโมง" : `${minutes(a)}–${minutes(b)}`)).join(", ")];
  });
}
function priceLine(v) {
  if (v.price_kind === "QUOTE_ONLY") return "ประเมินราคาก่อนรับงาน";
  if (v.price_satang === null || v.price_satang === undefined) return "สอบถามราคากับร้าน";
  return v.price_kind === "FIXED" ? baht(v.price_satang) : `เริ่มต้น ${baht(v.price_satang)}`;
}
const durationText = (m) => (m >= 60 ? `ประมาณ ${Math.floor(m / 60)} ชม.${m % 60 ? ` ${m % 60} นาที` : ""}` : m > 0 ? `ประมาณ ${m} นาที` : "");

/**
 * @param info storefront projection (+ regions as Thai labels)
 * @param origin public origin
 * @param opts { prefix, testData, bookingOpen, brandAllowed, preview, assets: { logo, cover } }
 */
function renderStorefront(info, origin, opts = {}) {
  const prefix = opts.prefix || "";
  const b = info.branding, s = info.settings, m = info.marketplace || null;
  const name = b.display_name || info.name, handle = info.username || info.slug;
  const url = `${origin}/s/${encodeURIComponent(handle)}`;
  const title = s.meta_title || `${name}${s.headline ? " – " + s.headline : ""}`;
  const description = s.meta_description || s.description.slice(0, 160) || b.tagline || `บริการจาก ${name}`;
  const theme = THEMES.includes(s.theme) ? s.theme : "white";
  const hideBrand = Boolean(s.hide_platform_brand && opts.brandAllowed);
  const logoUrl = opts.assets?.logo || `/s/${encodeURIComponent(handle)}/logo`;
  const coverUrl = opts.assets?.cover || `/s/${encodeURIComponent(handle)}/cover`;
  const ld = { "@context": "https://schema.org", "@type": "LocalBusiness", name, url, description, ...(b.contact_phone ? { telephone: b.contact_phone } : {}), ...(b.address ? { address: b.address } : {}), ...(b.has_logo ? { image: `${url}/logo` } : {}) };
  const hours = hoursRows(info.hours);
  const reviews = !opts.testData && m?.reviews ? m.reviews : null;
  const mpProfile = m ? `/marketplace.html#/p/${encodeURIComponent(m.slug)}` : null;
  const initial = esc(Array.from(name.trim())[0] || "F");
  const chips = [
    opts.testData ? `<span class="sf-chip sf-chip--test" data-test-data="true">ข้อมูลทดสอบ</span>` : "",
    m?.verified && !opts.testData ? `<span class="sf-chip sf-chip--verified">ตรวจสอบแล้วโดย FindFix</span>` : "",
    reviews ? `<span class="sf-chip" data-reviews="${reviews.count}">★ ${Number(reviews.average).toFixed(1)} (${reviews.count} รีวิว)</span>` : `<span class="sf-chip sf-chip--muted" data-reviews="0">ยังไม่มีรีวิว</span>`,
    m ? `<span class="sf-chip" data-followers="${Number(m.followers)}">ผู้ติดตาม ${Number(m.followers).toLocaleString("th-TH")}</span>` : "",
  ].join("");
  const contacts = [
    b.contact_phone ? `<a class="ffv2-btn ffv2-btn--primary ffv2-press" href="tel:${esc(b.contact_phone.replace(/[^0-9+]/g, ""))}">โทร ${esc(b.contact_phone)}</a>` : "",
    b.contact_email ? `<a class="ffv2-btn ffv2-btn--ghost ffv2-press" href="mailto:${esc(b.contact_email)}">อีเมล</a>` : "",
    m ? `<a class="ffv2-btn ffv2-btn--ghost ffv2-press" href="${esc(mpProfile)}" data-follow>ติดตาม / ขอใบเสนอราคา</a>` : "",
    `<button type="button" class="ffv2-btn ffv2-btn--ghost ffv2-press" data-share="${esc(url)}" data-share-title="${esc(name)}">แชร์หน้าร้าน</button>`,
  ].join("");
  const services = info.services.map((v) => `<li class="sf-service" data-service>
  <div class="sf-service__head"><h3>${esc(v.name)}</h3>${v.category ? `<span class="sf-chip">${esc(v.category)}</span>` : ""}</div>
  ${v.description ? `<p>${esc(v.description)}</p>` : ""}
  <p class="sf-service__price" data-price>${esc(priceLine(v))}</p>
  <ul class="sf-facts">${durationText(v.duration_min) ? `<li>${esc(durationText(v.duration_min))}</li>` : ""}${v.warranty ? `<li data-warranty>รับประกัน ${Number(v.warranty.period_days)} วัน</li>` : ""}${(v.options || []).length ? `<li data-options>ตัวเลือก: ${v.options.map(esc).join(", ")}</li>` : ""}</ul>
  ${(v.tags || []).length ? `<p class="sf-tags">${v.tags.map((t) => `<span>#${esc(t)}</span>`).join("")}</p>` : ""}
</li>`).join("");
  const portfolio = (m?.portfolio || []).map((p) => `<li class="sf-work"><div class="sf-work__imgs">${(p.images || []).slice(0, 3).map((id) => `<img src="/api/public/providers/${esc(encodeURIComponent(m.slug))}/images/${esc(id)}" alt="${esc(p.title)}" loading="lazy" width="320" height="240">`).join("")}</div><h3>${esc(p.title)}</h3>${p.description ? `<p>${esc(p.description)}</p>` : ""}${p.done_on ? `<small>${esc(thaiDate(p.done_on))}</small>` : ""}</li>`).join("");
  const posts = (info.posts || []).map((p) => `<li class="sf-post"><time datetime="${esc(p.at)}">${esc(thaiDate(p.at))}</time><p>${esc(p.body)}</p></li>`).join("");
  const booking = opts.bookingOpen && s.signup_enabled && info.booking_enabled
    ? `<section class="sf-card" aria-labelledby="sf-book"><h2 id="sf-book">ส่งคำขอจองกับร้าน</h2><p data-booking="request">สมัครเป็นลูกค้าร้านเพื่อดูเวลาว่างและส่งคำขอจอง ร้านเป็นผู้ยืนยันนัดหมายและจัดทีมช่างให้ เวลาที่เลือกจะถูกกันไว้ระหว่างรอร้านยืนยัน</p>
<form id="store-signup" class="form" novalidate><label class="field">ชื่อ<input name="name" autocomplete="name" required></label><label class="field">อีเมล<input name="email" type="email" autocomplete="email" required></label><label class="field">รหัสผ่าน (12 ตัวขึ้นไป)<input name="password" type="password" autocomplete="new-password" minlength="12" required></label><p id="store-error" class="error" role="alert"></p><button class="ffv2-btn ffv2-btn--primary" type="submit">สมัครและส่งคำขอจอง</button></form></section>`
    : `<section class="sf-card" aria-labelledby="sf-book" data-booking="confirm-first"><h2 id="sf-book">นัดหมายกับร้าน</h2><p>ร้านเป็นผู้ยืนยันทุกนัดหมาย ${m ? "ส่งคำขอใบเสนอราคาผ่าน FindFix หรือติดต่อร้านโดยตรง" : b.contact_phone || b.contact_email ? "ติดต่อร้านโดยตรงเพื่อนัดหมาย" : "ร้านนี้ยังไม่เปิดรับนัดหมายออนไลน์ในขณะนี้"}</p>
<p class="sf-actions">${m ? `<a class="ffv2-btn ffv2-btn--primary ffv2-press" href="${esc(mpProfile)}">ขอใบเสนอราคา</a>` : ""}<a class="ffv2-btn ffv2-btn--ghost ffv2-press" href="/?store=${esc(encodeURIComponent(info.slug))}">ลูกค้าเดิม เข้าสู่ระบบ</a></p></section>`;
  const nav = [["sf-services", "บริการ"], portfolio && ["sf-work", "ผลงาน"], ["sf-posts", "โพสต์"], ["sf-reviews", "รีวิว"], ["sf-info", "ข้อมูลร้าน"]].filter(Boolean);
  return `<!doctype html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}"><meta name="robots" content="${opts.preview ? "noindex,nofollow" : "index,follow"}"><link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${esc(url)}">${b.has_cover ? `<meta property="og:image" content="${esc(url)}/cover">` : b.has_logo ? `<meta property="og:image" content="${esc(url)}/logo">` : ""}
<link rel="stylesheet" href="${prefix}/styles.css"><link rel="stylesheet" href="${prefix}/ff-v2.css"><link rel="stylesheet" href="${prefix}/storefront-page.css">${opts.brandAllowed ? `<link rel="stylesheet" href="/s/${esc(encodeURIComponent(handle))}/theme.css">` : ""}
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
<script type="module" src="${prefix}/store.js" data-slug="${esc(info.slug)}"></script><script type="module" src="${prefix}/native.js"></script></head>
<body class="store sf sf-theme-${theme}">
${opts.preview ? `<p class="sf-preview" role="status" data-preview>ตัวอย่างหน้าร้าน${info.published ? "" : " (ยังไม่เผยแพร่ ลูกค้ายังมองไม่เห็น)"}</p>` : ""}
<header class="sf-top">${hideBrand ? `<span class="sf-top__name">${esc(name)}</span>` : `<a href="/marketplace.html" class="sf-top__brand"><img src="${prefix}/assets/v2/brand/findfix-logo-horizontal-320.png" alt="FindFix" width="104" height="36"></a>`}
<nav class="sf-tabs" aria-label="ส่วนของหน้าร้าน">${nav.map(([id, label]) => `<a href="#${id}">${label}</a>`).join("")}</nav></header>
<main class="sf-main" id="main">
<section class="sf-hero" aria-labelledby="sf-name">
 <div class="sf-cover">${b.has_cover ? `<img src="${esc(coverUrl)}" alt="" width="1200" height="400" fetchpriority="high">` : `<img class="sf-cover__geo" src="${prefix}/assets/v2/hero/hero-all-home-brand-geometry.svg" alt="" aria-hidden="true">`}</div>
 <div class="sf-profile">
  <div class="sf-avatar">${b.has_logo ? `<img src="${esc(logoUrl)}" alt="โลโก้ ${esc(name)}" width="96" height="96">` : `<span aria-hidden="true">${initial}</span>`}</div>
  <div class="sf-ident"><h1 id="sf-name">${esc(name)}</h1><p class="sf-handle">@${esc(handle)}</p>${b.tagline ? `<p class="sf-tagline">${esc(b.tagline)}</p>` : ""}<p class="sf-chips">${chips}</p></div>
  <p class="sf-actions">${contacts}</p>
 </div>
 ${s.headline || s.description ? `<div class="sf-about">${s.headline ? `<h2>${esc(s.headline)}</h2>` : ""}${s.description ? `<p>${esc(s.description)}</p>` : ""}</div>` : ""}
</section>
<section id="sf-services" class="sf-section" aria-labelledby="sf-services-h"><h2 id="sf-services-h">บริการ</h2>${services ? `<ul class="sf-services">${services}</ul>` : `<p class="sf-empty">ร้านยังไม่ได้เพิ่มบริการ</p>`}</section>
${portfolio ? `<section id="sf-work" class="sf-section" aria-labelledby="sf-work-h"><h2 id="sf-work-h">ผลงาน</h2><ul class="sf-works">${portfolio}</ul></section>` : ""}
<section id="sf-posts" class="sf-section" aria-labelledby="sf-posts-h"><h2 id="sf-posts-h">โพสต์</h2>${posts ? `<ul class="sf-posts">${posts}</ul>` : `<p class="sf-empty">ยังไม่มีโพสต์</p>`}</section>
<section id="sf-reviews" class="sf-section" aria-labelledby="sf-reviews-h"><h2 id="sf-reviews-h">รีวิว</h2>${reviews ? `<p>คะแนนเฉลี่ย <strong>${Number(reviews.average).toFixed(1)}</strong> จาก ${reviews.count} รีวิวของงานที่ทำเสร็จจริงผ่าน FindFix ${mpProfile ? `<a href="${esc(mpProfile)}">อ่านรีวิว</a>` : ""}</p>` : `<p class="sf-empty">ยังไม่มีรีวิว รีวิวมาจากลูกค้าที่ใช้บริการเสร็จจริงผ่าน FindFix เท่านั้น</p>`}</section>
<div class="sf-grid">
<section id="sf-info" class="sf-card" aria-labelledby="sf-info-h"><h2 id="sf-info-h">ข้อมูลร้าน</h2>
${b.address ? `<p><strong>ที่อยู่</strong> ${esc(b.address)}</p>` : ""}${info.regions.length ? `<p data-areas><strong>พื้นที่ให้บริการ</strong> ${info.regions.map(esc).join(", ")}</p>` : ""}
${hours.length ? `<dl class="sf-hours">${hours.map(([d, h]) => `<dt>${esc(d)}</dt><dd>${esc(h)}</dd>`).join("")}</dl>` : ""}
${!b.contact_phone && !b.contact_email && !b.address ? `<p class="sf-empty">ร้านนี้ยังไม่เผยแพร่ช่องทางติดต่อ</p>` : ""}</section>
${booking}
</div>
</main>
<footer class="sf-foot">${hideBrand ? "" : `<p>หน้าร้านบน <a href="/marketplace.html">FindFix</a> · การจองทุกครั้งเป็นการจองกับร้านโดยตรง</p>`}</footer>
</body></html>`;
}
module.exports = { renderStorefront, priceLine, hoursRows };
