"use strict";

const test = require("node:test");
const assert = require("node:assert");

const {
  removeOldWindowsInstall,
  uninstallerPath,
} = require("../src/lib/legacy-install");

const OLD_DIR = "C:\\Users\\Jo Smith\\AppData\\Local\\Programs\\abs2kindle";
const OLD_UNINST = `${OLD_DIR}\\Uninstall ABS2Kindle.exe`;

// Fake fs + exec. `appGoneAfterUninstall` decides whether the old app's exe
// is still there after the uninstaller runs.
function harness({ entries, appGoneAfterUninstall = true, lookupThrows = false }) {
  const files = new Set([OLD_UNINST, `${OLD_DIR}\\ABS2Kindle.exe`]);
  const calls = [];
  const removed = [];
  const exec = (file, args, opts) => {
    calls.push({ file, args, opts });
    if (file === "powershell.exe") {
      if (lookupThrows) throw new Error("powershell missing");
      return JSON.stringify(entries);
    }
    if (appGoneAfterUninstall) files.delete(`${OLD_DIR}\\ABS2Kindle.exe`);
    return "";
  };
  const fsys = {
    existsSync: (p) => files.has(p),
    copyFileSync: (a, b) => calls.push({ copy: [a, b] }),
    rmSync: (p) => removed.push(p),
  };
  return { exec, fsys, calls, removed };
}

const base = {
  platform: "win32",
  tmpdir: "C:\\Temp",
  currentExe: "C:\\Users\\Jo Smith\\AppData\\Local\\ABS2Kindle\\current\\ABS2Kindle.exe",
};

test("uninstallerPath reads a quoted or bare path", () => {
  assert.strictEqual(uninstallerPath(`"${OLD_UNINST}" /currentuser`), OLD_UNINST);
  assert.strictEqual(uninstallerPath("C:\\x\\Uninstall.exe /S"), "C:\\x\\Uninstall.exe");
  assert.strictEqual(uninstallerPath(""), null);
});

test("does nothing outside Windows", () => {
  const h = harness({ entries: [] });
  const log = removeOldWindowsInstall({ ...base, platform: "linux", exec: h.exec, fsys: h.fsys });
  assert.deepStrictEqual(log, []);
  assert.strictEqual(h.calls.length, 0);
});

test("no old install: only the lookup runs", () => {
  const h = harness({ entries: [] });
  removeOldWindowsInstall({ ...base, exec: h.exec, fsys: h.fsys });
  assert.strictEqual(h.calls.length, 1);
  assert.strictEqual(h.calls[0].file, "powershell.exe");
});

test("runs a copy of the old uninstaller silently, keeping settings and shortcuts", () => {
  const h = harness({ entries: { uninstallString: `"${OLD_UNINST}" /currentuser` } });
  const log = removeOldWindowsInstall({ ...base, exec: h.exec, fsys: h.fsys });
  const run = h.calls.find((c) => c.file && c.file !== "powershell.exe");
  assert.ok(run, "uninstaller ran");
  assert.ok(run.file.endsWith("abs2kindle-old-uninstaller.exe"));
  assert.deepStrictEqual(run.args.slice(0, 5), [
    "/S",
    "/KEEP_APP_DATA",
    "/currentuser",
    "--keep-shortcuts",
    "--updated",
  ]);
  // _?= last, unquoted, spaces allowed
  assert.strictEqual(run.args[run.args.length - 1], `_?=${OLD_DIR}`);
  assert.strictEqual(run.opts.windowsVerbatimArguments, true);
  assert.strictEqual(run.opts.argv0, `"${run.file}"`);
  assert.ok(run.opts.timeout <= 15000);
  assert.ok(h.removed.includes(OLD_DIR), "leftover folder removed");
  assert.ok(log[0].startsWith("removed"));
});

test("leaves the folder when the uninstall didn't remove the app", () => {
  const h = harness({
    entries: [{ uninstallString: `"${OLD_UNINST}" /currentuser` }],
    appGoneAfterUninstall: false,
  });
  const log = removeOldWindowsInstall({ ...base, exec: h.exec, fsys: h.fsys });
  assert.ok(!h.removed.includes(OLD_DIR));
  assert.match(log[0], /left files/);
});

test("ignores entries that aren't the old uninstaller", () => {
  const h = harness({
    entries: [{ uninstallString: '"C:\\Users\\x\\AppData\\Local\\ABS2Kindle\\Update.exe" --uninstall' }],
  });
  removeOldWindowsInstall({ ...base, exec: h.exec, fsys: h.fsys });
  assert.strictEqual(h.calls.length, 1);
});

test("never uninstalls the install that is running", () => {
  const h = harness({ entries: [{ uninstallString: `"${OLD_UNINST}" /currentuser` }] });
  const log = removeOldWindowsInstall({
    ...base,
    currentExe: `${OLD_DIR}\\ABS2Kindle.exe`,
    exec: h.exec,
    fsys: h.fsys,
  });
  assert.match(log[0], /running install/);
  assert.strictEqual(h.calls.length, 1);
});

test("a failed lookup is logged, not thrown", () => {
  const h = harness({ entries: [], lookupThrows: true });
  const log = removeOldWindowsInstall({ ...base, exec: h.exec, fsys: h.fsys });
  assert.match(log[0], /lookup failed/);
});
