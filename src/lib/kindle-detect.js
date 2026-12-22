const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile, execFileSync, spawnSync } = require("child_process");
const { kioJoin, runCommand, runKioclient } = require("./kio");
const {
  identifyDevice,
  keepKindles,
  vendorIdFromUdi,
  vendorIdFromBusAddress,
} = require("./kindle-identify");

const listDir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
};

/**
 * Build a device entry object for GVFS/USB/jmtpfs mounts.
 * rawName is already URI-decoded and stripped of the "mtp:" prefix.
 */
function buildDeviceEntry(mountPath, rawName, documentsPath) {
  let name = rawName.replace(/_/g, " ").trim();
  if (!name || name.length < 2) name = "Kindle";

  let bookCount = 0;
  try {
    bookCount = fs
      .readdirSync(documentsPath)
      .filter((f) =>
        [".epub", ".mobi", ".azw3", ".azw", ".pdf"].some((ext) => f.endsWith(ext)),
      ).length;
  } catch (_) {}

  const device = { name, path: mountPath, documentsPath, bookCount };
  // Only a jailbroken Kindle can have KOReader; see koreader.js.
  if (fs.existsSync(path.join(mountPath, "koreader"))) device.koreader = true;
  return device;
}

/**
 * What a GVFS mount name says about the device. New GVFS versions use the USB
 * serial string ("Amazon_Kindle_G000…"), old ones the address ("[usb:001,005]").
 */
function identifyGvfsMount(rawName, rootFolders) {
  if (/amazon|kindle/i.test(rawName)) return "kindle";
  const usb = rawName.match(/\[usb:(\d+),(\d+)\]/);
  return identifyDevice({
    vendorId: usb && vendorIdFromBusAddress(usb[1], usb[2]),
    rootFolders,
  });
}

/**
 * Detect Kindles via GVFS FUSE mounts (GNOME/non-KDE) and USB mass storage.
 */
function findKindleMounts() {
  const platform = process.platform;
  const found = [];

  if (platform === "linux") {
    const uid = process.getuid();
    const gvfsBase = `/run/user/${uid}/gvfs`;
    const gvfs = [];

    try {
      if (fs.existsSync(gvfsBase)) {
        for (const entry of fs.readdirSync(gvfsBase)) {
          if (!entry.startsWith("mtp:")) continue;
          const mountPath = `${gvfsBase}/${entry}`;

          let rawName;
          try {
            rawName = decodeURIComponent(
              entry
                .replace(/^mtp:host=/, "")
                .replace(/^mtp:%2F/, "")
                .replace(/^mtp:\//, ""),
            );
          } catch {
            rawName = entry;
          }

          const storagePaths = listDir(mountPath).map((s) => `${mountPath}/${s}`);
          const identity = identifyGvfsMount(rawName, storagePaths.flatMap(listDir));
          if (identity === "other") continue;

          for (const storagePath of storagePaths) {
            const documentsPath = `${storagePath}/documents`;
            if (fs.existsSync(documentsPath)) {
              gvfs.push({
                identity,
                device: buildDeviceEntry(storagePath, rawName, documentsPath),
              });
            }
          }
        }
      }
    } catch (_) {}

    found.push(...keepKindles(gvfs));

    // Classic USB mass storage fallback (older Kindles or manual mounts)
    const username = os.userInfo().username;
    const fallbackDirs = [
      `/media/${username}`,
      `/run/media/${username}`,
      "/mnt",
    ];
    for (const base of fallbackDirs) {
      try {
        if (!fs.existsSync(base)) continue;
        for (const entry of fs.readdirSync(base)) {
          const fullPath = `${base}/${entry}`;
          const documentsPath = `${fullPath}/documents`;
          if (
            entry.toLowerCase().includes("kindle") &&
            fs.existsSync(documentsPath)
          ) {
            found.push(buildDeviceEntry(fullPath, entry, documentsPath));
          }
        }
      } catch (_) {}
    }
  } else if (platform === "win32") {
    return findKindleMountsWindows();
  }
  return found;
}



/**
 * Detect Kindles via KDE's kmtpd D-Bus service.
 * Returns device objects with a kioDocumentsUri that kioclient5 can write to
 * without conflicting with kmtpd's USB interface ownership.
 */
async function findKmtpdDevices() {
  const dbusGet = async (objPath, method, ...args) => {
    try {
      return await runCommand(
        "dbus-send",
        ["--session", "--print-reply", "--dest=org.kde.kiod6", objPath, method, ...args],
        { timeout: 3000 },
      );
    } catch {
      return null;
    }
  };
  const getProps = (objPath, iface) =>
    dbusGet(objPath, "org.freedesktop.DBus.Properties.GetAll", `string:${iface}`);
  const objectPaths = (reply) =>
    [...reply.matchAll(/object path "([^"]+)"/g)].map((m) => m[1]);
  // dbus-send doesn't escape quotes inside a value, so read to the last one.
  const stringProp = (props, name) =>
    (props.match(new RegExp(`"${name}"\\s+variant\\s+string "(.*)"`)) || [])[1] || null;
  const ls = async (uri) => {
    try {
      return await runKioclient(["ls", uri]);
    } catch {
      return null; // the folder doesn't exist, or the device is locked
    }
  };

  const devicesOut = await dbusGet("/modules/kmtpd", "org.kde.kmtp.Daemon.listDevices");
  if (!devicesOut) return [];

  const found = [];
  for (const devPath of objectPaths(devicesOut)) {
    const devProps = await getProps(devPath, "org.kde.kmtp.Device");
    if (!devProps) continue;
    const friendlyName = stringProp(devProps, "friendlyName");
    const deviceName = friendlyName || "Kindle";
    const vendorId = vendorIdFromUdi(stringProp(devProps, "udi"));

    // Name and USB vendor cost nothing. Rule out phones before opening them.
    let identity = identifyDevice({ name: friendlyName, vendorId });
    if (identity === "other") continue;

    const storagesOut = await dbusGet(devPath, "org.kde.kmtp.Device.listStorages");
    if (!storagesOut) continue;

    const storages = [];
    for (const storagePath of objectPaths(storagesOut)) {
      const storageProps = await getProps(storagePath, "org.kde.kmtp.Storage");
      if (!storageProps) continue;
      const storageName = stringProp(storageProps, "description") || "Internal Storage";
      storages.push({ storageName, uri: kioJoin("mtp:/", deviceName, storageName) });
    }

    if (identity === "unknown") {
      const rootFolders = [];
      for (const { uri } of storages) {
        const lsOut = (await ls(uri)) || "";
        rootFolders.push(...lsOut.split("\n").map((l) => l.trim()));
      }
      identity = identifyDevice({ rootFolders });
      if (identity === "other") continue;
    }

    for (const { storageName, uri } of storages) {
      const kioDocumentsUri = kioJoin(uri, "documents");
      const lsOut = await ls(kioDocumentsUri);
      if (lsOut === null) continue; // no documents folder on this storage

      const rootNames = ((await ls(uri)) || "").split("\n").map((l) => l.trim());
      found.push({
        identity,
        device: {
          name: deviceName,
          storageName,
          documentsPath: kioDocumentsUri, // sentinel for renderer display
          kioDocumentsUri,
          bookCount: (lsOut.match(/\.(epub|mobi|azw3|azw|pdf)\n/gi) || []).length,
          via: "kmtpd",
          ...(rootNames.includes("koreader") && { koreader: true, kioStorageUri: uri }),
        },
      });
    }
  }

  return keepKindles(found);
}

const WINDOWS_SCAN_TIMEOUT_MS = 90000;

/**
 * Lists Kindles as one line of JSON each: { kind, name, storage, root, books }.
 * A Kindle that is there but can't be read gives { kind: "error", message }.
 *
 *  - Drive letters: older Kindles, which act as USB drives. Windows shows the
 *    drive's label, or the folder has files only a Kindle makes.
 *  - MTP: known by name, or by Amazon's USB vendor ID in the device path, or by
 *    a "system" folder beside "documents" when the path has no vendor ID.
 */
const WINDOWS_SCAN_SCRIPT = `
  $ErrorActionPreference = 'Stop'
  try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}
  $bookPattern = '\\.(epub|mobi|azw3|azw|pdf)$'

  foreach ($drive in [System.IO.DriveInfo]::GetDrives()) {
    try {
      if ($drive.DriveType -ne 'Removable' -or -not $drive.IsReady) { continue }
      $root = $drive.RootDirectory.FullName
      $docs = Join-Path $root 'documents'
      if (-not (Test-Path -LiteralPath $docs -PathType Container)) { continue }
      $label = $drive.VolumeLabel
      $isKindle = $label -like '*Kindle*'
      foreach ($mark in 'thumbnails', 'collections.json', 'userannotationlog') {
        if (Test-Path -LiteralPath (Join-Path (Join-Path $root 'system') $mark)) { $isKindle = $true }
      }
      if (-not $isKindle) { continue }
      $books = @(Get-ChildItem -LiteralPath $docs -File | Where-Object { $_.Name -match $bookPattern }).Count
      if (-not $label) { $label = 'Kindle' }
      $koreader = Test-Path -LiteralPath (Join-Path $root 'koreader') -PathType Container
      @{ kind = 'drive'; name = $label; root = $root; books = $books; koreader = $koreader } | ConvertTo-Json -Compress
    } catch {
      [Console]::Error.WriteLine("Drive $($drive.Name): $($_.Exception.Message)")
    }
  }

  $shell = New-Object -ComObject Shell.Application
  foreach ($item in $shell.NameSpace(17).Items()) {
    $name = $item.Name
    $devicePath = "$($item.Path)"
    if ($devicePath -match '^[A-Za-z]:') { continue }
    $isNamed = $name -like '*Kindle*'
    $isAmazon = $devicePath -match 'vid_1949'
    if (-not $isNamed -and -not $isAmazon) {
      # Skip other USB devices, and anything that isn't a device at all.
      if ($devicePath -match 'vid_[0-9a-f]{4}') { continue }
      if (-not $devicePath.Contains('\\?\')) { continue }
    }
    try {
      $rootNames = @()
      $candidates = @()
      foreach ($storage in $item.GetFolder.Items()) {
        $folder = $storage.GetFolder
        if (-not $folder) { continue }
        $docs = $null
        $koreader = $false
        foreach ($sub in $folder.Items()) {
          $rootNames += $sub.Name
          if ($sub.Name -eq 'documents') { $docs = $sub }
          if ($sub.Name -eq 'koreader') { $koreader = $true }
        }
        if ($docs) {
          $candidates += , @{ storage = $storage.Name; docs = $docs; koreader = $koreader }
        }
      }
      if (-not $isNamed) {
        if ($rootNames -contains 'Android' -or $rootNames -contains 'DCIM') { continue }
        if (-not $isAmazon -and $rootNames -notcontains 'system') { continue }
      }
      foreach ($c in $candidates) {
        $books = 0
        foreach ($f in $c.docs.GetFolder.Items()) {
          if ($f.Name -match $bookPattern) { $books++ }
        }
        @{ kind = 'mtp'; name = $name; storage = $c.storage; books = $books; koreader = $c.koreader } | ConvertTo-Json -Compress
      }
    } catch {
      # No device name here: these messages reach the log file.
      $message = $_.Exception.Message
      if ($isNamed -or $isAmazon) {
        @{ kind = 'error'; message = $message } | ConvertTo-Json -Compress
      } else {
        [Console]::Error.WriteLine("USB device: $message")
      }
    }
  }
`;

/**
 * Turn the scan's output into device objects. Throws when no Kindle was found
 * and something went wrong, so the app can say so instead of "No Kindle".
 */
function parseWindowsScan(err, stdout, stderr) {
  const devices = [];
  const errors = [];
  for (const line of (stdout || "").replace(/^\uFEFF/, "").split("\n")) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch (_) {
      continue; // cut off by the time limit
    }
    if (r.kind === "error") {
      errors.push(r.message);
    } else if (r.kind === "drive") {
      devices.push({
        name: r.name,
        path: r.root,
        documentsPath: path.win32.join(r.root, "documents"),
        bookCount: r.books,
        ...(r.koreader && { koreader: true }),
      });
    } else if (r.kind === "mtp") {
      devices.push({
        name: r.name,
        deviceName: r.name,
        storageName: r.storage,
        path: null, // no real fs path on Windows MTP
        documentsPath: null, // transfer handled via PowerShell
        bookCount: r.books,
        isMtpWindows: true, // flag so send handler knows to use PowerShell copy
        ...(r.koreader && { koreader: true }),
      });
    }
  }

  if (devices.length > 0) return devices;
  if (err && err.killed) {
    throw new Error("Windows took too long to answer.");
  }
  if (errors.length > 0) throw new Error(errors.join(" "));
  if (err) throw new Error((stderr || "").trim() || err.message);
  return [];
}

function findKindleMountsWindows() {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCAN_SCRIPT],
      { timeout: WINDOWS_SCAN_TIMEOUT_MS, windowsHide: true },
      (err, stdout, stderr) => {
        if (stderr && stderr.trim()) console.warn("Kindle scan:", stderr.trim());
        try {
          resolve(parseWindowsScan(err, stdout, stderr));
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}

/**
 * Detect Kindles via jmtpfs FUSE mounts (non-KDE fallback).
 */
function findJmtpfsDevices() {
  const found = [];
  const unmount = (dir) => {
    try {
      execFileSync("fusermount", ["-u", dir], { stdio: "ignore" });
    } catch (_) {}
  };

  let listOutput = "";
  try {
    const result = spawnSync("jmtpfs", ["-l"], { encoding: "utf8", timeout: 5000 });
    listOutput = result.stdout + result.stderr;
  } catch {
    return [];
  }

  const deviceLines = listOutput.split("\n").filter((l) => /^\d+,/.test(l.trim()));
  if (deviceLines.length === 0) return [];

  for (const line of deviceLines) {
    const parts = line.split(",").map((s) => s.trim());
    const [busNum, devNum, , vendorId, product, vendor] = parts;

    // Rule out phones before mounting: a mount takes them from the desktop.
    let identity = identifyDevice({ name: product, vendorId });
    if (identity === "other") continue;

    const displayName = [vendor, product].filter(Boolean).join(" ").trim() || "Kindle";

    const mountDir = path.join(os.tmpdir(), `abs2kindle_mtp_${busNum}_${devNum}`);
    try {
      fs.mkdirSync(mountDir, { recursive: true });
      unmount(mountDir);

      const mount = spawnSync("jmtpfs", [`-device=${busNum},${devNum}`, mountDir], {
        encoding: "utf8",
        timeout: 10000,
      });
      if (mount.status !== 0) {
        console.error("jmtpfs mount failed:", mount.stderr);
        continue;
      }

      if (identity === "unknown") {
        const rootFolders = listDir(mountDir).flatMap((s) => listDir(path.join(mountDir, s)));
        identity = identifyDevice({ rootFolders });
        if (identity === "other") {
          unmount(mountDir);
          continue;
        }
      }

      const scanDirs = (base, depth = 0) => {
        if (depth > 2) return;
        try {
          for (const entry of fs.readdirSync(base)) {
            const full = path.join(base, entry);
            if (entry.toLowerCase() === "documents") {
              found.push({
                identity,
                device: buildDeviceEntry(path.dirname(full), displayName, full),
              });
              return;
            }
            try {
              if (fs.statSync(full).isDirectory()) scanDirs(full, depth + 1);
            } catch (_) {}
          }
        } catch (_) {}
      };
      scanDirs(mountDir);
    } catch (e) {
      console.error("jmtpfs setup error:", e.message);
    }
  }

  return keepKindles(found);
}

module.exports = {
  findKindleMounts,
  findKmtpdDevices,
  findJmtpfsDevices,
  findKindleMountsWindows,
  identifyGvfsMount,
  parseWindowsScan,
  WINDOWS_SCAN_SCRIPT,
};
