const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

/**
 * Versions up to v0.2.5 wrote a hidden "abs2kindle.desktop" to the user's
 * applications folder on every start. The deb, rpm and pacman packages use the
 * same file name for the real menu entry, and the user's copy wins, so the app
 * vanished from the menu. Remove that file and the script it pointed to.
 *
 * A file of the same name that the app didn't write is left alone.
 *
 * @returns {boolean} true if anything was removed
 */
function removeHiddenMenuEntry(homeDir) {
  if (process.platform !== "linux") return false;
  const dir = path.join(homeDir, ".local", "share", "applications");
  const entry = path.join(dir, "abs2kindle.desktop");
  const script = path.join(dir, "abs2kindle-url-handler.sh");
  let removed = false;

  try {
    const text = fs.readFileSync(entry, "utf8");
    if (text.includes(`Exec=${script} `) && /^NoDisplay=true$/m.test(text)) {
      fs.unlinkSync(entry);
      removed = true;
    }
  } catch (e) {
    if (e.code !== "ENOENT") console.warn("Menu entry clean-up:", e.message);
  }

  try {
    fs.unlinkSync(script);
    removed = true;
  } catch (e) {
    if (e.code !== "ENOENT") console.warn("Menu entry clean-up:", e.message);
  }

  if (removed) {
    // Refresh the link-handler cache. Not every desktop has this command.
    execFile("update-desktop-database", [dir], () => {});
  }
  return removed;
}

module.exports = { removeHiddenMenuEntry };
