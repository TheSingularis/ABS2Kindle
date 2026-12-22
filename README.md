<p align="center">
  <img src="docs/images/icon.png" alt="" width="96"><br>
  <img src="docs/images/wordmark.svg" alt="ABS2Kindle" width="360">
</p>

<p align="center">
  Send ebooks, comics and PDFs from your <a href="https://www.audiobookshelf.org/">Audiobookshelf</a> library straight to a Kindle over USB, converted and matched to your Kindle library.
</p>

<p align="center">
  <a href="https://github.com/TheSingularis/ABS2Kindle/releases/latest">Download</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

![The All Books view with three books selected and a Kindle Paperwhite connected](docs/images/library.png)

ABS2Kindle is a desktop app for Linux and Windows. Pick books from your Audiobookshelf (ABS) server, click **Send to Kindle**, and it downloads each one, converts it to a Kindle format, writes in the book's Amazon ID so your Kindle shows the right cover, and copies it over USB. No email, no Amazon account, no cloud.

## Contents

- [Features](#features)
- [Install](#install)
- [Requirements](#requirements)
- [Getting started](#getting-started)
- [Using ABS2Kindle](#using-abs2kindle)
- [Settings](#settings)
- [How sending works](#how-sending-works)
- [Troubleshooting](#troubleshooting)
- [Building from source](#building-from-source)
- [Credits](#credits)
- [Licence](#licence)

## Features

- **Browse your library.** A Home view with your ABS shelves (Continue Series, Recently Added, Discover, Read Again) and an All Books grid with search, sort and filters.
- **Send in one click.** Select any number of books, across searches and libraries, and send them together. Up to three are prepared at once, with live progress for each.
- **Covers on your Kindle.** Each book's ASIN (the ID that lets your Kindle match the book to Amazon's catalogue) is written into the file, so the Kindle shows the real cover.
- **Comics.** CBZ, CBR and CB7 files are converted too, with Calibre or, if it's installed, [Kindle Comic Converter](https://github.com/ciromattia/kcc) (KCC).
- **PDFs** are sent as they are.
- **See what's already on your Kindle.** Books already on the device get an **On Kindle** badge, and the device view lists what's there so you can remove books.
- **Works with your desktop.** Finds Kindles on Windows, KDE Plasma, GNOME and other Linux desktops without extra drivers.
- **Sign in with SSO** if your ABS server uses OpenID Connect, or use an API key.
- **Updates itself.** The Windows installer and the AppImage download new versions in the background and install them when you restart.

## Install

Download the latest version from the [Releases page](https://github.com/TheSingularis/ABS2Kindle/releases/latest).

| Platform | File | How to install |
|---|---|---|
| Windows | `ABS2Kindle-win-Setup.exe` | Run the installer. It installs for your user only and doesn't need administrator rights |
| Any Linux | `ABS2Kindle.AppImage` | `chmod +x ABS2Kindle.AppImage`, then run it |
| Debian / Ubuntu | `abs2kindle_<version>_amd64.deb` | `sudo apt install ./abs2kindle_*_amd64.deb` |
| Fedora / openSUSE | `abs2kindle-<version>.x86_64.rpm` | `sudo dnf install ./abs2kindle-*.x86_64.rpm` |
| Arch / Manjaro | `abs2kindle-<version>.pacman` | `sudo pacman -U ./abs2kindle-*.pacman` |

ABS2Kindle isn't in the AUR or on Flathub yet.

You also need Calibre installed; see [Requirements](#requirements).

### Updates

The Windows installer and the AppImage keep themselves up to date. ABS2Kindle checks for a new version when it starts and twice a day while it's open, and downloads it in the background. When it's ready, **Update ready** shows in the sidebar: click **Restart to Update**, or just keep working and the update installs the next time you start ABS2Kindle. You can turn off the automatic check on the **Updates** tab in [Settings](#settings).

The AppImage replaces itself where it is. If you keep it in a folder that only an administrator can write to, Linux asks for your password when it updates.

The .deb, .rpm and pacman packages can't update themselves. They tell you when a new version is out and link to the download.

**Upgrading from 0.2.4 or earlier on Windows:** just run `ABS2Kindle-win-Setup.exe`. It closes and removes the old version, keeps your settings, and from then on ABS2Kindle updates itself.

## Requirements

| | |
|---|---|
| **Audiobookshelf** | A server you can reach from this computer, with at least one book library |
| **Calibre** | Needed to convert books. ABS2Kindle uses Calibre's `ebook-convert` tool. [Download Calibre](https://calibre-ebook.com/download) |
| **A Kindle** | Connected by USB and unlocked. Tested with a Kindle Paperwhite |
| **Operating system** | Windows 10/11 or Linux (x86-64). macOS isn't supported yet: the app runs, but it won't find a Kindle |

### Installing Calibre

**Windows:** install Calibre from [calibre-ebook.com](https://calibre-ebook.com/download_windows). ABS2Kindle finds it in the usual install folders, so there's nothing to configure.

**Linux:** install it from your package manager.

| Distro | Command |
|---|---|
| Arch / Manjaro | `sudo pacman -S calibre` |
| Debian / Ubuntu | `sudo apt install calibre` |
| Fedora | `sudo dnf install calibre` |
| NixOS | Add `calibre` to `environment.systemPackages`, then `sudo nixos-rebuild switch` |

If Calibre is missing, **Settings** in the sidebar turns amber and the Settings page shows a download link. Restart ABS2Kindle after installing it.

### Optional: Kindle Comic Converter

Comics work with Calibre alone. For sharper, full-screen pages and Kindle's panel view, install KCC's command-line tool, `kcc-c2e`:

1. Install [Kindle Comic Converter](https://github.com/ciromattia/kcc) and make sure `kcc-c2e` is on your `PATH`, or note where it is. A `kcc-c2e.py` path works too and is run with Python.
2. KCC needs Amazon's `kindlegen` to make Kindle files. On Windows it's found automatically once [Kindle Previewer](https://kdp.amazon.com/en_US/help/topic/G202131170) is installed. On Linux, follow [KCC's kindlegen instructions](https://github.com/ciromattia/kcc/wiki/Installation#kindlegen).
3. KCC also needs `7z` to open comic archives (`p7zip` on most distros).

Then open the **Comics** tab in **Settings**. Until KCC is found, it shows a note with a link to KCC's install guide; once it's found, it shows where. If **Comic converter** is set to **Kindle Comic Converter only** and KCC is missing, the note turns amber and Settings shows a warning, because comics can't be sent that way.

## Getting started

### 1. Connect to your server

Open **Settings**, stay on the **Server** tab, and type your server's address into **Server URL**, for example `http://192.168.1.10:13378`. It saves on its own once you stop typing: a green tick means ABS2Kindle found an Audiobookshelf server there, and a red cross means it didn't (the address isn't saved).

![The Server tab of Settings, showing the server URL and sign-in options](docs/images/settings-server.png)

Then sign in one of two ways:

- **API Key.** In Audiobookshelf, go to **Settings → Users → API Keys** and create a key for your user (Audiobookshelf 2.26 or later; only admins can create keys). Paste it into **API Key**, click **Save**, then **Test Connection** to check it.
- **OIDC / SSO.** If your server has OpenID Connect set up (Audiobookshelf **Settings → Authentication**), switch to **OIDC / SSO** and click **Sign in with SSO**. Your server's login page opens in your web browser, so your password manager works there. Sign in as usual. If the browser asks, allow it to open ABS2Kindle. ABS2Kindle then keeps the session and renews it by itself. You stay signed in as long as you open ABS2Kindle at least once every 30 days (Audiobookshelf's default). On servers older than Audiobookshelf 2.26 the older, non-expiring login is used instead. If the button is greyed out, the server doesn't have OpenID Connect turned on.

  An admin must allow ABS2Kindle on the server once: in Audiobookshelf, open **Settings → Authentication** and add `abs2kindle://callback` to **Allowed Mobile Redirect URIs**. Your identity provider needs no change if it already works with the Audiobookshelf mobile apps.

### 2. Plug in your Kindle

Connect it by USB, unlock it, and wait until it shows that it's connected. Click **Refresh** under **Devices** if it doesn't appear on its own. The sidebar shows its name and how many books are on it.

### 3. Send books

Go to **All Books** or **Home**, click the books you want (they get an amber outline), and click **Send to Kindle** at the bottom right.

![Sending five books: two done, three still converting](docs/images/transfer-progress.png)

Each book shows its progress: downloading, converting, copying, done. When everything's finished, click **Done**. The books are now in your Kindle's library and get an **On Kindle** badge in ABS2Kindle.

## Using ABS2Kindle

### Home

![The Home view with Continue Series, Recently Added and Discover shelves](docs/images/home.png)

Home shows the same shelves as the Audiobookshelf home page: **Continue Series**, **Recently Added**, **Discover** and **Read Again**. Shelves fill in as you use Audiobookshelf. Audiobooks with no ebook are left out. Click books on any shelf to select them for sending.

### All Books

Every ebook, comic and PDF in the library as a grid. Use the toolbar to:

- **Search** by title or author. Results update when you stop typing
- **Sort** by date added (newest first), title or author
- **Filter** to all ebooks, books with an ASIN, or books missing one. **No ebook** lists the audiobooks that are hidden because they have nothing to send

Books stay selected while you search, sort, filter or change view, so you can gather several and send them together. The bottom bar shows how many are selected. Click **Clear** to start again.

Each cover can show two badges:

| Badge | Meaning |
|---|---|
| Blue tick, top right | The book has an ASIN in Audiobookshelf, so your Kindle will show its cover |
| Amber dash, top right | No ASIN. The book still sends, but your Kindle may show a plain cover. Add the ASIN in Audiobookshelf (**Match** or edit the book's details) to fix this |
| Green Kindle, bottom left | The book is already on the connected Kindle |

### Choosing a library

If your server has more than one library with ebooks, pick one from the list at the top of the sidebar. Home and All Books both show that library, and ABS2Kindle remembers it for next time. Libraries that only hold audiobooks aren't listed. You can select books from several libraries and send them together.

### Your Kindle

![The Kindle view listing the books on a Kindle Paperwhite](docs/images/kindle-device.png)

Click your Kindle in the sidebar to see what's on it. Books sent from ABS2Kindle are matched to your library and show their cover and author. Files added some other way show their file name. Click the bin icon to remove a book from the Kindle. ABS2Kindle asks first, and warns you if the file doesn't match a book in your library, because it may be your only copy. Click **Library** to go back.

## Settings

Settings has four tabs: **Server** (address and sign-in), **Comics**, **Updates** and **Help**.

| Setting | What it does |
|---|---|
| **Server URL** | Your Audiobookshelf address. Saved automatically once ABS2Kindle confirms there's a server there |
| **API Key / OIDC / SSO** | How you sign in. See [Getting started](#1-connect-to-your-server) |
| **Save** | Saves the API key |
| **Test Connection** | Checks the address and key, and says how many libraries it found |
| **Sign in with SSO** | Opens your server's login page in your web browser (OIDC / SSO only) |
| **Comic converter** | **Automatic** uses KCC if it's installed and falls back to Calibre if KCC fails. **Calibre** always uses Calibre. **Kindle Comic Converter only** never falls back, so you see KCC's error if it fails |
| **Kindle model (used by KCC)** | Tells KCC your screen size. Has no effect on Calibre |
| **KCC command path** | Where `kcc-c2e` is, if it isn't on your `PATH`. The line under **Comic converter** says whether it was found |
| **Read comics right to left (manga)** | Treats comics as manga, so pages and split spreads read right to left |
| **Keep colour (for colour Kindles)** | Leaves comic pages in colour instead of greyscale |
| **Check for updates automatically** | Looks for a new version at start-up and twice a day. Turn it off to check only when you click **Check for Updates** |
| **Check for Updates** | Looks for a new version now. On Windows and the AppImage it downloads it too |
| **Restart to Update** | Shows when an update has downloaded. Restarts ABS2Kindle on the new version. It waits if books are still being sent |
| **Copy Diagnostics** | Copies details for a problem report. See [Reporting a problem](#reporting-a-problem) |
| **Open Log Folder** | Opens the folder that holds ABS2Kindle's log |

![The Comics tab of Settings](docs/images/settings-comics.png)

Settings are stored in `settings.json` in ABS2Kindle's data folder in your user profile. Only your user account can open the file. Your API key and SSO sign-in are encrypted in it with your system's own protection: Windows data protection, KWallet or GNOME Keyring. On Linux without a keyring, they are saved unencrypted.

### Self-signed certificates

If your server uses `https` with a certificate that your computer doesn't trust, ABS2Kindle shows the certificate's details before it sends anything.

1. Compare the SHA-256 fingerprint with the one on your server, if you can.
2. Click **Trust this server**.

ABS2Kindle remembers that exact certificate. If the certificate changes, for example when you renew it, you are asked again. To avoid that, install your certificate authority on your computer. ABS2Kindle accepts the authorities that your system trusts.

## How sending works

For each book, ABS2Kindle:

1. **Downloads** the ebook from Audiobookshelf. If the book's folder has a comic (CBZ, CBR or CB7) as well as an EPUB, the comic is used.
2. **Converts** it with Calibre:
   - **EPUB and MOBI** become AZW3, sized for a Kindle Paperwhite screen
   - **Comics** become AZW3 with one page per screen, or MOBI if KCC is used
   - **PDFs** aren't converted
3. **Adds the ASIN** from Audiobookshelf to the AZW3, so the Kindle can look up the cover. Calibre normally writes a random ID there. Skipped if the book has no ASIN, and for KCC files, which must not be modified.
4. **Copies** the file to the Kindle's `documents` folder, named after the book's title.

Up to three books download and convert at the same time. Copies to the Kindle happen one at a time, because a Kindle only handles one USB transfer at once.

For the details of the ASIN step, see [`.vscode/notes/azw3-asin-injection.md`](.vscode/notes/azw3-asin-injection.md).

## Troubleshooting

**No Kindle is detected**
- Make sure the Kindle is unlocked and shows that it's connected, then click **Refresh**.
- Unplug it and plug it back in.
- Try another USB cable or port. Some cables only charge.
- If the sidebar says **Couldn't check for a Kindle**, the text below it gives the reason. This is a problem with the check itself, so there may still be a Kindle connected.
- On Linux, see [How ABS2Kindle finds your Kindle](#how-abs2kindle-finds-your-kindle) below for what your desktop needs.

**"Device busy" or "Dolphin may be holding the device"** (Linux)
Another app is using the Kindle, usually a file manager window showing it. Close that window and send again. On KDE this shouldn't happen, because ABS2Kindle shares KDE's own connection to the Kindle.

**"Calibre not found"**
Install Calibre (see [Requirements](#installing-calibre)) and restart ABS2Kindle.

**A book shows a plain cover on the Kindle**
The book had no ASIN in Audiobookshelf when it was sent. Add one in Audiobookshelf, remove the book from the Kindle, and send it again.

**Books added to the Kindle some other way show only a file name**
ABS2Kindle matches books by the ASIN inside the file, then by title. Books sent by email, Calibre or another app may have no ASIN, or a different one. They still work on the Kindle.

**The SSO button is greyed out**
Your Audiobookshelf server doesn't have OpenID Connect turned on, or the **Server URL** isn't saved yet (look for the green tick).

**ABS2Kindle keeps waiting after you sign in with SSO**
The browser didn't open ABS2Kindle. Click **Cancel**, then **Sign in with SSO** again, and choose **Open** (or **Allow**) when the browser asks. If the browser never asks, look for a blocked `abs2kindle` link in its site or application settings. On Linux without a desktop environment such as KDE or GNOME, you need `xdg-utils` 1.2 or later.

**"Your SSO session has expired"**
The session couldn't be renewed, for example because you didn't open ABS2Kindle for over 30 days or the server's token secret was changed. The Settings item shows a warning: open Settings and click **Sign in with SSO** again.

**"The certificate isn't trusted"**
You clicked **Cancel** when ABS2Kindle asked about your server's certificate. Restart ABS2Kindle to be asked again. See [Self-signed certificates](#self-signed-certificates).

**"Your saved sign-in couldn't be unlocked"**
Your sign-in is encrypted and your system didn't unlock it, usually because KWallet or GNOME Keyring is locked. Unlock it and restart ABS2Kindle, or sign in again.

**"Didn't answer" or "stopped responding"**
ABS2Kindle waits 15 seconds to reach your server, and 60 seconds for more data. Check that the server is running and that you can open its address in a browser.

**Comics fail with KCC**
KCC usually fails because `kindlegen` is missing. In **Automatic** mode the comic is converted with Calibre instead. In **Kindle Comic Converter only** mode the error is shown.

**Windows: the app won't start after a crash**
Only one copy of ABS2Kindle can run at a time. End any leftover ABS2Kindle or `electron.exe` process in Task Manager, then start it again.

### Reporting a problem

1. Do the thing that fails again, so that it is in the log.
2. Open **Settings**, then the **Help** tab.
3. Click **Copy Diagnostics**.
4. [Open an issue on GitHub](https://github.com/TheSingularis/ABS2Kindle/issues/new) and say what you did and what happened.
5. Paste the diagnostics into the issue, and read them through before you submit it.

The diagnostics hold your ABS2Kindle, system and Calibre versions, a few settings and the end of the log. ABS2Kindle removes your server address, API key, sign-in tokens, user name, Kindle name and serial number, and book titles from the log before it saves it. This works by recognising them, so a quick look before you post is still worthwhile.

The log is in the `logs` folder inside ABS2Kindle's data folder. It is kept in two files of up to 512 KB each, and the oldest lines are dropped.

### How ABS2Kindle finds your Kindle

Kindles connect over MTP, a USB file-transfer protocol. ABS2Kindle picks the right method for your system:

| System | Method | What you need |
|---|---|---|
| Windows | Windows' built-in device support, or a drive letter for older Kindles | Nothing |
| GNOME and most other Linux desktops | The desktop's own mount (GVFS, under `/run/user/<uid>/gvfs/`) | Nothing |
| KDE Plasma | KDE's MTP service (kmtpd) and `kioclient5` | Nothing; both come with Plasma |
| Any Linux desktop | `jmtpfs` | Install `jmtpfs`, used only if the above find nothing |
| Older Kindles on Linux (USB drive mode) | A mounted drive under `/media`, `/run/media` or `/mnt` whose name contains "kindle" | Nothing |

<details>
<summary>Installing jmtpfs</summary>

| Distro | Command |
|---|---|
| Arch / Manjaro | `sudo pacman -S jmtpfs` |
| Debian / Ubuntu | `sudo apt install jmtpfs` |
| Fedora | `sudo dnf install jmtpfs` |
| NixOS | Add `jmtpfs` to `environment.systemPackages`, then `sudo nixos-rebuild switch` |

</details>

A Kindle is recognised by its name, by Amazon's USB ID, or by the folders on it, so a Kindle you have renamed is still found. Phones and other USB devices are ignored.

On Windows the file can't be read back from the Kindle, so ABS2Kindle remembers which ASIN it wrote to each file in `kindle-asin-cache.json`, and reads ASINs from older files in the background.

## Building from source

You need [Node.js](https://nodejs.org/) 22 or later and Git.

```sh
git clone https://github.com/TheSingularis/ABS2Kindle
cd ABS2Kindle
npm install

# Run
npm run start:windows      # Windows, and Linux with Electron from npm
npm start                  # NixOS (uses the system Electron)

# Test (the end-to-end tests also need Calibre)
npm test

# Package
npm run build:linux        # AppImage, .deb, .rpm and pacman package in dist/
npm run build:win          # Windows installer in dist/
```

The self-updating Windows installer and AppImage that releases ship are made with [Velopack](https://velopack.io/). To make them yourself, install the .NET 8 SDK and Velopack's `vpk` tool (`dotnet tool install -g vpk --version 1.2.161`; on Linux also `squashfs-tools` and `zstd`), then:

```sh
# Linux: makes releases/ABS2Kindle.AppImage
npx electron-builder --linux dir
vpk pack --packId ABS2Kindle --packVersion 1.0.0 --packDir dist/linux-unpacked \
  --mainExe abs2kindle --icon build/icons/512x512.png --outputDir releases

# Windows: makes releases\ABS2Kindle-win-Setup.exe
npx electron-builder --win dir
vpk pack --packId ABS2Kindle --packVersion 1.0.0 --packDir dist\win-unpacked --mainExe ABS2Kindle.exe --icon build\icon.ico --runtime win-x64 --outputDir releases
```

To test an update without publishing it, pack two versions into the same `releases` folder, install or run the older one, and start it with `ABS2KINDLE_UPDATE_SOURCE` set to that folder. Updates are turned off when you run ABS2Kindle from source.

`npm start` runs Electron from `/run/current-system/sw/bin/electron`, which only exists on NixOS. Elsewhere, use `npm run start:windows` (it runs `electron .` from `node_modules`).

The app is plain HTML, CSS and JavaScript on Electron, with no frontend framework. `src/main.js` is the main process, `src/lib/` holds the Audiobookshelf client, Kindle detection, transfer and comic code, and `src/renderer/` is the interface.

Pushes and pull requests build the AppImage and the Windows installer in GitHub Actions. Pushing a `v*` tag builds every package, packs the AppImage and the Windows installer with Velopack, and publishes them all as a release. Installed copies find the new version there.

## Credits

- [Audiobookshelf](https://www.audiobookshelf.org/), the self-hosted server this app talks to
- [Calibre](https://calibre-ebook.com/) for ebook conversion
- [Kindle Comic Converter](https://github.com/ciromattia/kcc) for comic conversion
- Interface icons from [Feather](https://feathericons.com/) (MIT licence)

See [CHANGELOG.md](CHANGELOG.md) for what's changed in each version.

## Licence

ABS2Kindle is released under the [MIT licence](LICENSE).

---

ABS2Kindle is an independent project. It is not affiliated with, created or endorsed by Amazon or the Audiobookshelf project. Kindle is a trademark of Amazon.com, Inc. or its affiliates.
