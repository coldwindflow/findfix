const fs = require("fs");
function patch(file, pairs) {
  let t = fs.readFileSync(file, "utf8");
  for (const [a, b] of pairs) { if (!t.includes(a)) throw new Error(file + ": missing " + a.slice(0, 80)); t = t.replace(a, () => b); }
  fs.writeFileSync(file, t);
}
const imp = (file) => {
  let t = fs.readFileSync(file, "utf8");
  if (t.includes("supportVisual")) return;
  const m = t.match(/import \{([^}]*)\} from "\.\/app-visuals\.js";/);
  if (m) t = t.replace(m[0], `import {${m[1].replace(/\s+$/, "")}, supportVisual } from "./app-visuals.js";`);
  else t = `import { supportVisual } from "./app-visuals.js";\n` + t;
  fs.writeFileSync(file, t);
};
// FF-V2-B12 Phase G: approved B10 empty-state visuals, shown only after the query that found nothing completed successfully.
patch("public/notifications.js", [[`if (!rows.length) return empty("ยังไม่มีการแจ้งเตือน", "เมื่อมีการจอง นัดหมาย หรือความคืบหน`, `if (!rows.length) return emptyWithArt("ยังไม่มีการแจ้งเตือน", "เมื่อมีการจอง นัดหมาย หรือความคืบหน`]]);
let n = fs.readFileSync("public/notifications.js", "utf8");
n = n.replace(/return emptyWithArt\(("ยังไม่มีการแจ้งเตือน", "[^"]*")\);/, (m, args) => `return empty(${args}, null, supportVisual("empty-notifications"));`);
fs.writeFileSync("public/notifications.js", n);
imp("public/notifications.js");
patch("public/jobs.js", [[`          empty(
            "ยังไม่มีงานบริการ",
            "เพิ่มข้อมูลติดต่อเพื่อเริ่มจองบริการ",
            button("เพิ่มข้อมูล", () => ctx.navigate("locations"), "primary"),
          ),`, `          empty(
            "ยังไม่มีงานบริการ",
            "เพิ่มข้อมูลติดต่อเพื่อเริ่มจองบริการ",
            button("เพิ่มข้อมูล", () => ctx.navigate("locations"), "primary"),
            supportVisual("empty-bookings"),
          ),`]]);
imp("public/jobs.js");
let t = fs.readFileSync("public/techhome.js", "utf8");
t = t.replace(/card\("งานถัดไป", empty\("ยังไม่มีงานที่รอ", ("[^"]*")\)\)/, (m, d) => `card("งานถัดไป", empty("ยังไม่มีงานที่รอ", ${d}, null, supportVisual("empty-assigned-jobs")))`);
if (!t.includes(`supportVisual("empty-assigned-jobs")`)) throw new Error("techhome");
fs.writeFileSync("public/techhome.js", t);
imp("public/techhome.js");
let f = fs.readFileSync("public/finance.js", "utf8");
f = f.replace(/empty\("ยังไม่มีเอกสาร", ("[^"]*")\)/, (m, d) => `empty("ยังไม่มีเอกสาร", ${d}, null, supportVisual("empty-documents"))`);
if (!f.includes(`supportVisual("empty-documents")`)) throw new Error("finance");
fs.writeFileSync("public/finance.js", f);
imp("public/finance.js");
