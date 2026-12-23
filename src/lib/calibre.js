const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const DOWNLOAD_URLS = {
  win32: "https://calibre-ebook.com/download_windows",
  darwin: "https://calibre-ebook.com/download_osx",
};

const toolName = () =>
  process.platform === "win32" ? "ebook-convert.exe" : "ebook-convert";

function isRunnableFile(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Trim a typed path, drop the quotes Windows' "Copy as path" adds, expand ~. */
function cleanPath(p) {
  const s = (p || "").trim().replace(/^"(.*)"$/, "$1").trim();
  return /^~(?=$|[\\/])/.test(s) ? os.homedir() + s.slice(1) : s;
}

/**
 * Find ebook-convert from the path in Settings. Accepts ebook-convert itself,
 * the folder it's in, a Calibre Portable folder, or Calibre's main program
 * (which must never be run as the converter, because it opens a window).
 */
function findFromCustomPath(custom) {
  if (!path.isAbsolute(custom)) return null;
  let candidates;
  if (/^calibre(-portable)?(\.exe)?$/i.test(path.basename(custom)) && isRunnableFile(custom)) {
    const dir = path.dirname(custom);
    candidates = [path.join(dir, toolName()), path.join(dir, "Calibre", toolName())];
  } else {
    candidates = [
      custom,
      path.join(custom, toolName()),
      path.join(custom, "Calibre", toolName()),
    ];
  }
  return candidates.find(isRunnableFile) || null;
}

/** On Windows, Calibre is typically not in PATH, so probe known install dirs. */
function findInWindowsInstallDirs() {
  const roots = [
    process.env["ProgramFiles"] || "C:\\Program Files",
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    process.env["LOCALAPPDATA"] || "",
  ];
  return (
    roots
      .map((root) => path.join(root, "Calibre2", "ebook-convert.exe"))
      .find((p) => fs.existsSync(p)) || null
  );
}

/**
 * The ebook-convert command to run. With no path in Settings this is the
 * Windows install folder or plain `ebook-convert` from PATH. Returns null when
 * a path is set but Calibre isn't there: a wrong path is reported, not ignored.
 */
function resolveEbookConvert(customPath) {
  const custom = cleanPath(customPath);
  if (custom) return findFromCustomPath(custom);
  if (process.platform === "win32") {
    return findInWindowsInstallDirs() || "ebook-convert";
  }
  return "ebook-convert";
}

/**
 * Probe for ebook-convert, for the status shown in Settings.
 * Returns { found, path: string|null, customPath: string, downloadUrl }.
 * customPath is empty when automatic detection was used. Never throws.
 */
function detectCalibre(customPath) {
  const custom = cleanPath(customPath);
  let found = null;
  if (custom) {
    found = findFromCustomPath(custom);
  } else if (process.platform === "win32") {
    found = findInWindowsInstallDirs();
  } else {
    try {
      found =
        execFileSync("which", ["ebook-convert"], {
          encoding: "utf8",
          timeout: 3000,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim() || null;
    } catch {}
  }
  return {
    found: !!found,
    path: found,
    customPath: custom,
    downloadUrl:
      DOWNLOAD_URLS[process.platform] ||
      "https://calibre-ebook.com/download_linux",
  };
}

module.exports = { detectCalibre, resolveEbookConvert };
