// The text behind "Copy Diagnostics": versions, settings that matter for
// troubleshooting, and the end of the log. It is made to be pasted into a
// public GitHub issue, so it says whether something is set, never its value.

const fs = require("fs");
const os = require("os");
const { execFile } = require("child_process");

// GitHub refuses an issue longer than 65,536 characters.
const MAX_LOG_CHARS = 40000;

function linuxName() {
  try {
    const m = fs.readFileSync("/etc/os-release", "utf8").match(/^PRETTY_NAME="?([^"\n]+)/m);
    return m ? m[1] : "Linux";
  } catch {
    return "Linux";
  }
}

function describeSystem(platform = process.platform, env = process.env) {
  if (platform !== "linux") return `${os.version()} (${os.release()}, ${os.arch()})`;
  const desktop = env.XDG_CURRENT_DESKTOP || "unknown desktop";
  const session = env.XDG_SESSION_TYPE || "unknown session";
  return `${linuxName()} (kernel ${os.release()}, ${os.arch()}), ${desktop} on ${session}`;
}

/** "ebook-convert (calibre 7.6.0)" → "7.6.0"; null when it doesn't run. */
function calibreVersion(ebookConvert) {
  return new Promise((resolve) => {
    execFile(ebookConvert, ["--version"], { timeout: 10000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout).match(/calibre\s+([\d.]+)/i)?.[1] ?? "unknown version");
    });
  });
}

function describeServer(s) {
  if (!s.serverUrl) return "not set";
  const scheme = /^https:/i.test(s.serverUrl) ? "HTTPS" : "HTTP";
  const sso = s.authMethod === "oidc";
  const signedIn = !!(sso ? s.accessToken || s.apiKey : s.apiKey);
  return `set (${scheme}), ${sso ? "SSO" : "API key"}, ${signedIn ? "signed in" : "not signed in"}`;
}

/**
 * @param {object} p
 * @param {string} p.version        app version
 * @param {string} p.updateMode     velopack | notify | off
 * @param {object} p.settings
 * @param {string} p.ebookConvert   path to Calibre's ebook-convert
 * @param {boolean} p.kccFound
 * @param {string} p.kindles        summary of the last Kindle scan
 * @param {string} p.log            end of the log
 * @param {(text: string) => string} p.redact
 */
async function buildDiagnostics({ version, updateMode, settings, ebookConvert, kccFound, kindles, log, redact }) {
  const calibre = await calibreVersion(ebookConvert);
  const installs = {
    velopack: "updates itself",
    notify: "Linux package",
    off: "development build",
  };
  const v = process.versions;
  const facts = [
    `ABS2Kindle: ${version} (${installs[updateMode] || updateMode})`,
    `System: ${describeSystem()}`,
    `Electron: ${v.electron}, Chromium ${v.chrome}, Node ${v.node}`,
    `Server: ${describeServer(settings)}`,
    `Calibre: ${calibre || "not found"}`,
    `KCC: ${kccFound ? "found" : "not found"}`,
    `Comics: converter ${settings.comicConverter || "auto"}, model ${settings.kccProfile || "KPW5"}, manga ${settings.comicManga ? "on" : "off"}, colour ${settings.comicColor ? "on" : "off"}`,
    `Send to KOReader: ${settings.koreaderMode ? "on" : "off"}, ${settings.koreaderFolder ? "folder set" : "KOReader's home folder"}`,
    `Automatic updates: ${settings.autoCheckUpdates === false ? "off" : "on"}`,
    `Last Kindle scan: ${kindles}`,
  ];
  // Lines were redacted when they were written; again here covers anything
  // that has become known since. A code fence in the log would end ours early.
  const safeLog = redact(log).slice(-MAX_LOG_CHARS).replace(/```/g, "'''");
  return [
    "**ABS2Kindle diagnostics**",
    "",
    ...facts.map((f) => `- ${redact(f)}`),
    "",
    "<details><summary>Log</summary>",
    "",
    "```",
    safeLog || "(empty)",
    "```",
    "",
    "</details>",
    "",
  ].join("\n");
}

/** One line about a detect-kindles result, without the Kindle's name. */
function describeKindles(result) {
  const devices = Array.isArray(result) ? result : (result?.devices ?? []);
  if (devices.length === 0) return "no Kindle found";
  return devices
    .map((d) => {
      const via = d.isMtpWindows ? "Windows MTP" : d.via || "mounted folder";
      return `Kindle via ${via}, ${d.error ? `error: ${d.error}` : `${d.bookCount ?? 0} books`}${d.koreader ? ", has KOReader" : ""}${d.folderError ? ", KOReader folder not found" : ""}`;
    })
    .join("; ");
}

module.exports = { buildDiagnostics, describeKindles, describeServer, describeSystem, MAX_LOG_CHARS };
