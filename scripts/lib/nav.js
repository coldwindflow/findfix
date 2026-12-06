"use strict";
// Navigate like a person: use the visible menu button. On phones the bottom bar keeps three pinned pages plus "เพิ่มเติม" (a sheet listing every page); on the Partner/customer apps secondary pages are reached from the home or profile page.
async function go(page, label) {
  const nav = page.getByRole("navigation", { name: "เมนูหลัก" });
  // The shell renders after the session request; a person waits for the menu, so does the helper (a slow runner made this race visible).
  await nav.first().waitFor({ state: "visible", timeout: 20000 });
  const menu = nav.getByRole("button", { name: label, exact: true }).first();
  if (await menu.isVisible()) return menu.click();
  const more = nav.getByRole("button", { name: "เพิ่มเติม", exact: true });
  if (await more.isVisible()) {
    await more.click();
    const dialog = page.getByRole("dialog");
    await dialog.locator(".more-sheet").waitFor();
    const item = dialog.getByRole("button", { name: label, exact: true }).first();
    // Pages that need a higher plan sit behind one collapsed row in the sheet; a person opens it to reach them.
    const locked = dialog.locator("details.more-locked:not([open]) > summary").first();
    if (!(await item.isVisible()) && (await locked.count())) await locked.click();
    await item.waitFor();
    return item.click();
  }
  for (const hub of ["หน้าหลัก", "โปรไฟล์"]) {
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
