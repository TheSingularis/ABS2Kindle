// abs2kindle:// links. After an SSO sign-in the browser opens
// abs2kindle://callback?code=…&state=…, and the system starts ABS2Kindle with
// that link. The single-instance lock then hands it to the running app.

const fs = require("fs");
const os = require("os");
const path = require("path");
const childProcess = require("child_process");

const SCHEME = "abs2kindle";
const CALLBACK_URL = `${SCHEME}://callback`;

// Not "abs2kindle.desktop": the deb, rpm and pacman packages use that name for
// their menu entry, and a hidden file of the same name would hide it.
const DESKTOP_FILE = "abs2kindle-sign-in.desktop";

/** The first abs2kindle:// link in a command line, or null. */
function findAppUrl(argv) {
  return (
    argv.find((a) => a.toLowerCase().startsWith(`${SCHEME}://`)) ?? null
  );
}

/** Quote one argument for the Exec line of a .desktop file. */
function quoteExecArg(arg) {
  // Without a desktop environment, xdg-open doesn't understand quotes, so
  // only use them for a path that needs them.
  if (/^[\w@+=:,./-]+$/.test(arg)) return arg;
  const quoted = arg.replace(/(["`$\\])/g, "\\$1").replace(/%/g, "%%");
  // Backslashes are unescaped once more when the file itself is read.
  return `"${quoted}"`.replace(/\\/g, "\\\\");
}

function desktopEntry(command) {
  return (
    [
      "[Desktop Entry]",
      "Type=Application",
      "Name=ABS2Kindle",
      "Comment=Finishes signing in to ABS2Kindle",
      // Ignored by the system once the app has been removed.
      `TryExec=${command[0].replace(/\\/g, "\\\\")}`,
      `Exec=${command.map(quoteExecArg).join(" ")} %u`,
      `MimeType=x-scheme-handler/${SCHEME};`,
      "NoDisplay=true",
    ].join("\n") + "\n"
  );
}

function run(command, args) {
  return new Promise((resolve) => {
    childProcess.execFile(command, args, { timeout: 10000 }, (e) => {
      if (e) console.warn(`url-handler: ${command} failed:`, e.code ?? e.message);
      resolve();
    });
  });
}

async function registerLinux(command, env) {
  const dir = path.join(
    env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
    "applications",
  );
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, DESKTOP_FILE), desktopEntry(command));
  await run("update-desktop-database", [dir]);
  await run("xdg-mime", ["default", DESKTOP_FILE, `x-scheme-handler/${SCHEME}`]);
}

/**
 * Make this copy of the app the one that opens abs2kindle:// links. Done at
 * each sign-in, so it stays right when the app has moved.
 * @param {Electron.App} app
 */
async function registerUrlHandler(app, { platform = process.platform, env = process.env } = {}) {
  // From source, Electron needs the app's folder as its first argument.
  const args = app.isPackaged ? [] : [app.getAppPath()];
  if (platform === "linux") {
    // A second start without this switch would fail where the first needed it.
    if (app.commandLine.hasSwitch("no-sandbox")) args.push("--no-sandbox");
    // An AppImage runs from a temporary mount; APPIMAGE is the file itself.
    await registerLinux([env.APPIMAGE || process.execPath, ...args], env);
  } else if (!app.setAsDefaultProtocolClient(SCHEME, process.execPath, args)) {
    throw new Error("The system refused the link handler");
  }
}

module.exports = {
  CALLBACK_URL,
  DESKTOP_FILE,
  findAppUrl,
  desktopEntry,
  registerUrlHandler,
};
