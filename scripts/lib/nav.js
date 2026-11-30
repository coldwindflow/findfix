"use strict";
// Navigate like a person: use the visible menu button; on the mobile Partner/customer apps, secondary pages are reached from the home or profile page ("เมนูอื่น ๆ" / "เอกสารและหลังการขาย").
async function go(page, label) {
  const menu = page.getByRole("navigation").getByRole("button", { name: label, exact: true }).first();
  if (await menu.isVisible()) return menu.click();
  for (const hub of ["หน้าหลัก", "โปรไฟล์"]) {
    const entry = page.getByRole("navigation").getByRole("button", { name: hub, exact: true }).first();
    if (!(await entry.isVisible())) continue;
    await entry.click();
    await page.locator("#main h1").first().waitFor();
    const link = page.locator("#main").getByRole("button", { name: label, exact: true }).first();
    if (await link.count()) return link.click();
  }
  throw new Error(`No visible way to open "${label}"`);
}
module.exports = { go };
