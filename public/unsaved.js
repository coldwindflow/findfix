// SYS02-PX-UAT-CLOSURE Fix B: one unsaved-changes guard for the whole app shell.
// - Pages opt in with [data-guard-unsaved] (business settings, working hours, storefront). Inside them, a person's input marks the nearest
//   scope ([data-dirty-scope], a form or a .card) with data-dirty. Controls that save at once (or only browse) carry [data-no-dirty].
// - A section that the server confirmed saved dispatches "ff:saved"; only that section's mark is cleared, other drafts stay marked.
// - Leaving (menu, shortcuts, guide buttons, business switch, sign out) asks once: "กลับไปแก้ไขต่อ" or "ออกจากหน้าโดยไม่บันทึก".
//   Nothing is saved automatically and nothing is cleared before the person decides. Reload / closing the tab uses beforeunload.
import { el, button, modal } from "./ui.js";

const scopeOf = (n) => n?.closest?.("[data-dirty-scope], form, .card") || null;
const tracked = new WeakSet();
export function trackUnsaved(main) {
  if (tracked.has(main)) return;
  tracked.add(main);
  const mark = (e) => {
    const t = e.target;
    if (!t?.closest?.("[data-guard-unsaved]") || t.closest("[data-no-dirty]")) return;
    scopeOf(t)?.setAttribute("data-dirty", "");
  };
  main.addEventListener("input", mark);
  main.addEventListener("change", mark);
  main.addEventListener("ff:saved", (e) => {
    const t = e.target;
    const scope = t?.matches?.("[data-dirty-scope], form, .card") ? t : scopeOf(t);
    scope?.removeAttribute("data-dirty");
  });
}
// Reload or closing the tab: the browser shows its own generic prompt (pages cannot set the text).
if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; } });
export const hasUnsaved = () => Boolean(document.querySelector("#main [data-dirty]"));
export const clearUnsaved = () => document.querySelectorAll("#main [data-dirty]").forEach((n) => n.removeAttribute("data-dirty"));
let asking = null;
// One dialog at a time (a second request while it is open waits for the same answer: no stacked warnings).
export function confirmDiscard() {
  if (asking) return asking;
  asking = new Promise((resolve) => {
    let answer = false;
    const dialog = modal("คุณมีข้อมูลที่ยังไม่ได้บันทึก", el("div", { class: "stack" },
      el("p", {}, "ข้อมูลที่แก้ไขในหน้านี้ยังไม่ได้บันทึก หากออกจากหน้า ข้อมูลที่แก้ไขจะหายไป"),
      el("div", { class: "row" },
        button("กลับไปแก้ไขต่อ", () => { answer = false; dialog.close(); }, "primary"),
        button("ออกจากหน้าโดยไม่บันทึก", () => { answer = true; dialog.close(); }))));
    dialog.setAttribute("data-unsaved-dialog", "");
    dialog.addEventListener("close", () => resolve(answer), { once: true });
  }).finally(() => { asking = null; });
  return asking;
}
// Asks only; keeps the marks. For actions that can still fail or be cancelled after the answer (switching business needs a password,
// signing out needs the server): the caller clears the marks with clearUnsaved() only once the action really happened.
export async function confirmLeave() {
  return !hasUnsaved() || (await confirmDiscard());
}
// true when it is fine to leave: nothing unsaved, or the person chose to discard (then the marks are cleared so no second prompt follows).
// Used by navigate(), which always completes once allowed.
export async function leaveAllowed() {
  if (!hasUnsaved()) return true;
  if (!(await confirmDiscard())) return false;
  clearUnsaved();
  return true;
}
