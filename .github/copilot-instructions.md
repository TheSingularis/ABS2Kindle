# ABS2Kindle — Copilot Instructions

## General Rules

- **Always update `README.md`** after any major changes (new features, changed behaviour, updated setup steps, new dependencies, etc.).
- **On every release / version tag**, always:
  1. Update `CHANGELOG.md` — add a new `## [vX.Y.Z] — YYYY-MM-DD` block at the top with all changes grouped under `Added`, `Fixed`, `Changed`, `Removed`; add a reference link at the bottom.
  2. **Write changelog entries for end users, not developers.** Describe what the user sees or experiences — never mention internal implementation details (class names, function names, architectural patterns, CSS properties, etc.). Ask: _"would a non-technical user find this meaningful?"_
  3. Commit the changelog before or alongside the tag.
  4. Write a **verbose GitHub release body** that includes every `Added` / `Fixed` / `Changed` / `Removed` item from that version's changelog section — never just a one-liner.

- **Protect the EPUB/MOBI → AZW3 + ASIN path.** Any change near `send-to-kindle`, `convertEpubToAzw3` or `injectAsinIntoAzw3` must keep `npm test` green; `test/send-to-kindle.test.js` compares this branch against `main` with real Calibre.
- **Never commit secrets.** Server URLs, API keys and item IDs come from environment variables (see `scripts/test-transfer.js`).

## Project

Electron desktop app (Linux and Windows) that connects an Audiobookshelf (ABS) server to a Kindle plugged in over USB: browse the library, select ebooks or comics, and send them to the detected Kindle. Books are converted with Calibre, the ASIN is patched into the AZW3, and the file is copied to the Kindle's `documents` folder.

## Stack

- **Runtime**: Electron. `npm start` uses the NixOS system Electron (`/run/current-system/sw/bin/electron "$PWD"`); `npm run start:windows` runs `electron .` from `node_modules` (works on Linux too)
- **Entry**: `src/main.js`
- **Renderer**: `src/renderer/index.html` + `src/renderer/app.js` + `src/renderer/style.css` — plain HTML/CSS/JS, no framework
- **Preload bridge**: `src/preload.js` (context-isolated, `window.api`)
- **Conversion**: Calibre `ebook-convert` (required); Kindle Comic Converter `kcc-c2e` (optional, comics only)
- **Build**: `electron-builder` — Linux AppImage/deb/rpm/pacman, Windows NSIS
- **Tests**: `npm test` → `node --test "test/*.test.js"` (end-to-end tests skip without Calibre)
- **CI**: `.github/workflows/build.yml` builds AppImage + exe on push/PR; `release.yml` builds and publishes on `v*` tags; `cleanup-storage.yml` prunes old artifacts weekly

## File Map

| File | Role |
| --- | --- |
| `src/main.js` | Main process: window, IPC handlers, Calibre probe, OIDC login window, `send-to-kindle` pipeline, Kindle listing/delete, Windows ASIN cache, Linux protocol handler |
| `src/preload.js` | Exposes `window.api` to the renderer via `contextBridge` |
| `src/lib/settings.js` | `settingsStore` (shared object), `loadSettings()`, `saveSettings()` |
| `src/lib/abs-client.js` | `absRequest()` (GET `/api/...` with Bearer token) and `downloadFile()` |
| `src/lib/kindle-detect.js` | `findKindleMounts()` (GVFS + USB mass storage), `findKmtpdDevices()`, `findJmtpfsDevices()`, `findKindleMountsWindows()` |
| `src/lib/kindle-transfer.js` | `detectEbookFormat()`, `convertEpubToAzw3()`, `injectAsinIntoAzw3()`, `readAsinFromAzw3()`, `copyToKindle()` (kmtpd / GVFS / Windows MTP) |
| `src/lib/comic.js` | Comic/PDF support: format sniffing, choosing the comic file in an item, Calibre/KCC comic conversion. `classifySpecialFormat()` returns `null` for anything the EPUB/MOBI path handles |
| `src/renderer/app.js` | Navigation, Home shelves, library grid, Kindle view, transfer overlay, settings (server, auth, comics) |
| `src/renderer/index.html` | App shell and SVG icon sprite (Feather icons) |
| `src/renderer/style.css` | Styles; colour tokens in `:root` |
| `test/` | Unit tests, regression test vs `main`, comic/PDF end-to-end tests, shared helpers |
| `scripts/test-transfer.js` | Manual end-to-end script against a real server and KDE Kindle; reads `ABS_SERVER_URL`, `ABS_API_KEY`, `ABS_ITEM_ID`, `KINDLE_KIO_URI` |
| `build/flatpak/` | Unpublished Flatpak manifest (no icon yet; Calibre isn't reachable from the sandbox) |
| `docs/images/` | README screenshots and wordmark |

## Authentication

Two methods, chosen with the pill toggle in Settings. Both end with a token in `settingsStore.apiKey`, sent as `Authorization: Bearer <token>` on every ABS request.

- **API Key** — the user pastes a key (ABS 2.26+: Settings → Users → API Keys). **Save** writes `{ serverUrl, apiKey, authMethod: "apikey" }`; **Test Connection** calls `test-connection`.
- **OIDC / SSO** — enabled when `GET {serverUrl}/status` lists `openid` in `authMethods`. `start-oidc-login` opens a modal `BrowserWindow` (isolated session `persist:oidc-flow`) at `/auth/openid` with PKCE (`S256`), `redirect_uri=abs2kindle://callback`, `client_id=ABS2Kindle`. The `abs2kindle://callback?code=…&state=…` redirect is intercepted on `will-navigate` / `will-redirect`, the code is exchanged at `/auth/openid/callback`, and the returned token is saved as `apiKey` with `authMethod: "oidc"`.

The Server URL field auto-saves 800 ms after typing stops, only if `GET {serverUrl}/ping` returns `{ success: true }`; it then re-checks OIDC availability.

## Settings Storage

- Path: `app.getPath("userData")/settings.json`
- Keys: `serverUrl`, `apiKey`, `authMethod` (`"apikey"` | `"oidc"`), `comicConverter` (`"auto"` | `"calibre"` | `"kcc"`), `kccProfile` (e.g. `"KPW5"`), `kccPath`, `comicManga`, `comicColor`
- Loaded at startup via `loadSettings()`, merged on save via `saveSettings(data)`
- **ASIN cache**: `app.getPath("userData")/kindle-asin-cache.json` — maps `filename → asin` for Windows MTP devices; written after a transfer that wrote an ASIN, evicted on delete

## `window.api` surface (preload.js)

```js
ping(); windowMinimize(); windowMaximize(); windowClose();

// Settings and environment
getSettings();                          // → settingsStore
saveSettings(data);                     // → { ok: true }
pingServer({ serverUrl });              // → { ok }
testConnection({ serverUrl, apiKey });  // → { ok, count } | { ok: false, error }
checkOidcAvailable({ serverUrl });      // → { available }
startOidcLogin({ serverUrl });          // → { ok, token } | { ok: false, error }
checkCalibre();                         // → { found, path, downloadUrl }
onCalibreStatus(cb);                    // "calibre-status" event at startup; returns unsubscribe
checkKcc({ kccPath });                  // → { found, path, profiles }

// Library
getLibraries();                         // → libraries[] | { error }
getBooks({ libraryId });                // → { results } | { error }
getPersonalized({ libraryId });         // → { ok, shelves } | { ok: false, error }

// Kindle
detectKindles();                        // → device[]
sendToKindle({ itemIds, kindleDocumentsPath, device }); // → { results: [{ itemId, ok, title?, error? }] }
listKindleBooks({ device });            // → { ok, files: [{ filename, asin }] }
deleteKindleBook({ device, filename }); // → { ok } | { ok: false, error }
onTransferProgress(cb);                 // "transfer-progress" events; returns unsubscribe
onKindleAsinResolved(cb);               // "kindle-asin-resolved" events (Windows MTP); returns unsubscribe
```

## IPC Handlers (main.js)

| Channel | Type | Notes |
| --- | --- | --- |
| `ping` | handle | returns `"pong"` |
| `check-calibre` | handle | `detectCalibre()` — Windows install dirs, else `which ebook-convert` |
| `check-kcc` | handle | `detectKcc(kccPath)` — custom path, else `kcc-c2e` / `kcc-c2e.py` on PATH |
| `get-settings` / `save-settings` | handle | read / merge + write `settings.json` |
| `ping-server` | handle | GET `/ping`, no auth |
| `check-oidc-available` | handle | GET `/status`, checks `authMethods` for `openid` |
| `test-connection` | handle | GET `/api/libraries` with Bearer token |
| `start-oidc-login` | handle | OIDC window + code exchange (see Authentication) |
| `get-libraries` | handle | GET `/api/libraries` |
| `get-books` | handle | GET `/api/libraries/:id/items`, paged 100 at a time |
| `get-personalized` | handle | GET `/api/libraries/:id/personalized?limit=20` |
| `detect-kindles` | handle | Windows: Shell.Application COM; Linux: GVFS/USB → kmtpd → jmtpfs |
| `list-kindle-books` | handle | Lists `.epub/.mobi/.azw3/.azw/.pdf` and reads ASINs; Windows MTP returns cached ASINs and resolves the rest in the background |
| `delete-kindle-book` | handle | Deletes by filename; evicts the Windows ASIN cache entry |
| `send-to-kindle` | handle | Transfer pipeline below; emits `transfer-progress` |
| `transfer-progress` | event | `{ current, total, itemId, status, title?, error? }` |
| `kindle-asin-resolved` | event | `{ filename, asin }` (Windows MTP) |
| `calibre-status` | event | sent once after the window loads |
| `window-minimize` / `window-maximize` / `window-close` | on | window controls |

## Kindle Detection

On Windows, Shell.Application COM is used. On Linux the chain runs in order; the first non-empty result wins:

| Tier | Function | Works on |
| --- | --- | --- |
| 1 | `findKindleMounts()` | GVFS FUSE (`/run/user/<uid>/gvfs/mtp:*`) and USB mass storage under `/media/$USER`, `/run/media/$USER`, `/mnt` (entry name contains "kindle") |
| 2 | `findKmtpdDevices()` | KDE — `org.kde.kiod6` D-Bus (kmtpd) + `kioclient5` |
| 3 | `findJmtpfsDevices()` | Any Linux with `jmtpfs` installed |

macOS has no detection path.

### `findKmtpdDevices()` detail

- D-Bus service `org.kde.kiod6`, object paths `/modules/kmtpd/device0`, `/modules/kmtpd/device0/storage0`
- Reads `org.kde.kmtp.Device.friendlyName` and `org.kde.kmtp.Storage.description` via `dbus-send`
- Builds `kioDocumentsUri = "mtp:/<friendlyName>/<storageName>/documents"` and verifies it with `kioclient5 ls`
- Returns `{ name, storageName, documentsPath, kioDocumentsUri, bookCount, via: "kmtpd" }`

### Device object shapes

```js
// Windows MTP (Shell.Application)
{ name, deviceName, storageName, isMtpWindows: true, documentsPath: null, bookCount }

// kmtpd (KDE)
{ name, storageName, documentsPath, kioDocumentsUri, bookCount, via: "kmtpd" }

// GVFS / USB / jmtpfs
{ name, path, documentsPath, bookCount }   // built by buildDeviceEntry()
```

**Windows note**: `documentsPath` is `null` for Windows MTP devices. All file operations go through PowerShell + `Shell.Application` COM. Escape every user or device string interpolated into PowerShell with `psEsc = (s) => s.replace(/'/g, "''")`.

## Transfer Pipeline — `send-to-kindle`

Up to 3 items run steps 1–4 concurrently; step 5 is serialised (one Kindle write at a time).

```
1. absRequest items/:id                 → title, authors, ASIN, ebookFile, libraryFiles
2. download                              → /tmp/abs2k_<itemId>.epub
     pickComicEbookFile(item) finds a CBZ/CBR/CB7 → GET /api/items/:id/ebook/:ino
     otherwise                                    → GET /api/items/:id/ebook (primary ebook)
3. detectEbookFormat() + classifySpecialFormat()
     null (EPUB / MOBI)  → convertEpubToAzw3() (--output-profile=kindle_pw3) → injectAsinIntoAzw3()
     { kind: "comic" }   → convertComic(): KCC → .mobi (untouched) or Calibre comic → .azw3 (+ ASIN, non-fatal)
     { kind: "pdf" }     → no conversion
4. (ASIN injection happens inside step 3)
5. copyToKindle()                        → documents/<safeTitle>.<azw3|mobi|pdf>
```

- Tmp files are named `abs2k_<itemId>.*`; KCC output goes in a `abs2k_kcc_<itemId>_*` temp folder; all are removed on success and failure
- EPUB/MOBI with no ASIN still convert; injection is skipped with a warning
- A ZIP leaves the EPUB path only if it has no EPUB markers (`mimetype`, `container.xml`, `.opf`, `.(x)html`, `.ncx`) and contains images
- On Windows the tmp file is renamed to the destination name before `CopyHere`, then renamed back for cleanup
- A dolphin-blocking error sets `abortCopies`, so queued copies are skipped
- See `.vscode/notes/azw3-asin-injection.md` for why the ASIN is patched in place

### Transfer progress `status` values

| Status | Meaning |
| --- | --- |
| `downloading` | Fetching metadata and the file from ABS |
| `converting` | Running Calibre or KCC (not sent for PDFs) |
| `copying` | Writing to the Kindle |
| `done` | Transferred |
| `error` | Failure; `error` holds the message |
| `dolphin-blocking` | Non-KDE Linux: a file manager holds the MTP device |
| `calibre-missing` | `ebook-convert` not found |

## Linux Protocol Handler

`registerLinuxProtocol()` in `src/main.js` writes two files on startup (Linux only):

- `~/.local/share/applications/abs2kindle-url-handler.sh` — forwards `abs2kindle://` URLs to the running app over `/tmp/abs2kindle.sock` using `socat`, `node net` or `nc`
- `~/.local/share/applications/abs2kindle.desktop` — registers `x-scheme-handler/abs2kindle` pointing at the wrapper

The OIDC flow doesn't depend on it: the `abs2kindle://callback` redirect is intercepted inside the login window.

## UI Structure

```
#titlebar            wordmark, window buttons (min/max/close)
#sidebar
  #nav-home          → #view-home (ABS personalized shelves)
  #nav-library       → #view-library (All Books grid)
  #devices-section   detected Kindles (.device-entry → #view-kindle) + #refresh-devices
  #nav-settings      → #view-settings (amber .has-warnings when Calibre is missing)
#content
  #view-home         #home-shelves (Continue Series, Recently Added, Discover, Read Again)
  #view-library
    #library-toolbar #search, #sort-by (date added / title / author), #filter-by (all / has ASIN / missing ASIN)
    #book-grid       .book-card with .asin-badge and .on-kindle-badge
  #view-kindle       #kindle-book-list (cover, title, author, remove button)
  #view-settings
    #calibre-banner
    #settings-form   #input-url (+ #url-saved-badge), auth pill toggle,
                     #auth-apikey (#input-apikey, #btn-save, #btn-test),
                     #auth-oidc (#btn-oidc-login),
                     Comics: #select-comic-converter, #kcc-status, #select-kcc-profile,
                             #input-kcc-path, #chk-comic-manga, #chk-comic-color
#bottombar           #selection-label + #btn-send ("Send to Kindle")
#transfer-overlay    per-book rows, overall progress bar, Done button
```

Only the first `mediaType: "book"` library on the server is used.

## Key Conventions

- Frameless window (`frame: false`); the custom titlebar handles window actions
- `contextIsolation: true`, `nodeIntegration: false` — all Node access goes through the preload bridge
- `app.commandLine.appendSwitch("disable-gpu-vsync")` suppresses VSync log noise
- `requestSingleInstanceLock()` — a second instance quits immediately; kill leftover `electron.exe` processes before relaunching on Windows
- Outbound requests use Node `http`/`https` (not `electron.net`) with `rejectUnauthorized: false` to tolerate self-signed certificates
- **Never kill `kiod6`** — it owns the USB MTP interface on KDE; killing it drops the Kindle connection
- **Library filtering**: `applyFilters()` in `app.js` is the single entry point for re-rendering the book grid
- **User-facing text**: plain and friendly, British spelling (colour, behaviour), button names exactly as in the UI; product name is always **ABS2Kindle**
