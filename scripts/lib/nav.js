"use strict";
// Navigate like a person: use the visible menu button. On phones the bottom bar keeps three pinned pages plus "เพิ่มเติม" (a sheet listing every page); on the Partner/customer apps secondary pages are reached from the home or profile page.
// FF-V2-B12 customer app: the four approved tabs name two pages differently (Account holds the profile and places; bookings are "การจอง").
const ALIASES = { "ข้อมูลและสถานที่": "บัญชี", "งานบริการ": "การจอง" };
async function go(page, label) {
  const nav = page.getByRole("navigation", { name: "เมนูหลัก" });
  await nav.first().waitFor({ state: "visible", timeout: 20000 });
  if (ALIASES[label] && !(await nav.getByRole("button", { name: label, exact: true }).first().isVisible()) && (await nav.getByRole("button", { name: ALIASES[label], exact: true }).first().isVisible()))
    label = ALIASES[label];
  // The shell renders after the session request; a person waits for the menu, so does the helper (a slow runner made this race visible).
  await nav.first().waitFor({ state: "visible", timeout: 20000 });
  const menu = nav.getByRole("button", { name: label, exact: true }).first();
  if (await menu.isVisible()) return menu.click();
  // Pages the plan does not include are offered in Upgrade Discovery (sidebar card on wider screens), under the same name.
  const card = page.locator(".sidebar .upgrade-card");
  if (await card.isVisible().catch(() => false)) {
    const offer = card.getByRole("button", { name: label, exact: true }).first();
    if (await offer.isVisible()) return offer.click();
    const all = card.getByRole("button", { name: /ดูทั้งหมด/ });
    if (await all.count()) {
      const before = await page.locator("dialog[open]").count();
      await all.click();
      const item = page.locator("dialog[open]").getByRole("button", { name: label, exact: true }).first();
      if (await item.count()) return item.click();
      if (await page.locator("dialog[open]").count() > before) await page.keyboard.press("Escape");
    }
  }
  const more = nav.getByRole("button", { name: "เพิ่มเติม", exact: true });
  if (await more.isVisible()) {
    await more.click();
    const dialog = page.getByRole("dialog");
    await dialog.locator(".more-sheet").waitFor();
    const rest = dialog.locator(".upgrade-section .upgrade-more[aria-expanded=false]");
    if (await rest.count()) await rest.click();
    const item = dialog.getByRole("button", { name: label, exact: true }).first();
    // Pages that need a higher plan sit behind one collapsed row in the sheet; a person opens it to reach them.
    const locked = dialog.locator("details.more-locked:not([open]) > summary").first();
    if (!(await item.isVisible()) && (await locked.count())) await locked.click();
    await item.waitFor();
    return item.click();
  }
  for (const hub of ["หน้าหลัก", "หน้าแรก", "บัญชี", "โปรไฟล์"]) {
    const entry = nav.getByRole("button", { name: hub, exact: true }).first();
    if (!(await entry.isVisible())) continue;
    await entry.click();
    await page.locator("#main h1").first().waitFor();
    const link = page.locator("#main").getByRole("button", { name: label, exact: true }).first();
    if (await link.count()) return link.click();
  }
  throw new Error(`No visible way to open "${label}"`);
}
module.exports = { go };
