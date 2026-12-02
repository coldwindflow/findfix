"use strict";
// Shared in-page audit: structural accessibility checks plus WCAG 2 text-colour contrast, computed from rendered styles. Extracted from the M06 journey for reuse.
async function auditPage(page) {
  await page.locator("h1").first().waitFor();
  await page.waitForLoadState("networkidle");
  const r = await page.evaluate(() => {
    const out = [], visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    const name = (e) => (e.getAttribute("aria-label") || e.textContent || "").trim() || (e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby"))?.textContent.trim()) || "";
    if (document.querySelectorAll("main").length !== 1) out.push("expected exactly one <main>");
    if (!document.documentElement.lang) out.push("missing <html lang>");
    for (const b of document.querySelectorAll("button,[role=button],a[href]")) if (visible(b) && !name(b) && !b.querySelector("img[alt]")) out.push("control without an accessible name: " + b.outerHTML.slice(0, 80));
    for (const i of document.querySelectorAll("input:not([type=hidden]),select,textarea")) if (visible(i) && !(i.closest("label") || i.getAttribute("aria-label") || i.getAttribute("aria-labelledby") || (i.id && document.querySelector(`label[for="${i.id}"]`)))) out.push("form control without a label: " + i.outerHTML.slice(0, 80));
    for (const m of document.querySelectorAll("img")) if (!m.hasAttribute("alt")) out.push("image without alt");
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id), dup = ids.filter((v, i) => ids.indexOf(v) !== i);
    if (dup.length) out.push("duplicate ids: " + [...new Set(dup)].join(","));
    for (const t of document.querySelectorAll("table")) if (visible(t) && [...t.querySelectorAll("th")].some((th) => !th.getAttribute("scope"))) out.push("table header without scope");
    let last = 0;
    for (const hd of document.querySelectorAll("main h1,main h2,main h3,main h4,#main h1,#main h2,#main h3,#main h4")) { const l = Number(hd.tagName[1]); if (last && l > last + 1) out.push(`heading level jumps h${last} to h${l}: ${hd.textContent.slice(0, 40)}`); last = l; }
    if (!document.querySelector("h1")) out.push("no h1");
    // Every open dialog needs a heading. Focus must be inside the TOP-MOST modal dialog (stacked native modals make the ones below inert, so focus cannot and must not be there).
    const open = [...document.querySelectorAll("dialog[open]")];
    for (const d of open) if (!d.querySelector("h2")) out.push("dialog without heading");
    if (open.length && !open.at(-1).contains(document.activeElement)) out.push("focus is outside the open dialog");
    // contrast
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.backgroundImage !== "none") return null; const c = parse(cs.backgroundColor); if (c && c.a >= 0.99) return c; if (c && c.a > 0) return { r: c.r, g: c.g, b: c.b, a: 1 }; } return { r: 255, g: 255, b: 255, a: 1 }; };
    let checked = 0, skipped = 0;
    const seen = new Set();
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el) || ["SCRIPT", "STYLE", "OPTION", "svg", "path"].includes(el.tagName)) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || Number(cs.opacity) < 0.5 && false) continue;
      const fg = parse(cs.color), bg = bgOf(el);
      if (!fg || !bg) { skipped++; continue; }
      const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700, large = size >= 24 || (size >= 18.66 && bold);
      const need = large ? 3 : 4.5;
      checked++;
      const disabled = el.closest("[disabled],fieldset:disabled");
      if (ratio < need && !disabled) { const k = `${cs.color}|${cs.backgroundColor}|${el.className}`; if (!seen.has(k)) { seen.add(k); out.push(`low contrast ${ratio.toFixed(2)}:1 (<${need}) for "${el.textContent.trim().slice(0, 30)}" ${cs.color} on ${bg.r},${bg.g},${bg.b}`); } }
    }
    return { out, checked, skipped };
  });

  return r;
}
module.exports = { auditPage };
