"use strict";
// Local derivative build, with the approved masters kept outside the served asset folder.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { chromium } = require("@playwright/test");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const selections = {
  "hero-customer-home": [480, 768, 1200],
  "hero-booking": [240],
  "category-aircon": [320, 640],
  "category-plumbing": [320, 640],
  "category-electrical": [320, 640],
  "category-cleaning": [320, 640],
  "category-repair": [320, 640],
  "category-tools": [320, 640],
  "marketplace-discovery": [480, 768, 1200],
  "marketplace-request": [240],
  "business-team": [240],
  "state-empty-jobs": [240],
  "state-no-results": [240],
  "state-booking-success": [240],
  "state-job-completed": [240],
  "state-pending-response": [240],
  "support-report-issue": [240],
  "background-signature-navy": [640, 1280],
  "background-signature-light": [640, 1280],
  "background-signature-green": [640, 1280],
};
async function run() {
  if (!process.argv[2]) throw new Error("Pass the approved master archive directory");
  const source = path.resolve(process.argv[2]);
  const manifest = JSON.parse(fs.readFileSync(path.join(source, "ASSET_MANIFEST.json"), "utf8"));
  const byName = new Map(manifest.batches.flatMap(batch => batch.assets).map(asset => [asset.filename, asset]));
  const target = path.resolve(__dirname, "../assets");
  const browser = await chromium.launch();
  const output = [];
  try {
    const page = await browser.newPage();
    for (const [name, widths] of Object.entries(selections)) {
      const asset = byName.get("ff-app-" + name + ".png");
      const bytes = fs.readFileSync(path.join(source, asset.path));
      if (sha(bytes) !== asset.sha256) throw new Error("Checksum mismatch " + asset.filename);
      for (const width of widths) {
        const outputImage = await page.evaluate(async ({ data, width }) => {
          const img = new Image();
          img.src = "data:image/png;base64," + data;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = Math.round(img.naturalHeight * width / img.naturalWidth);
          canvas.getContext("2d").drawImage(img, 0, 0, width, canvas.height);
          const webp = canvas.toDataURL("image/webp", 0.84);
          if (!webp.startsWith("data:image/webp;base64,")) throw new Error("WebP encoder unavailable");
          return { base64: webp.split(",")[1], height: canvas.height };
        }, { data: bytes.toString("base64"), width });
        const result = Buffer.from(outputImage.base64, "base64");
        const filename = "visual-" + name + "-" + width + ".webp";
        fs.writeFileSync(path.join(target, filename), result);
        output.push({ id: asset.asset_id, master: asset.filename, masterBytes: bytes.length, filename, width, height: outputImage.height, bytes: result.length, sha256: sha(result) });
      }
    }
  } finally { await browser.close(); }
  console.log(JSON.stringify(output, null, 2));
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
