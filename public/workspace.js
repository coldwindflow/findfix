import {
  el,
  button,
  field,
  coordinateFields,
  siteCoordinates,
  extraWindowField,
  parseExtraWindows,
  select,
  check,
  area,
  form,
  modal,
  toast,
  empty,
  card,
  table,
  money,
  datetime,
  time,
  badge,
  download,
  roleName,
  channelLabel,
} from "./ui.js";
import { api, post, command } from "./api.js";
import { showJob } from "./jobs.js";
export const head = (title, subtitle, action) =>
  el(
    "div",
    { class: "page-head" },
    el(
      "div",
      {},
      el("div", { class: "eyebrow" }, "FINDFIX WORKSPACE"),
      el("h1", {}, title),
      el("p", { class: "subtitle" }, subtitle),
    ),
    action,
  );
const number = (v) => Number(v);
export function satang(value) {
  if (!/^\d+(\.\d{1,2})?$/.test(String(value)))
    throw new Error("กรุณาระบุราคาเป็นบาท ทศนิยมไม่เกิน 2 ตำแหน่ง");
  const [whole, fraction = ""] = String(value).split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
function editor(title, fields, save) {
  let dialog;
  const f = form(fields, async (data, node) => {
    await save(data, node);
    dialog.close();
    toast("บันทึกข้อมูลแล้ว");
  });
  dialog = modal(title, f);
  return dialog;
}
const option = (rows, label = "name") =>
  rows.map((r) => ({ value: r.id, label: r[label] }));
export async function dashboard(ctx) {
  if (ctx.session.role === "accountant")
    return el(
      "div",
      {},
      head("ข้อมูลบัญชีผู้ใช้", "สิทธิ์บัญชีของคุณ"),
      card(
        "สมาชิกกิจการ",
        el(
          "p",
          {},
          `${ctx.session.name} · ${ctx.session.tenant_name} · ${roleName[ctx.session.role]}`,
        ),
      ),
    );
  const data = await api("/jobs"),
    active = data.filter((j) => !["ACCEPTED", "CANCELLED"].includes(j.state)),
    done = data.filter((j) => j.state === "ACCEPTED"),
    upcoming = active
      .slice()
      .sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
  const stat = (label, value, mark, note) =>
    el(
      "div",
      { class: "card" },
      el(
        "div",
        { class: "row spread" },
        el("span", { class: "stat-label" }, label),
        el("span", { class: "stat-mark", "aria-hidden": true }, mark),
      ),
      el("div", { class: "stat-value" }, value),
      el("small", {}, note),
    );
  return el(
    "div",
    {},
    head(
      "ภาพรวมกิจการ",
      ctx.session.tenant_name,
      button("＋ สร้างงาน", () => ctx.navigate("booking"), "primary"),
    ),
    el(
      "div",
      { class: "banner" },
      el(
        "div",
        {},
        el("h2", {}, "พร้อมดูแลงานของวันนี้"),
        el("p", {}, "คิวช่าง สถานะงาน และการส่งมอบ เชื่อมต่ออยู่ในพื้นที่เดียว"),
      ),
      button("เปิดปฏิทินงาน ↗", () => ctx.navigate("calendar")),
    ),
    el(
      "div",
      { class: "grid stats" },
      stat("งานทั้งหมด", data.length, "▤", "จากงานล่าสุดไม่เกิน 200 รายการ"),
      stat("กำลังดำเนินการ", active.length, "◷", "รวมงานที่รอจัดช่าง"),
      stat("ลูกค้ายืนยันแล้ว", done.length, "✓", "มีการยืนยันส่งมอบโดยลูกค้า"),
      stat(
        "มูลค่างานที่ยืนยัน",
        money(done.reduce((n, j) => n + j.price_satang, 0)),
        "฿",
        "มูลค่าบริการ ไม่ใช่ยอดเงินรับ",
      ),
    ),
    el(
      "div",
      { class: "grid two-col" },
      card(
        "งานที่ต้องดูแล",
        upcoming.length
          ? jobTable(upcoming.slice(0, 6), ctx)
          : empty(
              "ยังไม่มีงานที่กำลังดำเนินการ",
              "เริ่มจากตั้งค่าบริการ เพิ่มทีมช่าง แล้วสร้างงานแรก",
            ),
        button("ดูงานทั้งหมด", () => ctx.navigate("jobs"), "ghost small"),
      ),
      card(
        "เริ่มต้นใช้งาน",
        el(
          "div",
          { class: "stack" },
          ["owner", "admin"].includes(ctx.session.role)
            ? button("ตั้งค่าบริการและราคา", () => ctx.navigate("catalog"))
            : button("ดูปฏิทินงาน", () => ctx.navigate("calendar")),
          button("เชิญสมาชิกและจัดทีมช่าง", () => ctx.navigate("team")),
          button("เพิ่มลูกค้าและสถานที่", () => ctx.navigate("business")),
          el(
            "p",
            { class: "hint" },
            "งานของร้านใช้ปฏิทินเดียวกัน และไม่มีค่าธรรมเนียม marketplace",
          ),
        ),
      ),
    ),
  );
}
export const jobTable = (rows, ctx) =>
  el(
    "div",
    {},
    el(
      "div",
      { class: "desktop-jobs" },
      table(
        ["งาน / ลูกค้า", "นัดหมาย", "สถานะ", ""],
        rows.map((j) => [
          el(
            "div",
            {},
            el("strong", {}, j.snapshot.lines.map((l) => l.name).join(", ")),
            el("small", {}, j.customer_name || j.id.slice(0, 8)),
          ),
          datetime(j.start_at, ctx.session.timezone),
          badge(j.state),
          button("ดูงาน", () => showJob(j.id, ctx), "small"),
        ]),
      ),
    ),
    el(
      "div",
      { class: "mobile-jobs" },
      rows.map((j) =>
        el(
          "article",
          { class: "mobile-job" },
          el(
            "div",
            { class: "row spread" },
            badge(j.state),
            el("small", {}, datetime(j.start_at, ctx.session.timezone)),
          ),
          el("h2", {}, j.snapshot.lines.map((l) => l.name).join(", ")),
          el("p", { class: "muted" }, j.customer_name || j.id.slice(0, 8)),
          button("ดูงาน", () => showJob(j.id, ctx), "small"),
        ),
      ),
    ),
  );
export async function calendar(ctx) {
  const data = await api("/jobs");
  const dateInput = field("วันที่", "date", {
    type: "date",
    value: new Date().toLocaleDateString("en-CA", {
      timeZone: ctx.session.timezone,
    }),
  });
  const technicians = [...new Map(data.filter(job => job.technician_id && job.technician_name).map(job => [job.technician_id, job.technician_name]))]
    .sort((a, b) => a[1].localeCompare(b[1], "th"));
  const resource = select("ช่าง", "technician", [
    { value: "*", label: "ทุกคน" },
    { value: "-", label: "รอจัดช่าง" },
    ...technicians.map(([id, name]) => ({ value: id, label: name })),
  ]);
  const list = el("div", { class: "dispatch-timeline" });
  function render() {
    const date = dateInput.querySelector("input").value;
    const selected = resource.querySelector("select").value;
    const rows = data
      .filter(
        (j) =>
          new Date(j.start_at).toLocaleDateString("en-CA", {
            timeZone: ctx.session.timezone,
          }) === date && j.state !== "CANCELLED" &&
          (selected === "*" || (selected === "-" ? !j.technician_id : j.technician_id === selected)),
      )
      .sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
    list.replaceChildren(
      rows.length
        ? el(
            "div",
            {},
            rows.map((j) =>
              el(
                "div",
                { class: "calendar-day" },
                el(
                  "div",
                  { class: "calendar-time" },
                  el("strong", {}, time(j.start_at, ctx.session.timezone)),
                  el("small", {}, time(new Date(Date.parse(j.start_at) + j.duration_min * 60000), ctx.session.timezone)),
                ),
                el(
                  "div",
                  { class: "calendar-job" },
                  el(
                    "div",
                    {},
                    el(
                      "strong",
                      {},
                      j.snapshot.lines.map((l) => l.name).join(", "),
                    ),
                    el(
                      "p",
                      {},
                      `${j.customer_name} · ${j.technician_name || "รอจัดช่าง"}`,
                    ),
                    el(
                      "small",
                      {},
                      `${j.duration_min} นาที + เวลาเดินทาง ${j.buffer_min} นาที · ${channelLabel(j.source)}`,
                    ),
                  ),
                  el(
                    "div",
                    { class: "row" },
                    badge(j.state),
                    button("ดูงาน", () => showJob(j.id, ctx), "small"),
                  ),
                ),
              ),
            ),
          )
        : empty("ไม่มีงานในวันที่เลือก", "เลือกวันอื่น หรือสร้างงานใหม่"),
    );
  }
  dateInput.addEventListener("change", render);
  resource.addEventListener("change", render);
  render();
  return el(
    "div",
    {},
    head(
      "ปฏิทินงาน",
      "คิวกลางของกิจการ แสดงระยะเวลาบริการและเวลาเดินทาง",
      button("＋ สร้างงาน", () => ctx.navigate("booking"), "primary"),
    ),
    card(null, el("div", {}, el("div", { class: "row calendar-filters" }, dateInput, resource), list)),
  );
}
export async function business(ctx) {
  const [customers, sites, assets] = await Promise.all([
    api("/customers"),
    api("/sites"),
    api("/assets"),
  ]);
  const refresh = () => ctx.navigate("business");
  return el(
    "div",
    {},
    head(
      "ลูกค้าและสถานที่",
      "ประวัติลูกค้า สถานที่ให้บริการ และอุปกรณ์",
      button(
        "＋ เพิ่มลูกค้า",
        () =>
          editor(
            "เพิ่มลูกค้า",
            [
              field("ชื่อลูกค้า", "name"),
              field("เบอร์โทร", "phone", { required: false, type: "tel" }),
              field("อีเมล", "email", { required: false, type: "email" }),
            ],
            async (data) => {
              await post("/customers", data);
              refresh();
            },
          ),
        "primary",
      ),
    ),
    el(
      "div",
      { class: "stack" },
      card(
        "ลูกค้า",
        customers.length
          ? table(
              ["ชื่อ", "ติดต่อ", "สถานที่"],
              customers.map((c) => [
                c.name,
                el("div", {}, c.phone || "—", el("small", {}, c.email)),
                sites.filter((s) => s.customer_id === c.id).length,
              ]),
            )
          : empty("ยังไม่มีลูกค้า", "เพิ่มลูกค้าเพื่อเริ่มจัดการงานบริการ"),
      ),
      card(
        "สถานที่ให้บริการ",
        sites.length
          ? table(
              ["สถานที่", "ที่อยู่", "ลูกค้า", "เขตบริการ"],
              sites.map((s) => [
                s.name,
                s.address,
                customers.find((c) => c.id === s.customer_id)?.name || "—",
                button(
                  s.service_zone || "กำหนดเขต",
                  () =>
                    editor(
                      "เขตบริการของสถานที่",
                      [
                        field("รหัสเขตบริการ", "service_zone", {
                          value: s.service_zone || "",
                          required: false,
                        }),
                      ],
                      async (values) => {
                        await api(`/sites/${s.id}/zone`, {
                          method: "PATCH",
                          body: {
                            service_zone: values.service_zone,
                            version: s.version,
                          },
                        });
                        refresh();
                      },
                    ),
                  "small",
                ),
              ]),
            )
          : empty("ยังไม่มีสถานที่", "เพิ่มลูกค้าก่อน แล้วบันทึกสถานที่ให้บริการ"),
        customers.length
          ? button(
              "＋ เพิ่มสถานที่",
              () =>
                editor(
                  "เพิ่มสถานที่",
                  [
                    select("ลูกค้า", "customer_id", option(customers)),
                    field("ชื่อสถานที่", "name"),
                    area("ที่อยู่", "address"),
                    ...coordinateFields(),
                  ],
                  async (data) => {
                    await post("/sites", { ...data, ...siteCoordinates(data) });
                    refresh();
                  },
                ),
              "small",
            )
          : null,
      ),
      card(
        "อุปกรณ์",
        assets.length
          ? table(
              ["อุปกรณ์", "Serial", "สถานที่"],
              assets.map((a) => [
                a.name,
                a.serial || "—",
                sites.find((s) => s.id === a.site_id)?.name || "—",
              ]),
            )
          : empty("ยังไม่มีอุปกรณ์", "ผูกอุปกรณ์กับสถานที่เพื่อเก็บประวัติงาน"),
        sites.length
          ? button(
              "＋ เพิ่มอุปกรณ์",
              () =>
                editor(
                  "เพิ่มอุปกรณ์",
                  [
                    select("สถานที่", "site_id", option(sites)),
                    field("ชื่อ / รุ่นอุปกรณ์", "name"),
                    field("Serial", "serial", { required: false }),
                  ],
                  async (data) => {
                    await post("/assets", data);
                    refresh();
                  },
                ),
              "small",
            )
          : null,
      ),
    ),
  );
}
export async function catalog(ctx) {
  const [services, presets] = await Promise.all([
    api("/services"),
    api("/duration-presets"),
  ]);
  function edit(service) {
    const fields = [
      field("ชื่อบริการ", "name", { value: service?.name || "" }),
      field("ราคาต่อหน่วย (บาท)", "price", {
        type: "number",
        min: 0,
        step: ".01",
        value: service ? service.price_satang / 100 : "",
      }),
      select("รูปแบบระยะเวลา", "preset", [
        { value: "custom", label: "กำหนดเอง" },
        ...presets.map((p, i) => ({ value: i, label: p.name })),
      ]),
      el(
        "div",
        { class: "form-grid" },
        field("หน่วยแรก (นาที)", "first_min", {
          type: "number",
          min: 0,
          max: 1440,
          value: service?.first_min ?? 60,
        }),
        field("หน่วยถัดไป (นาที)", "additional_min", {
          type: "number",
          min: 0,
          max: 1440,
          value: service?.additional_min ?? 30,
        }),
      ),
      el(
        "p",
        { class: "hint" },
        "ระยะเวลา 0 หมายถึงผู้ดูแลต้องกำหนดเวลาสำหรับแต่ละงาน",
      ),
      service ? check("เปิดให้จอง", "active", service.active) : null,
    ];
    const d = editor(
      service ? "แก้ไขบริการ" : "เพิ่มบริการ",
      fields,
      async (data, node) => {
        const body = {
          name: data.name,
          price_satang: satang(data.price),
          first_min: number(data.first_min),
          additional_min: number(data.additional_min),
          ...(service
            ? { version: service.version, active: node.elements.active.checked }
            : {}),
        };
        await api(service ? `/services/${service.id}` : "/services", {
          method: service ? "PATCH" : "POST",
          body,
        });
        ctx.navigate("catalog");
      },
    );
    d.querySelector("[name=preset]").addEventListener("change", (e) => {
      const p = presets[e.target.value];
      if (p) {
        d.querySelector("[name=first_min]").value = p.first_min;
        d.querySelector("[name=additional_min]").value = p.additional_min;
      }
    });
  }
  return el(
    "div",
    {},
    head(
      "บริการและราคา",
      "กำหนดราคาต่อหน่วยและระยะเวลาบริการของกิจการ",
      button("＋ เพิ่มบริการ", () => edit(), "primary"),
    ),
    card(
      "รายการบริการ",
      services.length
        ? table(
            ["บริการ", "ราคาต่อหน่วย", "ระยะเวลา", "สถานะ", ""],
            services.map((s) => [
              s.name,
              money(s.price_satang),
              `${s.first_min} + ${s.additional_min} นาที / หน่วยถัดไป`,
              el(
                "span",
                { class: `badge ${s.active ? "green" : "gray"}` },
                s.active ? "เปิดให้จอง" : "ปิดรับจอง",
              ),
              button("แก้ไข", () => edit(s), "small"),
            ]),
          )
        : empty(
            "เริ่มจากบริการแรกของคุณ",
            "ระบุราคาและระยะเวลาเพื่อให้ระบบคำนวณคิวได้ถูกต้อง",
            button("เพิ่มบริการ", () => edit(), "primary"),
          ),
    ),
  );
}
export async function team(ctx) {
  const [members, techs, services, branches] = await Promise.all([
    api("/members"),
    api("/technicians"),
    api("/services"),
    api("/branches"),
  ]);
  const canEdit = ["owner", "admin"].includes(ctx.session.role);
  const refresh = () => ctx.navigate("team");
  function invite() {
    let d;
    d = modal(
      "เชิญสมาชิก",
      form(
        [
          field("อีเมล", "email", { type: "email" }),
          select("บทบาท", "role", [
            { value: "technician", label: "ช่างเทคนิค" },
            { value: "customer", label: "ลูกค้า" },
            { value: "dispatcher", label: "ผู้จัดงาน" },
            ...(ctx.session.role === "owner"
              ? [{ value: "admin", label: "ผู้ดูแล" }]
              : []),
          ]),
        ],
        async (data) => {
          const result = await post("/invitations", data);
          d.querySelector(".dialog-body").replaceChildren(
            el(
              "div",
              { class: "stack" },
              el(
                "p",
                { class: "success" },
                "สร้างคำเชิญแล้ว • ใช้ได้ครั้งเดียวภายใน 24 ชั่วโมง",
              ),
              el("p", {}, "ส่งลิงก์นี้ให้ผู้รับในสภาพแวดล้อม Local เดียวกัน"),
              el(
                "a",
                { href: result.invitation_url, class: "link-box" },
                result.invitation_url,
              ),
              button("คัดลอกลิงก์", async () => {
                try {
                  await navigator.clipboard.writeText(result.invitation_url);
                  toast("คัดลอกแล้ว");
                } catch {
                  toast("กรุณาเลือกลิงก์ด้านบนเพื่อคัดลอก");
                }
              }),
            ),
          );
        },
        "สร้างลิงก์เชิญ",
      ),
    );
  }
  function addTech() {
    const available = members.filter(
      (m) =>
        m.role === "technician" &&
        m.active &&
        !techs.some((t) => t.id === m.user_id),
    );
    if (!available.length || !services.length) {
      modal(
        "เพิ่มโปรไฟล์ช่าง",
        empty(
          "ต้องมีสมาชิกช่างและบริการก่อน",
          "เชิญช่างให้รับคำเชิญ และเพิ่มบริการอย่างน้อยหนึ่งรายการ",
        ),
      );
      return;
    }
    editor(
      "เพิ่มโปรไฟล์ช่าง",
      [
        select(
          "สมาชิกช่าง",
          "user_id",
          available.map((m) => ({ value: m.user_id, label: m.name })),
        ),
        select("ประเภททีมช่าง", "employment_type", [
          { value: "company", label: "ทีมบริษัท" },
          { value: "partner", label: "พาร์ตเนอร์ของกิจการ" },
          { value: "custom", label: "ทีมกำหนดเอง" },
          { value: "special_only", label: "ทีมเฉพาะกิจ" },
        ]),
        select(
          "สาขา",
          "branch_id",
          [{ value: "", label: "ไม่ระบุ" }, ...option(branches)],
          "",
          false,
        ),
        el(
          "div",
          { class: "form-grid" },
          field("เวลาเริ่มงาน", "work_start", { type: "time", value: "09:00" }),
          field("เวลาเลิกงาน (งานต้องเสร็จก่อนเวลานี้)", "work_end", {
            type: "time",
            value: "18:00",
          }),
        ),
        el(
          "p",
          { class: "hint" },
          "เวลานี้เป็นตารางพื้นฐานของช่าง ปรับรายวันได้ที่วันทำงาน และกำหนดเวลาทำการของกิจการ สาขา ทีม กะกลางคืน หรือ OT ได้ที่ ตั้งค่ากิจการ › เวลาทำการและการจัดคิว ระบบรับงานเฉพาะช่วงที่ทุกตารางอนุญาตตรงกัน",
        ),
        field("วันทำงาน (0=อาทิตย์ ถึง 6=เสาร์)", "work_days", {
          value: "1,2,3,4,5",
        }),
        el(
          "div",
          { class: "form-grid" },
          field("งานสูงสุดต่อวัน", "max_jobs", {
            type: "number",
            min: 1,
            max: 20,
            value: 4,
          }),
          field("หน่วยสูงสุดต่อวัน (เว้นว่าง = ไม่จำกัด)", "max_units", {
            type: "number",
            min: 1,
            max: 99,
            required: false,
          }),
        ),
        el(
          "fieldset",
          {},
          el("legend", {}, "ทักษะบริการ"),
          services
            .filter((s) => s.active)
            .map((s) => check(s.name, `skill_${s.id}`)),
        ),
        check("แสดงในระบบจองลูกค้า", "visible", true),
        field("เขตบริการหลักและรอง (คั่นด้วยจุลภาค)", "service_zones", {
          required: false,
        }),
        check("รับงานนอกเขตได้", "allow_out_of_zone", false),
      ],
      async (data, node) => {
        const min = (s) =>
          Number(s.split(":")[0]) * 60 + Number(s.split(":")[1]);
        const skills = services
          .filter((s) => node.elements[`skill_${s.id}`]?.checked)
          .map((s) => s.id);
        await post("/technicians", {
          user_id: data.user_id,
          employment_type: data.employment_type,
          service_zones: data.service_zones
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean),
          allow_out_of_zone: node.elements.allow_out_of_zone.checked,
          branch_id: data.branch_id || null,
          work_start: min(data.work_start),
          work_end: min(data.work_end),
          work_days: data.work_days.split(",").map(Number),
          max_jobs: Number(data.max_jobs),
          max_units: data.max_units ? Number(data.max_units) : null,
          service_ids: skills,
          visible: node.elements.visible.checked,
        });
        refresh();
      },
    );
  }
  function editEligibility(t) {
    editor(
      "แก้ไขการรับงาน",
      [
        el("strong", {}, t.name),
        select(
          "ประเภททีมช่าง",
          "employment_type",
          [
            { value: "company", label: "ทีมบริษัท" },
            { value: "partner", label: "พาร์ตเนอร์ของกิจการ" },
            { value: "custom", label: "ทีมกำหนดเอง" },
            { value: "special_only", label: "ทีมเฉพาะกิจ" },
          ],
          t.employment_type,
        ),
        field("เขตบริการหลักและรอง (คั่นด้วยจุลภาค)", "zones", {
          value: t.service_zones.join(", "),
          required: false,
        }),
        check("รับงานนอกเขตได้", "outside", t.allow_out_of_zone),
        check("แสดงในระบบจองลูกค้า", "visible", t.visible),
        el(
          "fieldset",
          {},
          el("legend", {}, "ทักษะบริการ"),
          services
            .filter((s) => s.active)
            .map((s) =>
              check(s.name, "skill_" + s.id, t.service_ids.includes(s.id)),
            ),
        ),
      ],
      async (data, node) => {
        await api(`/technicians/${t.id}/eligibility`, {
          method: "PATCH",
          body: {
            version: t.version,
            employment_type: data.employment_type,
            service_zones: data.zones
              .split(",")
              .map((z) => z.trim())
              .filter(Boolean),
            allow_out_of_zone: node.elements.outside.checked,
            visible: node.elements.visible.checked,
            service_ids: services
              .filter((s) => node.elements["skill_" + s.id]?.checked)
              .map((s) => s.id),
          },
        });
        await refresh();
      },
    );
  }
  const workday = () =>
    editor(
      "กำหนดวันทำงาน",
      [
        select("ช่าง", "technician_id", option(techs)),
        field("วันที่", "date", { type: "date" }),
        check("เปิดวันทำงาน", "available", true),
        check("รับงานด่วนในวันนั้น", "urgent_allowed", true),
        extraWindowField(),
        el(
          "div",
          { class: "form-grid" },
          field("เวลาเริ่มงาน", "start", { type: "time", value: "09:00" }),
          field("เวลาเลิกงาน (งานต้องเสร็จก่อนเวลานี้)", "end", { type: "time", value: "18:00" }),
        ),
        field("งานสูงสุด", "max_jobs", {
          type: "number",
          value: 4,
          min: 1,
          max: 20,
        }),
        field("หน่วยสูงสุด", "max_units", {
          type: "number",
          required: false,
          min: 1,
          max: 99,
        }),
      ],
      async (data, node) => {
        const mins = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
        await post("/work-days", {
          technician_id: data.technician_id,
          date: data.date,
          available: node.elements.available.checked,
          urgent_allowed: node.elements.urgent_allowed.checked,
          extra_windows: parseExtraWindows(data.extra_windows),
          start_min: mins(data.start),
          end_min: mins(data.end),
          max_jobs: Number(data.max_jobs),
          max_units: data.max_units ? Number(data.max_units) : null,
        });
        toast("บันทึกวันทำงานแล้ว");
      },
    );
  return el(
    "div",
    {},
    head(
      "ทีมและสมาชิก",
      "เชิญผู้ใช้ กำหนดทักษะ และตั้งค่าความพร้อมของช่าง",
      canEdit ? button("＋ เชิญสมาชิก", invite, "primary") : null,
    ),
    el(
      "div",
      { class: "stack" },
      card(
        "ทีมช่าง",
        techs.length
          ? table(
              ["ช่าง", "เวลารับคิว", "ความจุ / วัน", "การรับจอง", ""],
              techs.map((t) => [
                t.name,
                `${Math.floor(t.work_start / 60)}:${String(t.work_start % 60).padStart(2, "0")} – ${Math.floor(t.work_end / 60)}:${String(t.work_end % 60).padStart(2, "0")}`,
                `${t.max_jobs} งาน · ${t.max_units ?? "ไม่จำกัด"} หน่วย`,
                el(
                  "span",
                  { class: `badge ${t.visible ? "green" : "gray"}` },
                  t.visible ? "รับจองลูกค้า" : "ไม่แสดง",
                ),
                canEdit
                  ? button("แก้ไขการรับงาน", () => editEligibility(t), "small")
                  : null,
              ]),
            )
          : empty("ยังไม่มีโปรไฟล์ช่าง", "ให้ช่างรับคำเชิญก่อน แล้วกำหนดทักษะและเวลาทำงาน"),
        el(
          "div",
          { class: "row" },
          techs.length ? button("ตั้งวันทำงาน", workday, "small") : null,
          canEdit ? button("＋ เพิ่มโปรไฟล์ช่าง", addTech, "small") : null,
        ),
      ),
      card(
        "สมาชิก",
        table(
          ["ชื่อ", "บทบาท", "สถานะ", ""],
          members.map((m) => [
            el("div", {}, m.name, el("small", {}, m.email)),
            roleName[m.role],
            el(
              "span",
              { class: `badge ${m.active ? "green" : "gray"}` },
              m.active ? "ใช้งาน" : "ระงับ",
            ),
            ctx.session.role === "owner" && m.role !== "owner"
              ? button(
                  m.active ? "ระงับสิทธิ์" : "เปิดสิทธิ์",
                  () =>
                    editor(
                      m.active ? "ระงับสิทธิ์สมาชิก" : "เปิดสิทธิ์สมาชิก",
                      [el("p", {}, `ยืนยันเปลี่ยนสิทธิ์ของ ${m.name}`)],
                      async () => {
                        await api(`/members/${m.user_id}`, {
                          method: "PATCH",
                          body: { active: !m.active },
                        });
                        refresh();
                      },
                    ),
                  "small",
                )
              : null,
          ]),
        ),
      ),
    ),
  );
}
export async function settings(ctx) {
  const [s, branches, audit, regions] = await Promise.all([
    api("/settings"),
    api("/branches"),
    api("/audit"),
    api("/service-regions"),
  ]);
  function editRegion(r = {}) {
    const bounds = [
      ["south", "ละติจูดใต้"],
      ["north", "ละติจูดเหนือ"],
      ["west", "ลองจิจูดตะวันตก"],
      ["east", "ลองจิจูดตะวันออก"],
    ];
    editor(
      "เขตบริการจากพิกัด",
      [
        r.version ? el("strong", {}, r.code) : field("รหัสเขต", "code"),
        field("ลำดับเมื่อเขตซ้อนกัน (เลขน้อยก่อน)", "priority", {
          type: "number",
          min: 1,
          max: 9999,
          value: r.priority ?? 1,
        }),
        ...bounds.map(([k, label]) =>
          field(label, k, { type: "number", step: "any", value: r[k] ?? "" }),
        ),
        check("เปิดใช้เขตนี้", "active", r.active ?? true),
      ],
      async (data, node) => {
        await post("/service-regions", {
          code: r.code ?? data.code,
          version: r.version,
          priority: Number(data.priority),
          active: node.elements.active.checked,
          ...Object.fromEntries(bounds.map(([k]) => [k, Number(data[k])])),
        });
        await ctx.navigate("settings");
      },
    );
  }
  return el(
    "div",
    {},
    head(
      "ตั้งค่ากิจการ",
      "ข้อมูลกิจการ สาขา และประวัติการทำรายการ",
      button("ส่งออกข้อมูล", async () => {
        try {
          download(`findfix-${s.slug}.json`, await api("/export"));
          toast("ส่งออกข้อมูลแล้ว");
        } catch (e) {
          toast(e.message);
        }
      }),
    ),
    button("เวลาทำการและการจัดคิว",()=>ctx.navigate("hours"),"primary"),
    el(
      "div",
      { class: "grid two-col" },
      card(
        "ข้อมูลกิจการ",
        form(
          [
            field("ชื่อกิจการ", "name", { value: s.name }),
            field("เขตเวลา", "timezone", { value: s.timezone }),
            el(
              "div",
              { class: "form-grid" },
              field("เวลาเดินทางหลังงาน (นาที)", "buffer_min", {
                type: "number",
                value: s.buffer_min,
                min: 0,
                max: 240,
              }),
              select(
                "ช่วงเวลาจอง (นาที)",
                "step_min",
                [15, 30, 60].map((v) => ({ value: v, label: v })),
                s.step_min,
              ),
            ),
            el(
              "p",
              { class: "hint" },
              `รหัสกิจการ: ${s.slug} · สถานะ: ${s.status}`,
            ),
          ],
          async (data) => {
            await api("/settings", {
              method: "PATCH",
              body: {
                ...data,
                buffer_min: Number(data.buffer_min),
                step_min: Number(data.step_min),
                version: s.version,
              },
            });
            toast("บันทึกแล้ว");
            ctx.navigate("settings");
          },
        ),
      ),
      el(
        "div",
        { class: "stack" },
        card(
          "เปิด / ปิดการจองลูกค้า",
          form(
            [
              check("เปิดรับจองล่วงหน้า", "scheduled_enabled", s.scheduled_enabled),
              check("เปิดรับงานด่วน", "urgent_enabled", s.urgent_enabled),
              check(
                "จำกัดงานด่วนตามเขตบริการของสถานที่",
                "zone_filter",
                s.zone_filter,
              ),
              check(
                "รับจองเฉพาะวันที่ช่างลงตารางไว้",
                "published_days_only",
                s.published_days_only,
              ),
              el(
                "p",
                { class: "hint" },
                "มีผลทันทีต่อคำขอใหม่ งานเดิมยังติดตามและให้บริการต่อได้",
              ),
            ],
            async (data, node) => {
              await api("/booking-controls", {
                method: "PATCH",
                body: {
                  scheduled_enabled: node.elements.scheduled_enabled.checked,
                  urgent_enabled: node.elements.urgent_enabled.checked,
                  zone_filter: node.elements.zone_filter.checked,
                  published_days_only:
                    node.elements.published_days_only.checked,
                },
              });
              toast("บันทึกการเปิดรับจองแล้ว");
              ctx.navigate("settings");
            },
            "บันทึกการเปิดรับจอง",
          ),
        ),
        card(
          "สาขา",
          branches.length
            ? el(
                "div",
                { class: "stack" },
                branches.map((b) =>
                  el(
                    "div",
                    {},
                    el("strong", {}, b.name),
                    el("p", { class: "muted" }, b.address),
                  ),
                ),
              )
            : empty("ยังไม่มีสาขา", "เพิ่มสาขาเพื่อจัดกลุ่มทีมช่าง"),
          button(
            "＋ เพิ่มสาขา",
            () =>
              editor(
                "เพิ่มสาขา",
                [field("ชื่อสาขา", "name"), area("ที่อยู่", "address")],
                async (data) => {
                  await post("/branches", data);
                  ctx.navigate("settings");
                },
              ),
            "small",
          ),
        ),
      ),
    ),
    el(
      "div",
      { class: "section-space" },
      card(
        "เขตบริการจากพิกัด",
        el(
          "div",
          { class: "stack" },
          ...regions.map((r) =>
            button(
              `${r.priority}. ${r.code} · ${r.active ? "เปิดใช้" : "ปิดใช้"}`,
              () => editRegion(r),
            ),
          ),
        ),
        button("เพิ่มเขตบริการ", () => editRegion(), "small"),
      ),
      card(
        "ประวัติการทำรายการล่าสุด",
        table(
          ["เวลา", "การทำรายการ", "รายการอ้างอิง"],
          audit
            .slice(0, 25)
            .map((a) => [
              datetime(a.created_at, ctx.session.timezone),
              a.action,
              a.entity_id?.slice(0, 8) || "—",
            ]),
        ),
      ),
    ),
  );
}
