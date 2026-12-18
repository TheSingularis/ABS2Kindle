# ABS2Kindle

Send ebooks from your [Audiobookshelf](https://www.audiobookshelf.org/) library directly to a connected Kindle.

## Features

- **Home page** — personalized shelves mirroring the ABS Home view: Continue Series, Recently Added, Recent Series, Discover, Read Again, and Newest Authors (requires an authenticated session; shelves populate as you use ABS)
- Browse your ABS library and select books to send — search, sort (title / author / date added), and filter (all / has ASIN / missing ASIN)
- Auto-detects connected Kindle devices on **Windows** (MTP via Shell.Application), **KDE**, **GNOME**, and other Linux desktops
- Converts EPUB → AZW3 via Calibre ebook-convert before transfer
- **Comics** — CBZ, CBR and CB7 files are converted for the Kindle with Calibre, or with [Kindle Comic Converter](https://github.com/ciromattia/kcc) (KCC) when it's installed. If a book folder has both a comic and an EPUB, the comic is sent
- **PDFs** are sent to the Kindle as they are
- Injects the book's ASIN into the AZW3 so it matches your Kindle library
- Transfers the AZW3 directly to the Kindle's documents folder
- **Windows**: ASIN-to-cover matching is cached locally and resolved in the background — covers appear automatically after transfer

## Requirements

### Runtime

- [Electron](https://www.electronjs.org/) — must be available on `PATH` or set in `package.json`
- [Calibre](https://calibre-ebook.com/) (`ebook-convert`) — required for EPUB → AZW3 conversion

**Linux** — install via your package manager:

| Distro | Command |
|---|---|
| Arch / Manjaro | `sudo pacman -S calibre` |
| Debian / Ubuntu | `sudo apt install calibre` |
| Fedora | `sudo dnf install calibre` |
| NixOS | Add `calibre` to `environment.systemPackages`, then `sudo nixos-rebuild switch` |

**Windows** — download and install from [calibre-ebook.com/download](https://calibre-ebook.com/download). The app automatically finds Calibre in the standard install locations (`Program Files\Calibre2`, `Program Files (x86)\Calibre2`, or `%LOCALAPPDATA%\Calibre2`). If Calibre is not found, a prompt with a download link is shown in the transfer panel.

### Kindle detection

Kindles connect via MTP. ABS2Kindle automatically selects the right method for your platform:

#### Windows

Detection uses the Windows Shell (`Shell.Application` COM). No drivers or extra software required — just plug in your Kindle, unlock it, and click **↻ Refresh**.

Book transfers use the same Shell.Application COM interface. Because Windows MTP does not allow reading file contents directly, ASIN matching is handled via a local cache (`kindle-asin-cache.json`) that is populated on first transfer and updated in the background.

#### Linux

ABS2Kindle tries three detection methods in order, automatically:

| Priority | Method | Works on |
|---|---|---|
| 1 | GVFS FUSE mount | GNOME and most non-KDE desktops |
| 2 | KDE `kmtpd` D-Bus + `kioclient5` | KDE Plasma (no extra config needed) |
| 3 | `jmtpfs` FUSE mount | Any desktop, if `jmtpfs` is installed |

**KDE users**: no configuration required. The app talks directly to KDE's own MTP daemon (`kmtpd`) over D-Bus and copies files using `kioclient5`, which is part of the standard KDE install.

**Non-KDE users** (GNOME, XFCE, etc.): the app reads the GVFS mount at `/run/user/<uid>/gvfs/`. If that isn't available, install `jmtpfs` as a fallback.

##### Installing `jmtpfs` (non-KDE fallback only)

| Distro | Command |
|---|---|
| Arch / Manjaro | `sudo pacman -S jmtpfs` |
| Debian / Ubuntu | `sudo apt install jmtpfs` |
| Fedora | `sudo dnf install jmtpfs` |
| NixOS | Add `jmtpfs` to `environment.systemPackages` in `configuration.nix`, then `sudo nixos-rebuild switch` |

### Comics (optional: Kindle Comic Converter)

Comics work out of the box with Calibre. For sharper, full-screen pages with Kindle panel view, install Kindle Comic Converter's command-line tool, `kcc-c2e`:

- Put `kcc-c2e` on your `PATH`, or enter its location under **Settings → Comics → KCC command path** (a `kcc-c2e.py` path is run with Python)
- KCC needs Amazon's `kindlegen` to make Kindle files. On Windows and macOS it is found automatically once [Kindle Previewer](https://kdp.amazon.com/en_US/help/topic/G202131170) is installed. On Linux, follow [KCC's kindlegen instructions](https://github.com/ciromattia/kcc/wiki/Installation#kindlegen)
- KCC also needs `7z` to open CBZ/CBR/CB7 files

In **Settings → Comics** you can choose the converter (*Automatic* uses KCC when it's found and falls back to Calibre if KCC fails), pick your Kindle model for KCC, turn on right-to-left reading for manga, and keep colour for colour Kindles.

## Setup

1. Clone the repo and install JS dependencies:
   ```sh
   git clone https://github.com/TheSingularis/ABS2Kindle
   cd ABS2Kindle
   npm install
   ```
2. Run:
   ```sh
   # Linux
   npm start

   # Windows
   npm run start:windows
   ```
3. Open **Settings**, enter your Audiobookshelf server URL and choose an auth method:

   The **Server URL** field auto-saves after you stop typing — a green ✓ badge confirms it was saved. If the URL doesn't respond as a valid ABS server, a red ✗ badge is shown and the URL is not saved.

   **API Key** (default)
   - Paste your ABS API key into the *API Key* field and click **Save**
   - You can find your key in ABS → Config → Users → *your account*

   **OIDC / SSO**
   - Switch the toggle to *OIDC / SSO*
   - The server URL is saved automatically once validated; click **Sign in with SSO**
   - A browser window will open showing your server's login page
   - Log in as normal — the app saves the session and renews it by itself, so you stay signed in as long as you open the app at least once a month (ABS's default refresh-token lifetime is 30 days)
   - Needs ABS 2.26 or newer for the renewing session; older servers fall back to their non-expiring login token
   - If the session can't be renewed (for example after the server's token secret changes), the Settings item shows a warning and you click **Sign in with SSO** again
   - The OIDC option is only available if your ABS server has OpenID Connect configured (ABS Settings → Authentication → OpenID Connect)

4. Plug in your Kindle and click **↻ Refresh** in the Devices panel

## Transfer Pipeline

When you send a book, ABS2Kindle runs these steps automatically (comics and PDFs are covered below):

1. **Fetch metadata** — retrieves title and ASIN from the ABS server
2. **Download EPUB** — downloads the ebook from ABS to a temp file
3. **Convert** — runs `ebook-convert` (Calibre) to produce an AZW3 optimised for Kindle Paperwhite (`--output-profile=kindle_pw3`)
4. **Inject ASIN** — patches the EXTH block of the AZW3 in-place so Kindle matches it to your library (skipped if the item has no ASIN in ABS)
5. **Copy to Kindle** — transfers the AZW3 to the Kindle's documents folder

Progress for each step is shown in the UI next to the book.

**Comics** follow the same steps, with two differences:

- If the item has a CBZ/CBR/CB7 file, that file is downloaded even when ABS has an EPUB set as the primary ebook
- Conversion uses Calibre's comic converter (AZW3, ASIN injected as above) or KCC (MOBI, sent unchanged — KCC's files must not be modified)

**PDFs** are downloaded and copied to the Kindle unchanged.

## Troubleshooting

**Books transferred by other apps don't show covers or match library entries**
ABS2Kindle identifies books on your Kindle by matching the ASIN embedded in the AZW3 file against your ABS library metadata. Books added via other means (Calibre, Send-to-Kindle email, direct copy, etc.) may not have an ASIN at all, or may carry a different ASIN than the one stored in ABS. These books will still appear in the Kindle view but without a cover or a matched library entry — they show only the raw filename. This is expected behaviour and does not affect books sent through this app.

**Calibre not found**
The Settings nav item will turn amber with a warning icon as soon as the app starts. Open Settings to see a banner with a direct download link for your platform. The transfer panel will also show a "Calibre not found" message if you attempt a transfer before installing. Install Calibre and restart the app — the warning clears automatically.

**Kindle not detected (Windows)**
- Make sure the Kindle is unlocked and showing "Connected" on its screen
- Try unplugging and replugging, then click **↻ Refresh**
- If another instance of the app is still running in the background, kill it (`taskkill /F /IM electron.exe`) before launching again

**Kindle shows as "busy" (non-KDE Linux only)**
Another process is holding the USB interface. This shouldn't happen on KDE since the app uses kmtpd directly. On other desktops, make sure no file manager has the device open.

**Transfer fails with "Dolphin may be holding the device"**
A Dolphin window is actively browsing the Kindle. Close it and try again — the app will retry automatically on the next send.

**Kindle not detected at all**
- Make sure the Kindle is unlocked and showing "Connected" on its screen
- Try unplugging and replugging, then click **↻ Refresh**
- KDE users: verify `kioclient5` is on your PATH (`which kioclient5`)
- Non-KDE users: verify `jmtpfs -l` lists the device

## Building

```sh
# Linux (AppImage + deb)
npm run build:linux

# Windows (NSIS installer)
npm run build:win
```

## Stack

- Electron (frameless window, context-isolated renderer)
- Plain HTML/CSS/JS — no frontend framework
- Node `http`/`https` for ABS API requests
- KDE: `kioclient5` + kmtpd D-Bus for Kindle access
- GNOME/other: GVFS FUSE mount or `jmtpfs`

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history.
