// App updates.
//
// Builds installed with Velopack (the Windows Setup.exe and the Linux
// AppImage) update themselves in place: the new version downloads in the
// background, and it is applied when the user clicks Restart or the next time
// the app starts. Other builds (deb, rpm, pacman, or anything run from source)
// can't update themselves, so they only check GitHub for a newer release and
// show a link to it.

const https = require("https");

const REPO = "TheSingularis/ABS2Kindle";
const REPO_URL = `https://github.com/${REPO}`;
const RELEASES_URL = `${REPO_URL}/releases/latest`;

// Wait a little after start-up so the first check doesn't compete with the
// library load, then check twice a day while the app stays open.
const FIRST_CHECK_DELAY_MS = 15 * 1000;
const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

// Loaded lazily and guarded: a missing or broken native module must never
// stop the app from starting.
let velopackModule;
function loadVelopack() {
  if (velopackModule === undefined) {
    try {
      velopackModule = require("velopack");
    } catch (e) {
      console.warn("updater: velopack unavailable:", e.message);
      velopackModule = null;
    }
  }
  return velopackModule;
}

// Must run before anything else in the main process. When the app was started
// by the Velopack installer or updater this may finish the job and exit.
// Outside a Velopack install it does nothing.
function runVelopackStartup(velopack = loadVelopack()) {
  if (!velopack) return;
  try {
    velopack.VelopackApp.build()
      // Windows only: replace an install made by the old (0.2.5 and
      // earlier) installer, keeping settings.
      .onAfterInstallFastCallback(() => {
        const { removeOldWindowsInstall } = require("./legacy-install");
        const lines = removeOldWindowsInstall();
        // Kept for troubleshooting: %TEMP%\abs2kindle-upgrade.log
        try {
          require("fs").appendFileSync(
            require("path").join(require("os").tmpdir(), "abs2kindle-upgrade.log"),
            lines.map((l) => `${new Date().toISOString()} ${l}\n`).join(""),
          );
        } catch (_) {}
      })
      .run();
  } catch (e) {
    console.warn("updater: Velopack start-up failed:", e.message);
  }
}

// "v1.2.3" / "1.2" / "1.2.3-beta.1" → [1, 2, 3]
function parseVersion(v) {
  const m = String(v || "")
    .trim()
    .replace(/^v/i, "")
    .match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

// Latest non-prerelease GitHub release: { version, url }. github.com
// redirects /releases/latest to /releases/tag/<tag>; reading the redirect
// avoids the API, which allows only 60 requests an hour per IP address.
function fetchLatestRelease() {
  return new Promise((resolve, reject) => {
    const req = https.request(
      RELEASES_URL,
      { method: "HEAD", headers: { "User-Agent": "ABS2Kindle" }, timeout: 15000 },
      (res) => {
        res.resume();
        const location = res.headers.location || "";
        const m = location.match(/\/releases\/tag\/([^/?#]+)/);
        if (res.statusCode >= 300 && res.statusCode < 400 && m) {
          const tag = decodeURIComponent(m[1]);
          resolve({ version: tag.replace(/^v/i, ""), url: location });
        } else {
          reject(new Error(`GitHub returned HTTP ${res.statusCode}`));
        }
      },
    );
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end();
  });
}

// Velopack's UpdateManager throws when the app wasn't installed by Velopack.
function createVelopackManager(velopack, source) {
  if (!velopack) return null;
  try {
    const src =
      source || new velopack.GithubSource(REPO_URL, undefined, false);
    return new velopack.UpdateManager(src);
  } catch (e) {
    console.log("updater: not a Velopack install:", e.message);
    return null;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.currentVersion   app.getVersion()
 * @param {boolean} opts.enabled         false in development builds
 * @param {() => boolean} opts.isAutoCheckOn  reads the user's setting
 * @param {() => boolean} opts.isBusy    true while books are being sent
 * @param {(state) => void} opts.onState pushes the state to the window
 * @param {() => void} opts.quit         app.quit()
 * @param {object} [opts.velopack]       the velopack module (tests)
 * @param {*} [opts.source]              update source override (tests)
 * @param {() => Promise} [opts.fetchLatest]  GitHub lookup (tests)
 */
function createUpdater({
  currentVersion,
  enabled,
  isAutoCheckOn,
  isBusy = () => false,
  onState = () => {},
  quit,
  velopack = enabled ? loadVelopack() : null,
  source,
  fetchLatest = fetchLatestRelease,
}) {
  const manager = enabled ? createVelopackManager(velopack, source) : null;
  const mode = !enabled ? "off" : manager ? "velopack" : "notify";

  // status: idle | checking | up-to-date | downloading | ready | available | error
  const state = {
    mode,
    currentVersion,
    status: "idle",
    version: null,
    progress: 0,
    url: null,
    error: null,
  };
  let pending = null; // Velopack UpdateInfo or VelopackAsset, once downloaded
  let running = null;
  let timer = null;

  function set(patch) {
    Object.assign(state, patch);
    onState({ ...state });
  }

  // An update downloaded in an earlier session but not applied yet.
  if (manager) {
    try {
      const asset = manager.getUpdatePendingRestart();
      if (asset) {
        pending = asset;
        state.status = "ready";
        state.version = asset.Version;
      }
    } catch (_) {}
  }

  async function runCheck() {
    if (mode === "off") return { ...state };
    if (state.status === "ready" || state.status === "downloading") {
      return { ...state };
    }
    set({ status: "checking", error: null, progress: 0 });
    try {
      if (mode === "velopack") {
        const info = await manager.checkForUpdatesAsync();
        if (!info) {
          set({ status: "up-to-date", version: null });
        } else {
          const version = info.TargetFullRelease.Version;
          set({ status: "downloading", version, progress: 0 });
          await manager.downloadUpdateAsync(info, (p) =>
            set({ progress: p }),
          );
          pending = info;
          set({ status: "ready", progress: 100 });
        }
      } else {
        const latest = await fetchLatest();
        if (isNewer(latest.version, currentVersion)) {
          set({ status: "available", version: latest.version, url: latest.url });
        } else {
          set({ status: "up-to-date", version: null, url: null });
        }
      }
    } catch (e) {
      console.warn("updater: check failed:", e.message);
      set({ status: "error", error: e.message || String(e) });
    }
    return { ...state };
  }

  // One check at a time; a second caller shares the first one's result.
  function check() {
    if (!running) {
      running = runCheck().finally(() => {
        running = null;
      });
    }
    return running;
  }

  function restartToUpdate() {
    if (!pending) return { ok: false, error: "No update is ready." };
    if (isBusy()) {
      return {
        ok: false,
        error: "Wait for the books being sent to finish, then restart.",
      };
    }
    try {
      manager.waitExitThenApplyUpdate(pending, false, true);
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
    quit();
    return { ok: true };
  }

  function start() {
    if (mode === "off" || timer) return;
    const tick = () => {
      if (isAutoCheckOn()) check();
    };
    timer = setTimeout(function loop() {
      tick();
      timer = setTimeout(loop, CHECK_INTERVAL_MS);
      timer.unref?.();
    }, FIRST_CHECK_DELAY_MS);
    timer.unref?.();
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  return {
    getState: () => ({ ...state }),
    check,
    restartToUpdate,
    start,
    stop,
  };
}

module.exports = {
  RELEASES_URL,
  runVelopackStartup,
  createUpdater,
  isNewer,
  parseVersion,
};
