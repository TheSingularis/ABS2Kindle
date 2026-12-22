// Velopack must run first: when the installer or updater starts the app it
// may finish its work here and exit. It does nothing in other builds.
require("./lib/updater").runVelopackStartup();

const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  session,
  shell,
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const execFile = require("child_process").execFile;

const { settingsStore, loadSettings, saveSettings } = require("./lib/settings");
const log = require("./lib/log");
const {
  buildDiagnostics,
  describeKindles,
  MAX_LOG_CHARS,
} = require("./lib/diagnostics");

// Must come before the first ipcMain.handle().
log.logIpcFailures(ipcMain);

// ── Windows MTP ASIN cache ────────────────────────────────────
// Maps filename (e.g. "My Book.azw3") → ASIN string.
// Persisted to userData so cover matching works after app restarts.
const ASIN_CACHE_PATH = path.join(
  app.getPath("userData"),
  "kindle-asin-cache.json",
);
let asinCache = {};
try {
  if (fs.existsSync(ASIN_CACHE_PATH)) {
    asinCache = JSON.parse(fs.readFileSync(ASIN_CACHE_PATH, "utf8"));
  }
} catch (_) {
  asinCache = {};
}

function saveAsinCache() {
  try {
    fs.writeFileSync(ASIN_CACHE_PATH, JSON.stringify(asinCache, null, 2));
  } catch (_) {}
}
const { absRequest, downloadFile } = require("./lib/abs-client");
const { isCancelled, throwIfCancelled } = require("./lib/cancel");
const {
  createAuth,
  currentToken,
  tokensFromLoginResponse,
} = require("./lib/auth");

// Picks the token for each ABS request and keeps an SSO session alive.
const auth = createAuth({
  settingsStore,
  saveSettings,
  onTokenChanged: (token) => {
    console.log("auth: SSO access token renewed");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("auth-token-changed", { authToken: token });
    }
  },
  onSignInRequired: () => {
    console.warn("auth: SSO session is over, sign-in required");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("auth-sign-in-required");
    }
  },
});

// Settings as the window sees them: the refresh token stays in this process,
// and authToken is the token to put in cover image URLs.
function settingsForWindow() {
  const { refreshToken, ...rest } = settingsStore;
  return { ...rest, authToken: currentToken(settingsStore) };
}
const {
  findKindleMounts,
  findKindleMountsWindows,
  findKmtpdDevices,
  findJmtpfsDevices,
} = require("./lib/kindle-detect");
const {
  DOLPHIN_BLOCKING_ERROR,
  CALIBRE_NOT_FOUND_ERROR,
  detectEbookFormat,
  convertEpubToAzw3,
  injectAsinIntoAzw3,
  readAsinFromBuffer,
  readAsinFromAzw3,
  copyToKindle,
  resolveEbookConvert,
} = require("./lib/kindle-transfer");
const { createCloseGuard } = require("./lib/close-guard");
const { createKindleNames } = require("./lib/kindle-names");

// Keeps two different books with the same title apart on the Kindle.
const kindleNames = createKindleNames({
  recordPath: path.join(app.getPath("userData"), "kindle-sent-files.json"),
  cachedAsin: (filename) => asinCache[filename] ?? null,
});
const {
  classifySpecialFormat,
  pickComicEbookFile,
  detectKcc,
  convertComic,
  KCC_PROFILES,
} = require("./lib/comic");

// ── Calibre detection ─────────────────────────────────────────
/**
 * Probes for ebook-convert (Calibre) on the system.
 * Returns { found: bool, path: string|null, downloadUrl: string }.
 * Never throws.
 */
function detectCalibre() {
  const { execFileSync } = require("child_process");
  const downloadUrl =
    process.platform === "win32"
      ? "https://calibre-ebook.com/download_windows"
      : process.platform === "darwin"
        ? "https://calibre-ebook.com/download_osx"
        : "https://calibre-ebook.com/download_linux";

  if (process.platform === "win32") {
    const candidates = [
      path.join(
        process.env["ProgramFiles"] || "C:\\Program Files",
        "Calibre2",
        "ebook-convert.exe",
      ),
      path.join(
        process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
        "Calibre2",
        "ebook-convert.exe",
      ),
      path.join(
        process.env["LOCALAPPDATA"] || "",
        "Calibre2",
        "ebook-convert.exe",
      ),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return { found: true, path: c, downloadUrl };
    }
    return { found: false, path: null, downloadUrl };
  }

  // Linux/macOS: try `which ebook-convert`
  try {
    const p = execFileSync("which", ["ebook-convert"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { found: !!p, path: p || null, downloadUrl };
  } catch {
    return { found: false, path: null, downloadUrl };
  }
}

// ── Window ────────────────────────────────────────────────────
let mainWindow;

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });
  win.on(
    "close",
    createCloseGuard({
      isBusy: () => sendsInFlight > 0,
      confirmClose: async () => {
        const { response } = await dialog.showMessageBox(win, {
          type: "warning",
          title: "ABS2Kindle",
          message: "Books are still being sent to your Kindle",
          detail:
            "If you close ABS2Kindle now, the remaining books won't be sent, and the current one may be left incomplete on the Kindle.",
          buttons: ["Keep Sending", "Close Anyway"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        return response === 1;
      },
      close: () => {
        if (!win.isDestroyed()) win.close();
      },
    }),
  );
  // Errors in the window. The source address is left out: for a cover image
  // it holds the server address and the token.
  win.webContents.on("console-message", ({ level, message }) => {
    if (level === "error") console.error("window:", message);
  });
  win.webContents.on("render-process-gone", (_, details) =>
    console.error("window: process gone:", details.reason, details.exitCode),
  );
  win.loadFile(path.join(__dirname, "renderer/index.html"));
  mainWindow = win;
}

// ── Linux protocol handler (.desktop + socat wrapper) ────────
function registerLinuxProtocol() {
  if (process.platform !== "linux") return;
  const { execSync } = require("child_process");
  const desktopDir = path.join(os.homedir(), ".local", "share", "applications");
  const desktopPath = path.join(desktopDir, "abs2kindle.desktop");
  const wrapperPath = path.join(desktopDir, "abs2kindle-url-handler.sh");

  // Tiny shell script: forwards the URL to the running app via the Unix socket.
  // Uses node (always available in this app's context) to write + close cleanly.
  const wrapperScript =
    [
      "#!/bin/sh",
      `# Forwards abs2kindle:// URLs to the running ABS2Kindle instance via socket`,
      `SOCK="${path.join(os.tmpdir(), "abs2kindle.sock")}"`,
      `URL="$1"`,
      `if command -v socat >/dev/null 2>&1; then`,
      `  printf '%s' "$URL" | socat -t1 - UNIX-CONNECT:"$SOCK"`,
      `elif command -v node >/dev/null 2>&1; then`,
      `  node -e "const n=require('net'),c=n.createConnection('$SOCK',()=>{c.end(process.argv[1])});c.on('error',()=>{})" "$URL"`,
      `else`,
      `  printf '%s' "$URL" | nc -q1 -U "$SOCK" 2>/dev/null || printf '%s' "$URL" | nc -U "$SOCK"`,
      `fi`,
    ].join("\n") + "\n";

  const desktopContents =
    [
      "[Desktop Entry]",
      "Name=ABS2Kindle",
      "Type=Application",
      `Exec=${wrapperPath} %u`,
      "MimeType=x-scheme-handler/abs2kindle;",
      "NoDisplay=true",
    ].join("\n") + "\n";

  try {
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.writeFileSync(wrapperPath, wrapperScript);
    fs.chmodSync(wrapperPath, 0o755);
    fs.writeFileSync(desktopPath, desktopContents);
    execSync(
      `xdg-mime default abs2kindle.desktop x-scheme-handler/abs2kindle`,
      { stdio: "ignore" },
    );
    try {
      execSync(`update-desktop-database ${desktopDir}`, { stdio: "ignore" });
    } catch {}
    console.log("Protocol handler registered via wrapper:", wrapperPath);
  } catch (e) {
    console.error("Failed to register protocol handler:", e.message);
  }
}

// ── IPC: Settings ─────────────────────────────────────────────
ipcMain.handle("ping", async () => "pong");

ipcMain.handle("check-calibre", async () => detectCalibre());

ipcMain.handle("check-kcc", async (_, { kccPath } = {}) => {
  const r = detectKcc(kccPath ?? settingsStore.kccPath);
  return { found: r.found, path: r.path, profiles: KCC_PROFILES };
});

ipcMain.handle("get-settings", async () => {
  // Renew an SSO access token that is about to expire before the window
  // builds cover URLs with it. Don't hold up the window for long if the
  // server is unreachable.
  let timer;
  await Promise.race([
    auth.getToken().catch(() => {}),
    new Promise((r) => (timer = setTimeout(r, 5000))),
  ]);
  clearTimeout(timer);
  return settingsForWindow();
});
ipcMain.handle("save-settings", (_, data) => {
  saveSettings(data);
  return { ok: true };
});

// Hits the public /ping endpoint — no auth required.
// Returns { ok: true } when the server responds with { "success": true }.
ipcMain.handle("ping-server", async (_, { serverUrl }) => {
  return new Promise((resolve) => {
    try {
      const url = new URL(`${serverUrl}/ping`);
      const lib = url.protocol === "https:" ? https : http;
      const req = lib.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: "GET",
          rejectUnauthorized: false,
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            try {
              const json = JSON.parse(data);
              if (json?.success === true) resolve({ ok: true });
              else resolve({ ok: false, error: "Not an ABS server" });
            } catch {
              resolve({ ok: false, error: "Could not parse response" });
            }
          });
        },
      );
      req.on("error", (e) => resolve({ ok: false, error: e.message }));
      req.end();
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
});

// Hits the public /status endpoint — no auth required.
// Returns { available: true } when the server's authActiveAuthMethods includes "openid".
ipcMain.handle("check-oidc-available", async (_, { serverUrl }) => {
  return new Promise((resolve) => {
    try {
      const url = new URL(`${serverUrl}/status`);
      const lib = url.protocol === "https:" ? https : http;
      const req = lib.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: "GET",
          rejectUnauthorized: false,
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            try {
              const json = JSON.parse(data);
              const methods = json?.authMethods;
              resolve({
                available: Array.isArray(methods) && methods.includes("openid"),
              });
            } catch {
              resolve({ available: false });
            }
          });
        },
      );
      req.on("error", () => resolve({ available: false }));
      req.end();
    } catch {
      resolve({ available: false });
    }
  });
});

ipcMain.handle("test-connection", async (_, { serverUrl, apiKey }) => {
  return new Promise((resolve) => {
    try {
      const url = new URL(`${serverUrl}/api/libraries`);
      const lib = url.protocol === "https:" ? https : http;
      const req = lib.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: "GET",
          headers: { Authorization: `Bearer ${apiKey}` },
          rejectUnauthorized: false,
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            try {
              const json = JSON.parse(data);
              if (json?.libraries)
                resolve({ ok: true, count: json.libraries.length });
              else resolve({ ok: false, error: "Unexpected response" });
            } catch {
              resolve({ ok: false, error: "Could not parse response" });
            }
          });
        },
      );
      req.on("error", (e) => resolve({ ok: false, error: e.message }));
      req.end();
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
});

// ── IPC: OIDC Login ───────────────────────────────────────────
// Opens the ABS OIDC flow in a dedicated BrowserWindow.
// Uses PKCE (S256) as required by the ABS OAuth2 implementation.
// On success the access and refresh tokens are saved here (ABS 2.26+; older
// servers only send the non-expiring user.token) and { ok: true } is returned.

// PKCE helpers (Node built-ins only, no extra deps)
function generateVerifier() {
  return crypto.randomBytes(40).toString("hex"); // 80-char hex → >256 bits
}

function generateChallenge(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url"); // base64url without padding
}

function generateState() {
  return crypto.randomBytes(20).toString("hex");
}

ipcMain.handle("start-oidc-login", async (event, { serverUrl }) => {
  const verifier = generateVerifier();
  const challenge = generateChallenge(verifier);
  const state = generateState();

  // Use a dedicated, isolated session so OIDC cookies don't bleed into the
  // main app session and can be cleaned up completely afterwards.
  const oidcSession = session.fromPartition("persist:oidc-flow", {
    cache: false,
  });

  // Build the initial /auth/openid URL — ABS will 302-redirect to the IdP,
  // and after login the IdP posts back to /auth/openid/mobile-redirect which
  // in turn 302-redirects to abs2kindle://callback?code=…&state=…
  const authUrl = new URL(`${serverUrl}/auth/openid`);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("redirect_uri", "abs2kindle://callback");
  authUrl.searchParams.set("client_id", "ABS2Kindle");
  authUrl.searchParams.set("state", state);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      // Clean up the OIDC session cookies so stale state never affects future flows.
      oidcSession.clearStorageData().catch(() => {});
      if (!win.isDestroyed()) win.close();
      resolve(result);
    };

    const win = new BrowserWindow({
      width: 900,
      height: 700,
      parent: mainWindow,
      modal: true,
      autoHideMenuBar: true,
      webPreferences: {
        session: oidcSession,
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    // Intercept the abs2kindle://callback redirect that the ABS mobile-redirect
    // endpoint issues after the IdP logs the user in.
    win.webContents.on("will-navigate", (e, navUrl) => {
      if (!navUrl.startsWith("abs2kindle://callback")) return;
      e.preventDefault();
      handleCallback(navUrl);
    });

    // Electron also fires will-redirect for 302 responses; cover that path too.
    win.webContents.on("will-redirect", (e, navUrl) => {
      if (!navUrl.startsWith("abs2kindle://callback")) return;
      e.preventDefault();
      handleCallback(navUrl);
    });

    win.on("closed", () => {
      if (!settled) finish({ ok: false, error: "Login window was closed" });
    });

    win.loadURL(authUrl.toString()).catch((err) => {
      finish({ ok: false, error: err.message });
    });

    async function handleCallback(callbackUrl) {
      try {
        const parsed = new URL(callbackUrl);
        const returnedState = parsed.searchParams.get("state");
        const code = parsed.searchParams.get("code");

        if (returnedState !== state) {
          return finish({
            ok: false,
            error: "OIDC state mismatch — possible CSRF",
          });
        }
        if (!code) {
          return finish({ ok: false, error: "No code received in callback" });
        }

        // Exchange the code for a token via /auth/openid/callback.
        // The session cookies from the /auth/openid request must accompany this
        // call — we pull them from the OIDC session's cookie store.
        const serverOrigin = new URL(serverUrl).origin;
        const cookieList = await oidcSession.cookies.get({ url: serverOrigin });
        const cookieHeader = cookieList
          .map((c) => `${c.name}=${c.value}`)
          .join("; ");

        const tokenUrl = new URL(`${serverUrl}/auth/openid/callback`);
        tokenUrl.searchParams.set("state", state);
        tokenUrl.searchParams.set("code", code);
        tokenUrl.searchParams.set("code_verifier", verifier);

        const tokenResult = await new Promise((res, rej) => {
          const parsed2 = tokenUrl;
          const lib2 = parsed2.protocol === "https:" ? https : http;
          const req = lib2.request(
            {
              hostname: parsed2.hostname,
              port: parsed2.port || (parsed2.protocol === "https:" ? 443 : 80),
              path: parsed2.pathname + parsed2.search,
              method: "GET",
              headers: {
                Cookie: cookieHeader,
                Accept: "application/json",
              },
              rejectUnauthorized: false,
            },
            (r) => {
              let data = "";
              r.on("data", (c) => (data += c));
              r.on("end", () => {
                try {
                  res({ status: r.statusCode, body: JSON.parse(data) });
                } catch {
                  res({ status: r.statusCode, body: data });
                }
              });
            },
          );
          req.on("error", rej);
          req.end();
        });

        // Since ABS 2.26 the response holds a short-lived accessToken and,
        // because this is the "openid-mobile" flow, a refreshToken. Don't use
        // user.token from those servers: it's the old non-expiring token,
        // which can be stale after the server's token secret changes.
        const tokens =
          tokenResult.status === 200
            ? tokensFromLoginResponse(tokenResult.body)
            : null;
        if (!tokens) {
          const msg =
            typeof tokenResult.body === "string"
              ? tokenResult.body
              : (tokenResult.body?.error ?? `HTTP ${tokenResult.status}`);
          return finish({ ok: false, error: `Token exchange failed: ${msg}` });
        }

        auth.setSsoTokens({ serverUrl, ...tokens });
        finish({ ok: true });
      } catch (err) {
        finish({ ok: false, error: err.message });
      }
    }
  });
});

// ── IPC: Library ─────────────────────────────────────────────

ipcMain.handle("get-libraries", async () => {
  const { serverUrl } = settingsStore;
  try {
    const result = await auth.withToken((token) =>
      absRequest(serverUrl, token, "libraries"),
    );
    return result?.libraries ?? [];
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle("get-books", async (_, { libraryId }) => {
  const { serverUrl } = settingsStore;
  try {
    let all = [];
    let page = 0;
    const limit = 100;
    while (true) {
      const result = await auth.withToken((token) =>
        absRequest(
          serverUrl,
          token,
          `libraries/${libraryId}/items?limit=${limit}&page=${page}`,
        ),
      );
      const items =
        result?.results?.results ?? result?.results ?? result?.items ?? [];
      all = all.concat(items);
      if (items.length < limit) break;
      page++;
    }
    return { results: all };
  } catch (e) {
    return { error: e.message };
  }
});

// The library list only shows an item's main ebook. This looks at the whole
// item, so a comic kept as an extra file still counts.
ipcMain.handle("has-sendable-file", async (_, { itemId }) => {
  const { serverUrl } = settingsStore;
  try {
    const item = await auth.withToken((token) =>
      absRequest(serverUrl, token, `items/${itemId}`),
    );
    return { ok: !!(item?.media?.ebookFile || pickComicEbookFile(item)) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ── IPC: Personalized Home Shelves ────────────────────────────
// Returns the same shelves ABS shows on its Home page, scoped to the
// authenticated user (continue-series, recently-added, recent-series,
// recommended, listen-again, newest-authors, etc.)
ipcMain.handle("get-personalized", async (_, { libraryId }) => {
  const { serverUrl } = settingsStore;
  try {
    const shelves = await auth.withToken((token) =>
      absRequest(serverUrl, token, `libraries/${libraryId}/personalized?limit=20`),
    );
    if (!Array.isArray(shelves)) {
      return { ok: false, error: "Unexpected response from server" };
    }
    return { ok: true, shelves };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ── IPC: Kindle detection ─────────────────────────────────────
let lastKindleScan = "not scanned yet";

ipcMain.handle("detect-kindles", async () => {
  const result = await detectKindles();
  lastKindleScan = describeKindles(result);
  console.log("detect-kindles:", lastKindleScan);
  return result;
});

async function detectKindles() {
  // -- Windows handling --
  if (process.platform === "win32") return findKindleMountsWindows();

  // -- Linux handling --

  // 1. GVFS / USB mass storage (GNOME and non-KDE)
  const found = findKindleMounts();
  if (found.length > 0) return found;

  // 2. KDE kmtpd D-Bus (no udev rule required)
  const kmtpd = findKmtpdDevices();
  if (kmtpd.length > 0) return kmtpd;

  // 3. jmtpfs FUSE (non-KDE fallback)
  const { execSync } = require("child_process");
  try {
    execSync("which jmtpfs", { stdio: "ignore" });
    return findJmtpfsDevices();
  } catch {
    return [];
  }
}

// ── IPC: Transfer ─────────────────────────────────────────────
// Books currently being sent; an update restart waits until this is 0, and
// closing the window asks first.
let sendsInFlight = 0;
const trackSend =
  (handler) =>
  async (...args) => {
    sendsInFlight++;
    try {
      return await handler(...args);
    } finally {
      sendsInFlight--;
    }
  };

// Cancels the running send. Books that haven't reached the copy step stop at
// once. A copy that has started always finishes: neither KDE nor Windows can
// stop one cleanly, and stopping it would leave half a book on the Kindle.
let sendCancel = new AbortController();
ipcMain.handle("cancel-send", () => sendCancel.abort());

ipcMain.handle(
  "send-to-kindle",
  trackSend(async (event, { itemIds, kindleDocumentsPath, device }) => {
    sendCancel = new AbortController();
    const { signal } = sendCancel;
    const { serverUrl } = settingsStore;
    const total = itemIds.length;
    const results = [];

    // Serialise all Kindle writes — MTP (kmtpd/kioclient5) only handles one
    // operation at a time; even for GVFS devices this is the safest approach
    // and copy is by far the fastest step so the serial bottleneck is minimal.
    let copyQueue = Promise.resolve();
    // Each caller sees its own copy fail; the queue itself always carries on.
    const serialCopy = (fn) => {
      const copy = copyQueue.then(fn);
      copyQueue = copy.catch(() => {});
      return copy;
    };

    // Shared abort flag — set on dolphin-blocking so pending copies are skipped.
    let abortCopies = false;

    // Process up to CONCURRENCY books through steps 1-4 simultaneously,
    // then funnel each through the serial copy gate for step 5.
    const CONCURRENCY = 3;
    const executing = new Set();

    const processItem = async (itemId, index) => {
      const tmpDir = os.tmpdir();
      let epubPath = null;
      let azw3Path = null;
      let comicTmpDir = null; // KCC output folder, removed after transfer

      const progress = (status, extra = {}) => {
        const step = `send-to-kindle: ${index + 1}/${total} ${status}`;
        if (extra.error) console.error(`${step}: ${extra.error}`);
        else console.log(step);
        event.sender.send("transfer-progress", {
          current: index + 1,
          total,
          itemId,
          status,
          ...extra,
        });
      };

      try {
        throwIfCancelled(signal);

        // ── Step 1: fetch metadata ────────────────────────────
        progress("downloading");
        const item = await auth.withToken((token) =>
          absRequest(serverUrl, token, `items/${itemId}`),
        );
        throwIfCancelled(signal);
        const meta = item?.media?.metadata ?? {};
        const title = meta.title ?? itemId;
        const asin = meta.asin ?? null;
        const author =
          meta.authorName ??
          (Array.isArray(meta.authors)
            ? meta.authors.map((a) => a?.name).filter(Boolean).join(", ")
            : "");
        // What someone reads is private; keep it out of the log.
        log.hide(title, "title");
        log.hide(author, "author");

        // ── Step 2: download ebook to tmp ─────────────────────
        // Use itemId in filename to avoid collisions on concurrent downloads
        // of books that happen to sanitize to the same title.
        // If the item folder holds a comic (CBZ/CBR/CB7), send that rather
        // than the primary ebook, which ABS sets to the EPUB when both exist.
        // Items without a comic file download the primary ebook as before.
        const comicFile = pickComicEbookFile(item);
        epubPath = path.join(tmpDir, `abs2k_${itemId}.epub`);
        const ebookUrl =
          comicFile && !comicFile.primary
            ? `${serverUrl}/api/items/${itemId}/ebook/${encodeURIComponent(comicFile.ino)}`
            : `${serverUrl}/api/items/${itemId}/ebook`;
        await auth.withToken((token) =>
          downloadFile(ebookUrl, token, epubPath, { signal }),
        );

        // ABS may serve MOBI/AZW3 instead of EPUB — detect from magic bytes
        // and rename so Calibre picks the right input plugin.
        const ebookFmt = detectEbookFormat(epubPath);

        // Comics and PDFs take their own path (src/lib/comic.js). For every
        // file the EPUB/MOBI path handles, this is null and nothing below
        // changes.
        const special = classifySpecialFormat(epubPath, ebookFmt, {
          expectComic: !!comicFile,
        });
        let outExt = "azw3";
        let asinWritten = asin;

        if (special && special.kind === "pdf") {
          // Kindles read PDF natively — send it unchanged.
          const pdfPath = path.join(tmpDir, `abs2k_${itemId}.pdf`);
          fs.renameSync(epubPath, pdfPath);
          epubPath = null;
          azw3Path = pdfPath;
          outExt = "pdf";
          asinWritten = null;
        } else if (special && special.kind === "comic") {
          const comicPath = path.join(
            tmpDir,
            `abs2k_${itemId}.${special.comicExt}`,
          );
          fs.renameSync(epubPath, comicPath);
          epubPath = comicPath;

          progress("converting", { title });
          const converted = await convertComic({
            srcPath: comicPath,
            tmpDir,
            itemId,
            ebookConvert: resolveEbookConvert(),
            settings: settingsStore,
            meta: { title, author },
            signal,
          });
          fs.unlinkSync(epubPath);
          epubPath = null;
          azw3Path = converted.outPath;
          comicTmpDir = converted.cleanupDir;
          outExt = converted.ext;

          // Calibre's comic AZW3 has the same EXTH layout as its EPUB output,
          // so the same ASIN patch applies. KCC's dual MOBI/AZW3 file is left
          // untouched. A failed patch on a comic is not fatal.
          asinWritten = null;
          if (asin && converted.ext === "azw3") {
            try {
              injectAsinIntoAzw3(azw3Path, asin);
              asinWritten = asin;
            } catch (injErr) {
              console.warn(
                `send-to-kindle: ASIN injection skipped for comic "${title}": ${injErr.message}`,
              );
            }
          }
        } else {
          if (ebookFmt === "unknown") {
            throw new Error(
              `Unsupported ebook format — ABS returned an unrecognised file for "${title}". Supported formats are EPUB, MOBI/AZW3, CBZ, CBR, CB7 and PDF.`,
            );
          }
          if (ebookFmt === "mobi") {
            // Rename to .mobi so Calibre uses the mobi_input plugin for conversion.
            const mobiPath = path.join(tmpDir, `abs2k_${itemId}.mobi`);
            fs.renameSync(epubPath, mobiPath);
            epubPath = mobiPath;
          }

          // ── Step 3: convert to AZW3 ──────────────────────────
          progress("converting", { title });
          azw3Path = path.join(tmpDir, `abs2k_${itemId}.azw3`);
          await convertEpubToAzw3(epubPath, azw3Path, { signal });
          fs.unlinkSync(epubPath);
          epubPath = null;

          // ── Step 4: inject real ASIN into AZW3 ───────────────
          if (asin) {
            injectAsinIntoAzw3(azw3Path, asin);
          } else {
            console.warn(
              `send-to-kindle: no ASIN for "${title}" — skipping injection`,
            );
          }
        }

        // ── Step 5: copy AZW3 to Kindle (serialised) ─────────
        // Enqueue into the serial copy gate so only one MTP write runs at a time.
        await serialCopy(async () => {
          // The last chance to cancel: from here on the copy runs to the end.
          throwIfCancelled(signal);
          if (abortCopies) {
            // A previous copy was dolphin-blocked; skip remaining copies.
            throw new Error("Not sent, because the device was busy");
          }
          progress("copying", { title });
          // Chosen here, inside the queue, so it sees the copies before it.
          const filename = kindleNames.choose({
            device,
            documentsPath: kindleDocumentsPath,
            title,
            author,
            ext: outExt,
            itemId,
            asin,
          });
          const destPath = kindleDocumentsPath
            ? path.join(kindleDocumentsPath, filename)
            : filename;
          try {
            await copyToKindle(azw3Path, destPath, device);
          } catch (e) {
            // Set here, not in the outer catch, so it's in place before the
            // next queued copy starts.
            if (e.message === DOLPHIN_BLOCKING_ERROR) abortCopies = true;
            throw e;
          }
          kindleNames.noteSent({
            device,
            documentsPath: kindleDocumentsPath,
            filename,
            itemId,
            asin: asinWritten,
          });
          // Cache ASIN for Windows MTP (no direct file read possible later)
          if (device && device.isMtpWindows && asinWritten) {
            asinCache[path.basename(destPath)] = asinWritten;
            saveAsinCache();
          }
          fs.unlinkSync(azw3Path);
          azw3Path = null;
          if (comicTmpDir) {
            fs.rmSync(comicTmpDir, { recursive: true, force: true });
            comicTmpDir = null;
          }
        });

        progress("done", { title });
        results.push({ itemId, title, ok: true });
      } catch (e) {
        // Best-effort cleanup of any leftover tmp files
        try {
          if (epubPath && fs.existsSync(epubPath)) fs.unlinkSync(epubPath);
        } catch (_) {}
        try {
          if (azw3Path && fs.existsSync(azw3Path)) fs.unlinkSync(azw3Path);
        } catch (_) {}
        try {
          if (comicTmpDir)
            fs.rmSync(comicTmpDir, { recursive: true, force: true });
        } catch (_) {}

        const isDolphinBlocking = e.message === DOLPHIN_BLOCKING_ERROR;
        const isCalibreMissing = e.message === CALIBRE_NOT_FOUND_ERROR;

        if (isCancelled(e)) {
          progress("cancelled");
          results.push({ itemId, ok: false, error: "cancelled" });
          return;
        }

        const progressStatus = isDolphinBlocking
          ? "dolphin-blocking"
          : isCalibreMissing
            ? "calibre-missing"
            : "error";
        const progressError = isDolphinBlocking
          ? "Another app may be using the Kindle. Close any file manager windows showing it and try again."
          : isCalibreMissing
            ? "Calibre is required for conversion. Download it at https://calibre-ebook.com/download"
            : e.message;

        progress(progressStatus, { error: progressError });

        results.push({
          itemId,
          ok: false,
          error: progressStatus,
          message: progressError,
        });
      }
    };

    // Concurrency pool — kick off up to CONCURRENCY tasks at once, starting
    // a new one each time a running task finishes.
    for (let i = 0; i < itemIds.length; i++) {
      const p = processItem(itemIds[i], i).finally(() => executing.delete(p));
      executing.add(p);
      if (executing.size >= CONCURRENCY) await Promise.race(executing);
    }
    // Wait for all in-flight tasks to settle before returning.
    await Promise.allSettled(executing);

    return { results };
  }),
);

// ──── Kindle Book Management ──────────────────────────────────

/**
 * Copy a single file from a Windows MTP device to a temp directory via
 * Shell.Application CopyHere, then return the full local path of the copy.
 * The caller is responsible for deleting the file when done.
 */
function copyFromKindleToTemp(device, filename, tmpDir) {
  const psEsc = (s) => s.replace(/'/g, "''");
  const script = `
    $shell = New-Object -ComObject Shell.Application
    $dev = $shell.NameSpace(17).Items() | Where-Object { $_.Name -eq '${psEsc(device.deviceName)}' }
    if (-not $dev) { Write-Error "Device not found"; exit 1 }
    $storage = $dev.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(device.storageName)}' }
    if (-not $storage) { Write-Error "Storage not found"; exit 1 }
    $docs = $storage.GetFolder.Items() | Where-Object { $_.Name -eq 'documents' }
    if (-not $docs) { Write-Error "Documents not found"; exit 1 }
    $file = $docs.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(filename)}' }
    if (-not $file) { Write-Error "File not found"; exit 1 }
    $tmpShell = $shell.NameSpace('${psEsc(tmpDir)}')
    $tmpShell.CopyHere($file)
    $dest = Join-Path '${psEsc(tmpDir)}' '${psEsc(filename)}'
    $timeout = 60; $elapsed = 0
    while ($elapsed -lt $timeout) {
      if (Test-Path $dest) { Write-Output $dest; exit 0 }
      Start-Sleep -Milliseconds 500; $elapsed += 0.5
    }
    Write-Error "Timeout waiting for copy"; exit 1
  `;
  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 90000 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()));
        else resolve(stdout.trim());
      },
    );
  });
}

/**
 * Background task: for each uncached AZW3/MOBI on a Windows MTP Kindle,
 * copy to temp, read ASIN, delete, cache, and push a kindle-asin-resolved
 * event to the renderer. Runs serially — MTP is not safe for concurrent ops.
 */
async function resolveAsinBackground(filenames, device, sender) {
  for (const filename of filenames) {
    if (sender.isDestroyed()) return;
    // Skip if resolved by a concurrent call (e.g. user re-detected)
    if (asinCache[filename]) {
      sender.send("kindle-asin-resolved", {
        filename,
        asin: asinCache[filename],
      });
      continue;
    }
    const tmpDir = path.join(
      os.tmpdir(),
      `abs2kindle_asin_${crypto.randomBytes(4).toString("hex")}`,
    );
    let tmpFile = null;
    try {
      fs.mkdirSync(tmpDir, { recursive: true });
      tmpFile = await copyFromKindleToTemp(device, filename, tmpDir);
      const asin = readAsinFromAzw3(tmpFile);
      if (asin) {
        asinCache[filename] = asin;
        saveAsinCache();
      }
      if (!sender.isDestroyed())
        sender.send("kindle-asin-resolved", { filename, asin });
    } catch (e) {
      console.warn(`resolveAsinBackground: ${filename}:`, e.message);
      if (!sender.isDestroyed())
        sender.send("kindle-asin-resolved", { filename, asin: null });
    } finally {
      try {
        if (tmpFile && fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (_) {}
    }
  }
}

ipcMain.handle("list-kindle-books", async (event, { device }) => {
  const { execSync, spawn } = require("child_process");
  const BOOK_EXTS = [".epub", ".mobi", ".azw3", ".azw", ".pdf"];

  // Annotate a filename with its ASIN (read from the file if path is accessible).
  const annotate = (filename, dirPath) => {
    let asin = null;
    if (dirPath && /\.(azw3|mobi|azw)$/i.test(filename)) {
      asin = readAsinFromAzw3(path.join(dirPath, filename));
    }
    return { filename, asin };
  };

  // For kmtpd devices: spawn kioclient5 cat directly (no shell, so special
  // characters in filenames are safe), collect at most 64 KB of stdout, then
  // parse the ASIN from the EXTH header.
  const annotateViaKio = (filename, kioDocumentsUri) => {
    if (!/\.(azw3|mobi|azw)$/i.test(filename))
      return Promise.resolve({ filename, asin: null });
    const kioUri = `${kioDocumentsUri}/${filename}`;
    return new Promise((resolve) => {
      const chunks = [];
      let total = 0;
      const MAX = 65536;
      const child = spawn("kioclient5", ["--noninteractive", "cat", kioUri], {
        timeout: 15000,
      });
      child.stdout.on("data", (chunk) => {
        if (total >= MAX) return;
        const remaining = MAX - total;
        chunks.push(chunk.slice(0, remaining));
        total += Math.min(chunk.length, remaining);
        if (total >= MAX) {
          // We have enough — kill the child so it doesn't stream the whole file
          child.kill();
        }
      });
      const finish = () => {
        const buf = Buffer.concat(chunks);
        const asin = readAsinFromBuffer(buf);
        console.log(`annotateViaKio: ${filename} → asin=${asin}`);
        resolve({ filename, asin });
      };
      child.on("close", finish);
      child.on("error", (e) => {
        console.warn(`annotateViaKio: spawn error for ${filename}:`, e.message);
        resolve({ filename, asin: null });
      });
    });
  };

  const psEsc = (s) => s.replace(/'/g, "''");
  try {
    if (device.isMtpWindows) {
      const script = `
        $shell = New-Object -ComObject Shell.Application
        $items = $shell.NameSpace(17).Items()
        foreach ($item in $items) {
          if ($item.Name -eq '${psEsc(device.deviceName)}') {
            $storage = $item.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(device.storageName)}' }
            $docs = $storage.GetFolder.Items() | Where-Object { $_.Name -eq 'documents' }
            foreach ($f in $docs.GetFolder.Items()) {
              Write-Output $f.Name
            }
          }
        }
      `;
      return await new Promise((resolve) => {
        execFile(
          "powershell",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          (err, stdout) => {
            if (err) return resolve({ ok: false, error: err.message });
            const files = stdout
              .trim()
              .split("\n")
              .map((l) => l.trim())
              .filter((f) =>
                BOOK_EXTS.some((ext) => f.toLowerCase().endsWith(ext)),
              )
              .map((filename) => ({
                filename,
                asin: asinCache[filename] ?? null,
              }));

            // Kick off background ASIN resolution for uncached AZW3/MOBI files.
            // Returns immediately; events arrive via "kindle-asin-resolved".
            const uncached = files
              .filter(
                ({ asin, filename }) =>
                  !asin && /\.(azw3|mobi|azw)$/i.test(filename),
              )
              .map(({ filename }) => filename);
            if (uncached.length > 0) {
              resolveAsinBackground(uncached, device, event.sender).catch(
                console.error,
              );
            }

            resolve({ ok: true, files: kindleNames.noteListing(device, files) });
          },
        );
      });
    }

    if (device.via === "kmtpd") {
      const lsOut = execSync(
        `kioclient5 --noninteractive ls "${device.kioDocumentsUri}"`,
        { encoding: "utf8", timeout: 8000 },
      );
      const filenames = lsOut
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => BOOK_EXTS.some((ext) => l.toLowerCase().endsWith(ext)));
      // Run sequentially — kmtpd handles one MTP operation at a time; concurrent
      // kioclient5 calls against the same device corrupt each other's responses.
      const files = [];
      for (const filename of filenames) {
        files.push(await annotateViaKio(filename, device.kioDocumentsUri));
      }
      return { ok: true, files: kindleNames.noteListing(device, files) };
    } else {
      // Direct filesystem access (GVFS / USB) — read ASIN from each AZW3/MOBI.
      const files = fs
        .readdirSync(device.documentsPath)
        .filter((f) => BOOK_EXTS.some((ext) => f.toLowerCase().endsWith(ext)))
        .map((filename) => annotate(filename, device.documentsPath));
      return { ok: true, files: kindleNames.noteListing(device, files) };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("delete-kindle-book", async (_, { device, filename }) => {
  const { execSync } = require("child_process");

  // Reject path traversal attempts
  if (
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..")
  ) {
    return { ok: false, error: "Invalid filename" };
  }

  try {
    if (device.isMtpWindows) {
      const psEsc = (s) => s.replace(/'/g, "''");
      const script = `
        $shell = New-Object -ComObject Shell.Application
        $items = $shell.NameSpace(17).Items()
        foreach ($item in $items) {
          if ($item.Name -eq '${psEsc(device.deviceName)}') {
            $storage = $item.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(device.storageName)}' }
            $docs = $storage.GetFolder.Items() | Where-Object { $_.Name -eq 'documents' }
            $file = $docs.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(filename)}' }
            if ($file) {
              $file.InvokeVerb('delete')
              Write-Output "OK"
            } else {
              Write-Error "File not found: ${psEsc(filename)}"
            }
          }
        }
      `;
      return await new Promise((resolve) => {
        execFile(
          "powershell",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          (err, stdout, stderr) => {
            if (err)
              return resolve({ ok: false, error: stderr || err.message });
            if (!stdout.includes("OK"))
              return resolve({ ok: false, error: "File not found" });
            // Evict from ASIN cache
            if (asinCache[filename]) {
              delete asinCache[filename];
              saveAsinCache();
            }
            kindleNames.noteDeleted(device, filename);
            resolve({ ok: true });
          },
        );
      });
    }

    if (device.via === "kmtpd") {
      const kioUri = `${device.kioDocumentsUri}/${filename}`;
      execSync(`kioclient5 --noninteractive remove "${kioUri}"`, {
        encoding: "utf8",
        timeout: 10000,
      });
    } else {
      const filePath = path.join(device.documentsPath, filename);
      fs.unlinkSync(filePath);
    }
    kindleNames.noteDeleted(device, filename);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ── IPC: Updates ──────────────────────────────────────────────
const { createUpdater } = require("./lib/updater");
let updater = null;

function getUpdater() {
  if (!updater) {
    updater = createUpdater({
      currentVersion: app.getVersion(),
      enabled: app.isPackaged,
      isAutoCheckOn: () => settingsStore.autoCheckUpdates !== false,
      isBusy: () => sendsInFlight > 0,
      onState: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("update-state", state);
        }
      },
      quit: () => app.quit(),
      // Developer override for testing updates against a local folder or URL.
      source: process.env.ABS2KINDLE_UPDATE_SOURCE || undefined,
    });
  }
  return updater;
}

ipcMain.handle("get-update-state", async () => getUpdater().getState());
ipcMain.handle("check-for-updates", async () => getUpdater().check());
ipcMain.handle("restart-to-update", async () =>
  getUpdater().restartToUpdate(),
);

// ── IPC: Diagnostics ──────────────────────────────────────────
// Copies text that is safe to paste into a public issue: see lib/redact.js.
ipcMain.handle("copy-diagnostics", async () => {
  const text = await buildDiagnostics({
    version: app.getVersion(),
    updateMode: getUpdater().getState().mode,
    settings: settingsStore,
    ebookConvert: resolveEbookConvert(),
    kccFound: detectKcc(settingsStore.kccPath).found,
    kindles: lastKindleScan,
    log: log.readLogTail(MAX_LOG_CHARS),
    redact: log.redact,
  });
  clipboard.writeText(text);
  return { ok: true };
});

ipcMain.handle("open-log-folder", async () => {
  const dir = log.getLogDir();
  if (!dir) return { ok: false, error: "The log folder couldn't be created." };
  const error = await shell.openPath(dir);
  return error ? { ok: false, error } : { ok: true };
});

// ── Window controls ───────────────────────────────────────────
ipcMain.on("window-minimize", () =>
  BrowserWindow.getFocusedWindow()?.minimize(),
);
ipcMain.on("window-maximize", () => {
  const win = BrowserWindow.getFocusedWindow();
  win?.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on("window-close", () => BrowserWindow.getFocusedWindow()?.close());

// ── App bootstrap ─────────────────────────────────────────────
app.setName("ABS2Kindle");
app.commandLine.appendSwitch("disable-gpu-vsync");
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.whenReady().then(() => {
    // Settings first: the log needs them to know what to leave out.
    loadSettings();
    log.startLog(app.getPath("userData"));
    console.log(`ABS2Kindle ${app.getVersion()} started on ${process.platform}`);
    registerLinuxProtocol();
    auth.schedule();
    createWindow();
    getUpdater().start();
    // Probe for Calibre once the renderer is ready and push the result so
    // it can show a banner immediately on startup without waiting for a transfer.
    mainWindow.webContents.once("did-finish-load", () => {
      const result = detectCalibre();
      mainWindow.webContents.send("calibre-status", result);
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
