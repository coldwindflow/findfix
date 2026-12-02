"use strict";
// Owner-only file system protection for the erasure ledger, its checkpoint, mirrors and exports. POSIX: 0700 directories / 0600 files. Windows: the NTFS ACL is reduced
// to the current user and SYSTEM, inheritance removed (icacls). aclProblems() lets tests and readiness checks verify the result instead of trusting the call.
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const WIN = process.platform === "win32";
const me = () => (process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${os.userInfo().username}` : os.userInfo().username);
function icacls(target, extra) { execFileSync("icacls", [target, "/inheritance:r", "/grant:r", `${me()}:${extra}`, "/grant:r", `*S-1-5-18:${extra}`], { stdio: "pipe", windowsHide: true }); }
function secureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (WIN) icacls(dir, "(OI)(CI)F"); else fs.chmodSync(dir, 0o700);
}
function secureFile(file) { if (WIN) icacls(file, "F"); else fs.chmodSync(file, 0o600); }
// Durability of a directory entry (new file, rename). Windows has no directory fsync; NTFS journals metadata, so this is a no-op there.
function syncDir(dir) { if (WIN) return; const fd = fs.openSync(dir, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function aclProblems(target) {
  if (!fs.existsSync(target)) return ["missing"];
  if (!WIN) { const m = fs.statSync(target).mode & 0o077; return m ? [`group/other permissions ${m.toString(8)}`] : []; }
  const out = execFileSync("icacls", [target], { encoding: "utf8", windowsHide: true });
  const problems = [];
  if (/\(I\)/.test(out)) problems.push("inherited entries present");
  for (const bad of ["Everyone", "BUILTIN\\Users", "Authenticated Users", "BUILTIN\\Administrators"]) if (out.includes(bad)) problems.push(`access for ${bad}`);
  return problems;
}
module.exports = { secureDir, secureFile, syncDir, aclProblems };
