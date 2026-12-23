const path = require("path");

// A copy of build/icons/256x256.png, kept in src/ so every build includes it.
const ICON_PATH = path.join(__dirname, "..", "assets", "icon.png");

/**
 * Give every window the app icon on Linux. An AppImage has no installed menu
 * entry for the desktop to take the icon from, so the window has to supply it.
 * Windows uses the icon inside the .exe.
 *
 * @param {Electron.App} app
 */
function setWindowIcons(app, platform = process.platform) {
  if (platform !== "linux") return;
  app.on("browser-window-created", (_, win) => {
    win.setIcon(ICON_PATH);
    // On Wayland an icon set before the window is on screen is dropped, and
    // each time the window is shown it starts without one.
    win.on("show", () => win.setIcon(ICON_PATH));
  });
}

module.exports = { ICON_PATH, setWindowIcons };
