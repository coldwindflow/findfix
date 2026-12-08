"use strict";
const express = require("express");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const publicRoot = path.join(root, "public");
const assetsRoot = path.join(root, "assets");

function buildSHA() {
  const file = path.join(root, "RELEASE");
  let sha = process.env.FINDFIX_BUILD_SHA;
  if (fs.existsSync(file)) sha = fs.readFileSync(file, "utf8").trim();
  if (!sha) {
    try {
      sha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      }).trim();
    } catch { return null; }
  }
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Invalid FindFix build SHA");
  return sha;
}

function hashDirectory(hash, base, folder = "") {
  for (const name of fs.readdirSync(path.join(base, folder)).sort()) {
    const relative = path.posix.join(folder, name);
    const file = path.join(base, relative);
    if (fs.statSync(file).isDirectory()) hashDirectory(hash, base, relative);
    else hash.update(relative).update("\0").update(createHash("sha256").update(fs.readFileSync(file)).digest());
  }
}

const sha = buildSHA();
const hash = createHash("sha256").update("findfix-assets-v1\0").update(sha || "").update("\0");
hashDirectory(hash, publicRoot);
hash.update("\0assets\0");
hashDirectory(hash, assetsRoot);
const version = hash.digest("hex");
const prefix = "/build/" + version;
const publicFile = /^\/(?:[\w.-]+\.(?:js|css|webmanifest)|geo\/[\w.-]+\.(?:js|json))$/;
// assets/v2/<group>[/<size>]/<file>: the runtime subset of the approved visual library (scripts/import-visual-assets.js), immutable under the build prefix.
const assetFile = /^\/(?:v2\/(?:[a-z0-9-]+\/){1,2})?[\w.-]+\.(?:png|jpeg|jpg|webp|svg)$/;
const immutable = "public, max-age=31536000, immutable";

function document(name) {
  return fs.readFileSync(path.join(publicRoot, name), "utf8")
    .replace(/((?:src|href)=")\/(assets\/[^"]+|[\w.-]+\.(?:js|css|webmanifest))"/g, "$1" + prefix + '/$2"')
    .replace("</head>", '<meta name="findfix-build" content="' + (sha || "") + '">\n</head>');
}

function install(app) {
  const pages = fs.readdirSync(publicRoot).filter(name => /^[a-z]+\.html$/.test(name));
  for (const page of pages) {
    app.get(page === "index.html" ? ["/", "/index.html"] : "/" + page, (req, res) => res.type("html").send(document(page)));
  }
  // The versioned index is the anonymous offline shell. Protected HTML stays at its canonical route.
  const cached = (res) => res.set({ "Cache-Control": immutable, "X-FindFix-Static": "1" });
  app.get(prefix + "/index.html", (req, res) => cached(res).type("html").send(document("index.html")));
  app.get(prefix + "/manifest.webmanifest", (req, res) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(publicRoot, "manifest.webmanifest"), "utf8"));
    for (const icon of manifest.icons) icon.src = prefix + icon.src;
    cached(res).type("application/manifest+json").send(JSON.stringify(manifest));
  });
  const worker = fs.readFileSync(path.join(publicRoot, "sw.js"), "utf8").replace("__FINDFIX_ASSET_PREFIX__", prefix);
  // Make the transition script byte-distinct so Chromium installs the versioned URL
  // rather than retaining an identical script under the former registration URL.
  app.get("/sw.js", (req, res) => res.type("js").send(worker + "\n// Legacy update URL\n"));
  app.get(prefix + "/sw.js", (req, res) =>
    cached(res).set("Service-Worker-Allowed", "/").type("js").send(worker));
  const serve = (dir, allowed) => {
    const files = express.static(dir, {
      dotfiles: "deny", index: false, redirect: false, cacheControl: false,
      setHeaders(res) { cached(res); },
    });
    return (req, res, next) => allowed(req.path) ? files(req, res, next) : next();
  };
  app.use(prefix + "/assets", serve(assetsRoot, pathname => assetFile.test(pathname)));
  app.use(prefix, serve(publicRoot, pathname => pathname !== "/sw.js" && publicFile.test(pathname)));
}

module.exports = { sha, version, prefix, install };
