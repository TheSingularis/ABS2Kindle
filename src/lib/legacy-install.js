// Removes a Windows install made by the old installer (electron-builder NSIS,
// 0.2.5 and earlier) when the Velopack installer runs, so that installing the
// new version replaces the old one instead of sitting beside it.
//
// Runs inside Velopack's after-install hook, which must finish within 30
// seconds and runs after Velopack has made its own shortcuts. Everything is
// synchronous and every failure is swallowed: the new install must never fail
// because the old one couldn't be removed.
//
// Settings live in %APPDATA%\ABS2Kindle and are shared by both installs; the
// old uninstaller is told to keep them (/KEEP_APP_DATA, --updated) and to
// leave the shortcuts alone (--keep-shortcuts), because Velopack's shortcuts
// have the same names and paths.

// Windows-only code; path.win32 also keeps the unit tests honest on Linux.
const path = require("path").win32;
const os = require("os");
const fs = require("fs");
const childProcess = require("child_process");

const OLD_UNINSTALLER = "Uninstall ABS2Kindle.exe";

// Per-user uninstall entries whose uninstaller is the old NSIS one. One
// PowerShell start-up (they are slow) also closes the old app if it is open,
// since files in use would stop the uninstall. Prints [{ uninstallString }].
const FIND_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$found = @(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' |
  Where-Object { $_.UninstallString -like '*${OLD_UNINSTALLER}*' })
foreach ($e in $found) {
  if ($e.UninstallString -match '^"([^"]+)"') {
    $dir = Split-Path -Parent $Matches[1]
    Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir + '\\', 'OrdinalIgnoreCase') } |
      Stop-Process -Force
  }
}
$found | ForEach-Object { [pscustomobject]@{ uninstallString = $_.UninstallString } } | ConvertTo-Json -Compress
`;

function runPowerShell(exec, script, timeout) {
  return exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout, windowsHide: true },
  );
}

// '"C:\\...\\Uninstall ABS2Kindle.exe" /currentuser' → the exe path.
function uninstallerPath(uninstallString) {
  const s = String(uninstallString || "").trim();
  const m = s.match(/^"([^"]+)"/) || s.match(/^(\S+\.exe)/i);
  return m ? m[1] : null;
}

function findOldInstalls(exec) {
  const out = runPowerShell(exec, FIND_SCRIPT, 12000).trim();
  if (!out) return [];
  const parsed = JSON.parse(out);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .map((e) => uninstallerPath(e.uninstallString))
    .filter(
      (p) => p && path.basename(p).toLowerCase() === OLD_UNINSTALLER.toLowerCase(),
    );
}

/**
 * @param {object} [deps] injectable for tests
 * @returns {string[]} what happened, for the log
 */
function removeOldWindowsInstall({
  platform = process.platform,
  exec = childProcess.execFileSync,
  fsys = fs,
  tmpdir = os.tmpdir(),
  currentExe = process.execPath,
} = {}) {
  const log = [];
  if (platform !== "win32") return log;
  let uninstallers;
  try {
    uninstallers = findOldInstalls(exec);
  } catch (e) {
    log.push(`lookup failed: ${e.message}`);
    return log;
  }

  for (const uninstaller of uninstallers) {
    const dir = path.dirname(uninstaller);
    try {
      // Never touch the install that is running this code.
      if (path.resolve(currentExe).toLowerCase().startsWith(path.resolve(dir).toLowerCase() + path.sep)) {
        log.push(`skipped ${dir}: it is the running install`);
        continue;
      }
      if (!fsys.existsSync(uninstaller)) {
        log.push(`skipped ${dir}: uninstaller missing`);
        continue;
      }

      // Run a copy, as electron-builder's own installer does, so the
      // uninstaller can delete its folder. _?= keeps it in the foreground
      // (we wait for it) and must be last and unquoted.
      const copy = path.join(tmpdir, "abs2kindle-old-uninstaller.exe");
      fsys.copyFileSync(uninstaller, copy);
      try {
        // Started straight from this process: the old uninstaller skips its
        // "close the running app" step when its parent is ABS2Kindle.exe,
        // which would otherwise kill this hook. Verbatim arguments, so argv0
        // carries its own quotes in case the temp path has spaces.
        exec(
          copy,
          [
            "/S",
            "/KEEP_APP_DATA",
            "/currentuser",
            "--keep-shortcuts",
            "--updated",
            `_?=${dir}`,
          ],
          {
            argv0: `"${copy}"`,
            timeout: 14000,
            windowsHide: true,
            windowsVerbatimArguments: true,
          },
        );
      } finally {
        try {
          fsys.rmSync(copy, { force: true });
        } catch (_) {}
      }

      // With _?= the uninstaller can't delete itself; clear what's left once
      // the app itself is gone.
      if (!fsys.existsSync(path.join(dir, "ABS2Kindle.exe"))) {
        try {
          fsys.rmSync(dir, { recursive: true, force: true });
        } catch (_) {}
        log.push(`removed ${dir}`);
      } else {
        log.push(`uninstall left files in ${dir}`);
      }
    } catch (e) {
      log.push(`failed for ${dir}: ${e.message}`);
    }
  }
  return log;
}

module.exports = { removeOldWindowsInstall, uninstallerPath };
