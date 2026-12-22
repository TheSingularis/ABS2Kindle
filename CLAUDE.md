# ABS2Kindle

Electron desktop app (Linux and Windows) that sends ebooks, comics and PDFs from an Audiobookshelf (ABS) server to a Kindle plugged in over USB. Calibre converts books to AZW3, the app writes the book's real ASIN into the file, and the file is copied to the Kindle's `documents` folder over MTP or a mounted filesystem.

Plain HTML/CSS/JS, no frontend framework, no bundler, no TypeScript. The one runtime dependency is `velopack` (updates, with native `.node` files that `asarUnpack` keeps outside the asar); everything else is Node built-ins. `electron` and `electron-builder` are the only dev dependencies.

## Rules

- **No regressions in the EPUB/MOBI → AZW3 path.** In particular the ASIN patch in `injectAsinIntoAzw3()` (`src/lib/kindle-transfer.js`) was reverse-engineered to match Amazon's metadata lookup. Don't change its byte layout, the `--output-profile=kindle_pw3` flag or the output filename scheme without a reason and a passing regression test. Background: `.vscode/notes/azw3-asin-injection.md`.
- New formats go beside the existing path, not through it. `classifySpecialFormat()` in `src/lib/comic.js` returns `null` for anything the EPUB/MOBI path already handles; keep that contract.
- Docs and user-facing text use Australian (British) English: colour, licence (noun), optimise, behaviour. Code identifiers keep American spelling (`color`).
- Update `README.md` when behaviour, setup or dependencies change.
- `CHANGELOG.md` follows Keep a Changelog. Write entries for end users: what they see, never function, class or CSS names. On a release tag, add a `## [vX.Y.Z] — YYYY-MM-DD` block with Added / Fixed / Changed / Removed, and make the GitHub release body list every item from that block.
- ABS2Kindle is not affiliated with or endorsed by Amazon or the Audiobookshelf project. Keep the notice in the README and the Flatpak metainfo, and never use Amazon, Kindle or Audiobookshelf logos in app icons or images.
- The repo is public. Never commit server URLs, API keys or tokens. `scripts/test-transfer.js` reads `ABS_SERVER_URL`, `ABS_API_KEY` and `ABS_ITEM_ID` from the environment.

## Commands

```sh
npm install
npm start              # Linux, runs the NixOS system Electron: /run/current-system/sw/bin/electron
npm run start:windows  # electron . (uses the npm Electron)
npm test               # node --test "test/*.test.js"
npm run build:linux    # AppImage, deb, rpm, pacman into dist/
npm run build:win      # NSIS installer (local builds only; releases ship the Velopack Setup.exe)
```

On a non-NixOS Linux machine, run `npx electron .` instead of `npm start`.

`npm test` runs unit tests plus an end-to-end regression test that loads the real `send-to-kindle` handler with Electron, ABS and the Kindle copy mocked. The regression test needs Calibre's `ebook-convert` on `PATH` (skipped without it) and compares this branch against `main` via `git archive`; set `ABS2K_BASELINE_REF` to compare against another ref. The CB7 case also needs `7z`. `.github/workflows/test.yml` runs `npm test` with Calibre and `7z` on every pull request and on pushes to `main`, comparing against the commit the change is based on (`HEAD^1`). Run it locally before a PR too.

## Layout

| Path | What it does |
| --- | --- |
| `src/main.js` | Main process: window, every IPC handler, Calibre detection, OIDC sign-in, the send pipeline, Kindle book listing and deletion, Windows ASIN cache |
| `src/preload.js` | `contextBridge` exposes `window.api` to the renderer. Every new IPC channel needs an entry here |
| `src/lib/settings.js` | `settingsStore` (one shared object), `loadSettings()`, `saveSettings()` (merge then write), encryption of the secrets on disk |
| `src/lib/auth.js` | `createAuth()`: picks the token for each ABS call (`withToken`), renews SSO access tokens and retries once on 401 |
| `src/lib/sso-login.js` | `createSsoLogin()`: SSO sign-in through the system browser |
| `src/lib/url-handler.js` | Registers `abs2kindle://` links and finds one in a command line |
| `src/lib/server-http.js` | Every request to the ABS server: time limits, certificate check, trusted certificates |
| `src/lib/abs-client.js` | `absRequest()` (GET `/api/<endpoint>` with Bearer token, JSON) and `downloadFile()` (takes an `AbortSignal`) |
| `src/lib/kindle-detect.js` | Finds Kindles: GVFS/USB mounts, KDE kmtpd over D-Bus, jmtpfs, Windows drive letters and Shell.Application |
| `src/lib/kindle-identify.js` | `identifyDevice()`: tells a Kindle from a phone by name, USB vendor ID, then folders |
| `src/lib/kio.js` | `runKioclient()` (async, no shell) and `kioJoin()`, which escapes names for kio URLs |
| `src/lib/linux-menu-cleanup.js` | Removes the hidden menu entry written by v0.2.5 and older |
| `src/lib/kindle-transfer.js` | Format sniffing, `ebook-convert`, ASIN read/write in EXTH 113, `copyToKindle()` for each device type |
| `src/lib/updater.js` | Updates: `runVelopackStartup()` (first line of `main.js`) and `createUpdater()` |
| `src/lib/legacy-install.js` | `removeOldWindowsInstall()`: Velopack's after-install hook runs the old NSIS uninstaller, so the new installer replaces an old install |
| `src/lib/log.js` | The log file (`logs/abs2kindle.log` in userData, plus one `.old`, 512 KB each). `startLog()` copies `console.*` into it; `logIpcFailures()` logs every IPC result with an `error`, never the arguments |
| `src/lib/redact.js` | `createRedactor()`: removes secrets, addresses, user names, devices and book titles before a line is written |
| `src/lib/diagnostics.js` | `buildDiagnostics()`: the text behind Copy Diagnostics |
| `src/lib/comic.js` | CBZ/CBR/CB7 and PDF: container sniffing, picking the comic file in an item, Calibre or KCC conversion |
| `src/renderer/` | `index.html` (shell and inline Feather SVG sprite), `app.js` (all UI logic), `style.css` (all styles) |
| `test/` | `comic.test.js`, `kindle-detect.test.js` (stand-in `kioclient5`, `dbus-send` and `jmtpfs`; the Windows scan needs `pwsh`), `auth.test.js`, `sso-login.test.js`, `server-http.test.js`, `settings.test.js`, `updater.test.js`, `legacy-install.test.js` and `log.test.js` (unit), `send-to-kindle.test.js` (end to end), `helpers.js` (fixtures, EXTH reader, harness) |
| `scripts/release-notes.js` | Release body for a tag: its CHANGELOG block plus install notes. `release.yml` uses it and names the release `ABS2Kindle vX.Y.Z (Patch release)` |
| `scripts/test-transfer.js` | Manual end-to-end transfer against a real server, configured by environment variables |
| `build/icon.svg` | App icon source. `build/icons/<n>x<n>.png` (Linux), `build/icon.ico` (Windows), `build/icon.png` (1024px) and the Flatpak and README PNGs are rendered from it; re-render all of them when it changes |
| `build/flatpak/` | Flatpak manifest, `.desktop` file, metainfo, icon. Not usable yet: Calibre isn't reachable from the sandbox |
| `.github/workflows/` | `build.yml` (Velopack AppImage + Windows Setup.exe on push to main and PRs), `upgrade-test.yml` (old Windows install → new installer), `release.yml` (on `vX.Y` / `vX.Y.Z` tags), `cleanup-storage.yml` |

## Settings

Stored at `app.getPath("userData")/settings.json` (the app sets its name to `ABS2Kindle`). Keys in use:

- `serverUrl`, `apiKey`, `authMethod` (`"apikey"` or `"oidc"`)
- `accessToken`, `refreshToken`: the SSO session (ABS 2.26+). `get-settings` never returns `refreshToken`; it adds `authToken`, the token to use in cover URLs
- `comicConverter` (`auto` | `calibre` | `kcc`), `kccPath`, `kccProfile` (a key of `KCC_PROFILES`), `comicManga`, `comicColor`
- `autoCheckUpdates` (missing means on)
- `trustedCertificates`: `{ "host:port": "<SHA-256 fingerprint>" }`
- `libraryId`: the book library picked in the sidebar (missing or gone from the server means the first one with ebooks; `get-libraries` sets `hasEbooks` on each)

`apiKey`, `accessToken` and `refreshToken` are plain text in `settingsStore` but encrypted together with `safeStorage` on disk, under `secrets`. Plain ones from older versions are encrypted at start-up. Where Linux has no keyring (`basic_text`), they stay plain in the file, which always has mode 0600. If the keyring won't decrypt them, `secrets` is kept as it is until the user signs in again (`signInLocked` in `get-settings`). The file is written to a temporary name and renamed.

`kindle-asin-cache.json` in the same folder maps a filename on a Windows MTP Kindle to its ASIN, because Windows MTP can't read files in place.

## Authentication

- **API key** (`authMethod: "apikey"`): the user pastes an ABS API key; every request sends `Authorization: Bearer <apiKey>`. It is never refreshed.
- **OIDC / SSO** (`authMethod: "oidc"`): `start-oidc-login` runs `createSsoLogin()`. The app requests ABS's `/auth/openid` itself with PKCE (S256), keeps the session cookies, and opens the identity provider's page in the system browser. ABS then redirects the browser to `abs2kindle://callback`, the system starts a second copy of the app with that link, and `second-instance` hands it to the running one, which exchanges the code at `/auth/openid/callback` with the cookies and the verifier. The cookies and the verifier must never reach the browser. On ABS 2.26+ the exchange returns a short-lived access token and a refresh token, saved as `accessToken` / `refreshToken`. Older servers return only `user.token`, which is used as before. The option only shows when ABS's public `/status` lists `openid`.
- `abs2kindle://callback` must be in ABS's **Allowed Mobile Redirect URIs**. ABS rejects entries with a port number, so a `http://127.0.0.1:<port>` callback isn't possible.
- `registerUrlHandler()` claims `abs2kindle://` at each sign-in, not at start-up. On Linux it writes `abs2kindle-sign-in.desktop`. Never write `abs2kindle.desktop`: v0.2.5 and older did, which hid the packages' real menu entry of the same name. `removeHiddenMenuEntry()` deletes that file at start-up.
- `src/lib/auth.js` renews the access token with `POST /auth/refresh` (`x-refresh-token` header) shortly before it expires and on any 401, with one retry. Parallel requests share one refresh, because ABS rotates the refresh token on every use. If the refresh is rejected, the tokens are cleared and the renderer gets `auth-sign-in-required`; new tokens reach it as `auth-token-changed`.
- Route every ABS call through `auth.withToken()`. Don't read `apiKey` directly for requests, and keep the refresh token in the main process.
- Settings saved by older versions (`authMethod: "oidc"` with the token in `apiKey`) keep working until the next SSO sign-in.
- Cover images load from `/api/items/<id>/cover?token=<authToken>` in the renderer.

## Server requests and certificates

- Send every request to the ABS server through `src/lib/server-http.js`. Never set `rejectUnauthorized: false` anywhere else.
- Limits: 15 s to connect, 60 s of silence. The silence limit restarts whenever data arrives.
- Certificates are checked against Node's and the system's authorities. A refused one gives an error with `code: "certificate-untrusted"` and a `certificate-untrusted` event; the renderer's `ensureServerTrusted()` shows the details and calls `trust-certificate`.
- `trustedCertificates` pins one SHA-256 fingerprint per `host:port`. The fingerprint is compared before the socket is given to the request, so a token never reaches a server with another certificate.
- Covers load through Chromium. The SSO login page loads in the user's browser, which does its own check. `app.on("certificate-error")` accepts the same certificates there. Don't use `setCertificateVerifyProc`: Chromium caches its answer, so a newly trusted server would stay refused.

## Send pipeline (`send-to-kindle`)

Up to 3 books are processed at once; the copy to the Kindle is serialised because MTP handles one operation at a time.

1. `items/<id>`: title, author, ASIN.
2. Download the primary ebook to `os.tmpdir()/abs2k_<itemId>.epub`. If the item has a CBZ/CBR/CB7 (`pickComicEbookFile`), download that file instead, even when ABS made an EPUB the primary.
3. Sniff the real format by magic bytes (`detectEbookFormat`, then `classifySpecialFormat`):
   - **EPUB / MOBI:** `ebook-convert` to AZW3 (`--output-profile=kindle_pw3`), then write the ASIN into EXTH 113. No ASIN in ABS: skip the patch and log a warning.
   - **Comic:** KCC (`kcc-c2e`, MOBI, never modified) or Calibre (AZW3, ASIN patched; a failed patch is not fatal), following `comicConverter`. `auto` falls back to Calibre when KCC is missing or fails.
   - **PDF:** sent unchanged.
   - Anything else: error.
4. Copy to the Kindle as `<title with <>:"/\|?* replaced by _, max 80 chars>.<ext>`.

Progress goes to the renderer as `transfer-progress` events `{ current, total, itemId, status, title?, error? }`. `status` is `downloading`, `converting`, `copying`, `done`, `error`, `calibre-missing` or `dolphin-blocking`. A `dolphin-blocking` failure aborts the copies still queued.

## Log and diagnostics

Users paste the log and Copy Diagnostics into public issues, so nothing private may reach either.

- To log something in the main process, use `console.log` / `warn` / `error`. Don't log IPC arguments, tokens or cookies.
- Secrets in `settingsStore` are found by key name (`key`, `token`, `secret`, `password`). A new private setting with another name needs a line in `redact()` and a case in `test/log.test.js`.
- Pass a new kind of private value (a title, a name) to `log.hide(value, label)` before anything can log it.

## Updates

Releases ship two kinds of package:

- **Velopack** (Windows `ABS2Kindle-win-Setup.exe`, Linux `ABS2Kindle.AppImage`): electron-builder makes `dist/<os>-unpacked`, then `vpk pack` (pack id `ABS2Kindle`) wraps it. These update in place from GitHub Releases through Velopack's `GithubSource`. Velopack makes only AppImages on Linux.
- **electron-builder** (deb, rpm, pacman): can't update themselves. `UpdateManager` throws there, so the updater falls back to reading the `github.com/.../releases/latest` redirect and links to the newer release.

`createUpdater()` modes: `velopack`, `notify` (the fallback) or `off` (`app.isPackaged` is false). It checks 15 s after start-up and every 12 hours when `autoCheckUpdates` is on. In `velopack` mode it downloads at once; `restart-to-update` refuses while `send-to-kindle` is running (`sendsInFlight`). An update that isn't applied by a restart is applied on the next start-up. The renderer gets `update-state` events `{ mode, currentVersion, status, version, progress, url, error }`.

- `runVelopackStartup()` must stay the first statement in `main.js`: the installer and updater start the app with hook arguments and expect it to exit.
- Keep `VPK_VERSION` in both workflows equal to the `velopack` version in `package.json` (pinned exactly).
- Never change the pack id: installed copies use it to find updates.
- On Windows, Velopack's after-install hook (30 s limit, after it makes its shortcuts) calls `removeOldWindowsInstall()`: it finds the old NSIS entry in HKCU's Uninstall key (`Uninstall ABS2Kindle.exe`), closes the old app, and runs a copy of that uninstaller started directly from the hook with `/S /KEEP_APP_DATA /currentuser --keep-shortcuts --updated _?=<dir>`. The direct parent matters: the NSIS uninstaller otherwise kills every `ABS2Kindle.exe`, the hook included. It logs to `%TEMP%\abs2kindle-upgrade.log`. `upgrade-test.yml` installs v0.2.4 on a Windows runner and checks the upgrade.
- `ABS2KINDLE_UPDATE_SOURCE` points a packaged build at a local folder or URL of `vpk pack` output, for testing updates.

## Kindle devices

`detect-kindles` returns the first non-empty result of:

| Platform | Method | Device object |
| --- | --- | --- |
| Windows | PowerShell + `Shell.Application` COM | `{ name, deviceName, storageName, isMtpWindows: true, documentsPath: null, bookCount }` |
| Windows (drive letter) | Removable drives, same PowerShell script | `{ name, path, documentsPath, bookCount }` |
| Linux 1 | GVFS FUSE under `/run/user/<uid>/gvfs/`, or USB mass storage | `{ name, path, documentsPath, bookCount }` |
| Linux 2 | KDE kmtpd over D-Bus (`org.kde.kiod6`), files via `kioclient5` | `{ name, storageName, documentsPath, kioDocumentsUri, bookCount, via: "kmtpd" }` |
| Linux 3 | `jmtpfs` FUSE mount, if installed | as Linux 1 |

- Never drop a device just because it can't be identified. `identifyDevice()` returns `other` only on evidence: a USB vendor other than Amazon (`1949`), or an `Android` / `DCIM` folder. `unknown` devices are kept and listed last, because the app selects the first one.
- A failed Windows scan returns `[{ name, error: "scan-failed", detail }]`, which the sidebar shows. No Kindle is `[]`.
- Build every kio URL with `kioJoin()`. `kioclient5` parses its arguments as URLs, so an unescaped `#1 Book.azw3` points at the whole `documents` folder.
- Never kill `kiod6`: it owns the USB MTP connection on KDE.
- kmtpd handles one operation at a time; run `kioclient5` calls one after another.
- Windows: every string put into a PowerShell script must escape single quotes (`s.replace(/'/g, "''")`). Windows MTP can't read files in place, so ASINs are cached after each send and resolved in the background (`kindle-asin-resolved` events).
- `delete-kindle-book` rejects filenames containing `/`, `\` or `..`. Keep that check.
- Never build shell strings from names or paths. Use `execFile` / `spawn` with an argument array.

## Renderer

- `contextIsolation: true`, `nodeIntegration: false`; the renderer only reaches Node through `window.api`.
- Frameless window: `#titlebar` holds the wordmark and the minimise / maximise / close buttons.
- Views: Home (ABS personalised shelves), Library (grid with search, sort, filter), Kindle (books on a device), Settings. `showView(name)` switches them.
- Settings has tabs (`.settings-tab` / `#settings-panel-<name>`: `server`, `comics`, `updates`, `help`); `showSettingsTab(name)` switches them. A new setting goes in the panel it belongs to, or a new tab. The auth pill slider measures its buttons, so it is repositioned whenever the Server tab is shown.
- `selectedBooks` (item id → item) is shared by Home and the library grid and survives re-renders, view changes and library changes. Change it through `toggleBookSelection()` / `clearSelection()`; never clear it when drawing.
- `hasEbook(item)` reads `media.ebookFormat`, which ABS leaves out of list responses when an item has no main ebook. Items without one only show under the "No ebook" filter.
- `confirmDialog({ title, body, confirmLabel })` asks before something that can't be undone. Cancel has the focus.
- Set `img.loading = "lazy"` before `img.src` on covers.
- `applyFilters()` is the one way to re-render the library grid; call it rather than firing synthetic `input` events.
- External links open in the system browser through `setWindowOpenHandler`.
- Single-instance lock: a second launch passes its command line to the running app, which comes to the front, and quits. On Windows, kill leftover `electron.exe` processes before relaunching during development.

## Design

The look is part of the brand; match it rather than inventing new styles.

- Colours are CSS variables in `style.css` `:root`: `--bg #0d0d0e`, `--surface #1c1c20`, `--surface2 #26262c`, `--border #38383f`, `--accent #f0b040`, `--text #f0f0f5`, `--text2 #a0a0bc`, `--text3 #606075`. The amber accent is the only brand colour; text on it is black.
- Type: `system-ui` at 13px base; sizes 10–16px.
- Icons: Feather (24px grid, 2px stroke, round caps, `currentColor`) in the `index.html` sprite, used with `<svg class="icon"><use href="#icon-name"></use></svg>`. Add new icons from Feather or Lucide in the same style. No emoji.
- Radii 6px (controls), 8px (cards), 12px (dialogs); transitions 0.15s, slides about 0.22s.
- Wordmark: `ABS<span class="dim">2</span>Kindle`, bold, accent colour, the 2 in `--text3`.
- App icon: an amber book leaning out of a row of grey spines on a `--surface` rounded square (`build/icon.svg`).
