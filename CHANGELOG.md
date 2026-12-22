# Changelog

All notable changes to ABS2Kindle are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
Versions correspond to git tags.

---

## [Unreleased]

### Added
- ABS2Kindle now checks your server's certificate. If your server uses a self-signed one, you see its details once and can click **Trust this server**. You're asked again only if the certificate changes
- Windows: Kindles that show up as a drive letter, which older models do, are now found
- Windows: a Kindle you have renamed is now found
- Library picker: if your server has more than one library with ebooks, choose which one to show from the sidebar. The app remembers your choice
- **Clear** button beside the number of selected books
- **No ebook** filter, to see the audiobooks that have nothing to send to a Kindle
- New Help tab in Settings. **Copy Diagnostics** copies your app and system versions, a few settings and the recent log, ready to paste into a problem report. Your server address, API key, sign-in tokens and book titles are left out
- ABS2Kindle now keeps a small log of what it does, so problems can be traced after they happen. It never grows past about 1 MB, and **Open Log Folder** on the Help tab shows you where it is

### Changed
- **Sign in with SSO** now opens your server's login page in your own web browser, so your password manager and passkeys work there. If the browser asks, allow it to open ABS2Kindle
- Opening ABS2Kindle while it is already running now brings its window to the front
- Your API key and SSO sign-in are now encrypted with your system's own protection (Windows, KWallet or GNOME Keyring). You stay signed in when you update. On Linux without a keyring they are still saved unencrypted, but only your user account can open the file
- Audiobooks with no ebook are now hidden, because they can't be sent. Comics and PDFs still show
- The app opens a library that has ebooks, instead of whichever comes first on your server. Libraries that only hold audiobooks aren't listed
- Book covers load as you scroll to them, so large libraries open with far less loading
- Search waits until you stop typing before it updates the results

### Fixed
- SSO: if your server renews logins every five minutes or less, the app no longer renews yours non-stop, which could sign you out
- If your server doesn't allow ABS2Kindle to sign in with SSO yet, the app now tells you which server setting to change
- If your server stops answering, ABS2Kindle now tells you instead of loading or sending forever. Large downloads are not cut off while data is still arriving
- Covers now load from servers with a self-signed certificate
- A crash while settings are being saved no longer loses them
- Removing a book from your Kindle now asks first, and warns you when the file may be your only copy
- Your selected books stay selected when you search, sort, filter, change view or refresh your Kindle
- Linux: ABS2Kindle no longer disappears from your app menu after the first launch when installed from the .deb, .rpm or pacman package. The hidden entry left by older versions is removed the next time you start the app
- KDE: books with a `$` in the title, such as *The $100 Startup*, can now be removed from the Kindle
- KDE: a book's title can no longer run commands on your computer when you remove the book
- KDE: books with `#` or `%` in the title now arrive on the Kindle under the right name
- KDE: removing a book whose name contains `#` or `%` now removes only that book
- Windows: when the check for a Kindle fails or gets stuck, the app now says so and gives the reason, instead of showing "No Kindle detected" or "Scanning…" forever
- Linux: a connected phone is no longer mistaken for a Kindle

---

## [v0.2.5] — 2026-12-18

### Added
- ABS2Kindle has its own app icon: an amber book pulled from a shelf. It shows in your taskbar, app menu and the Windows installer instead of the generic Electron icon
- Send comics to your Kindle: CBZ, CBR and CB7 files are now converted into Kindle books automatically
- If Kindle Comic Converter is installed, it can be used for sharper, full-screen comic pages. If it fails, the app falls back to Calibre so the comic still gets sent
- New Comics tab in Settings: choose the converter, your Kindle model, right-to-left reading for manga, and whether to keep colour
- The Comics tab tells you when Kindle Comic Converter (KCC) isn't installed and links to its install guide. If comics are set to use KCC only, Settings shows a warning, because sending a comic would fail
- When a book folder has both a comic and an EPUB, the comic is the one sent
- PDFs can now be sent to your Kindle as they are
- ABS2Kindle can now update itself. The Windows installer and the Linux AppImage download new versions in the background, and the update installs when you click **Restart to Update** or the next time you start the app
- New Updates tab in Settings: see your version, check for updates now, or turn off the automatic check
- The .deb, .rpm and pacman packages tell you when a new version is out and link to the download
- The README has been rewritten with screenshots, a settings guide and troubleshooting tips

### Changed
- The Windows installer is now `ABS2Kindle-win-Setup.exe`. It installs for your user only, without administrator rights. Run it over an older version: it removes the old install for you and keeps your settings
- The AppImage is now named `ABS2Kindle.AppImage`
- Settings is split into Server, Comics and Updates tabs instead of one long page
- While a book is being prepared, the progress now reads "Converting for Kindle…", since not every book is turned into AZW3 any more

### Fixed
- Signing in with SSO now keeps you signed in: the app renews your session by itself instead of saving an old login token that the server could later reject
- If your SSO session does run out, the app tells you to sign in again instead of showing a parse error
- Comic files no longer fail with a confusing conversion error
- The book count for a connected Kindle now includes PDFs
- The message shown when your server doesn't support SSO now explains how to turn it on, instead of naming an Audiobookshelf version that doesn't exist
- The "device busy" hint no longer points to setup steps that aren't in the README

---

## [v0.2.4] — 2026-07-22

### Changed
- Behind the scenes only: new builds are now produced automatically for every change. Nothing in the app itself changed in this version

---

## [v0.2.3] — 2026-03-16

### Added
- Settings sidebar item now glows amber with a warning icon when Calibre isn't installed — you'll know to fix it before attempting a transfer, without having to discover it mid-send
- The "Download Calibre" link in Settings now takes you straight to the right download page for your OS (Windows, macOS, or Linux) instead of a generic landing page

### Fixed
- Minor layout glitch in the Calibre warning banner where part of the description text was appearing on its own line

---

## [v0.2.2] — 2026-03-14

### Added
- MOBI format support — MOBI files from ABS are now transferred to Kindle alongside EPUB/AZW3
- Filetype detection on download: the actual file extension returned by ABS is inspected instead of assuming EPUB

---

## [v0.2.1] — 2026-03-14

### Added
- **Windows MTP support** — Kindle detection and file transfer via `Shell.Application` COM on Windows; no extra drivers required
- Library search, sort (date added / title / author), and filter (all / has ASIN / missing ASIN) toolbar
- Background ASIN resolution for Windows MTP: `kindle-asin-resolved` event updates badges without blocking the UI
- ASIN cache persisted to `kindle-asin-cache.json` between sessions (Windows MTP)
- `npm run start:windows` dev script

### Fixed
- KDE/kmtpd: incorrect destination filenames when copying to Kindle Documents folder
- Various Windows-specific startup and dev-mode issues

### Changed
- EPUB → AZW3 conversion is now fully async (`execFile` wrapped in a Promise); main thread stays responsive during Calibre conversion
- Transfer pipeline processes up to 3 books concurrently; the Kindle write step is serialised to avoid MTP contention

---

## [v0.1.1] — 2026-03-14

### Added
- RPM (Fedora/RHEL) and Pacman (Arch) build targets in CI
- Flatpak manifest (`build/flatpak/`) and desktop entry for distribution via Flathub
- Build assets reorganised under `build/` directory

---

## [v0.1.0] — 2026-03-14

### Added
- Transfer progress overlay with per-book status badges (`downloading` → `converting` → `copying` → `done` / `error`)
- Concurrent transfers: up to 3 books can be processed simultaneously
- Home view showing the library grid on launch
- ASIN badge and "on Kindle" badge on book cards
- Search query is preserved when switching views or refreshing the library

### Changed
- UI polish pass: layout, spacing, and colour refinements across the app

---

## [v0.0.2] — 2026-03-13

### Added
- Sign in with OIDC / SSO, as an alternative to an API key

---

## [v0.0.1] — 2026-03-13

### Added
- Initial release
- Connect to an Audiobookshelf server using a server URL + API key
- Browse ebook libraries and display book covers / metadata
- Kindle detection: GVFS FUSE (GNOME), kmtpd D-Bus (KDE), jmtpfs FUSE fallback
- EPUB → AZW3 conversion via Calibre `ebook-convert`
- In-place ASIN injection into AZW3 EXTH header (enables Whispersync / library matching on device)
- List books currently on Kindle Documents folder
- Delete a book from the Kindle directly from the app
- Custom frameless window with titlebar (minimise / maximise / close)
- Settings panel: server URL + API key, connection test button
- Linux protocol handler (`abs2kindle://`) registered via `.desktop` file

---

[Unreleased]: https://github.com/TheSingularis/ABS2Kindle/compare/v0.2.5...HEAD
[v0.2.5]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.2.5
[v0.2.4]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.2.4
[v0.2.3]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.2.3
[v0.2.2]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.2.2
[v0.2.1]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.2.1
[v0.1.1]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.1.1
[v0.1.0]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.1.0
[v0.0.2]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.0.2
[v0.0.1]: https://github.com/TheSingularis/ABS2Kindle/releases/tag/v0.0.1
