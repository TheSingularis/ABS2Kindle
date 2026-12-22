"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const AMAZON_USB_VENDOR = "1949";
const WM_DEVICECHANGE = 0x0219;

// Waits before each scan after a Kindle is plugged in. It can take a while to
// show up: the desktop has to mount it, or the user has to unlock it first.
const SCAN_DELAYS_MS = [2000, 3000, 5000, 10000, 20000, 30000, 30000, 30000];
// After those, keep looking at this pace while it is plugged in: it may be
// asleep, locked, or not in MTP mode yet.
const SLOW_SCAN_MS = 60000;
// jmtpfs takes the USB connection over, so give the desktop's own automount
// this many scans to get there first. The slow scans never use it.
const SCANS_BEFORE_MOUNT = 3;

// ── What is plugged in ────────────────────────────────────────
// Both checks only ask the computer, never the Kindle, so they can run at any
// time, including during a transfer.

/**
 * Linux: Amazon USB devices, plus the mounts a Kindle can appear under.
 * Returns a string that changes when either does, "" for nothing.
 */
function linuxPresence({
  usbDir = "/sys/bus/usb/devices",
  gvfsDir = `/run/user/${process.getuid()}/gvfs`,
  mountDirs = [
    `/media/${os.userInfo().username}`,
    `/run/media/${os.userInfo().username}`,
    "/mnt",
  ],
} = {}) {
  const found = [];
  const list = (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch (_) {
      return [];
    }
  };
  const read = (file) => {
    try {
      return fs.readFileSync(file, "utf8").trim();
    } catch (_) {
      return "";
    }
  };

  for (const dev of list(usbDir)) {
    if (read(path.join(usbDir, dev, "idVendor")) !== AMAZON_USB_VENDOR) continue;
    // devnum goes up on every connection, so a quick replug is noticed too.
    found.push(`usb:${dev}:${read(path.join(usbDir, dev, "devnum"))}`);
  }
  for (const name of list(gvfsDir)) {
    if (name.startsWith("mtp:")) found.push(`gvfs:${name}`);
  }
  for (const dir of mountDirs) {
    for (const name of list(dir)) {
      if (name.toLowerCase().includes("kindle")) found.push(`mount:${dir}/${name}`);
    }
  }
  return found.sort().join("\n");
}

/**
 * Windows: Amazon USB devices, from the Plug and Play list. Returns the same
 * kind of string as linuxPresence, or null when the list can't be read.
 */
function windowsPresence() {
  const script =
    "Get-PnpDevice -PresentOnly -ErrorAction Stop | " +
    `Where-Object { $_.InstanceId -like 'USB\\VID_${AMAZON_USB_VENDOR}*' } | ` +
    "ForEach-Object { $_.InstanceId }";
  return new Promise((resolve) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 15000, windowsHide: true },
      (err, stdout) =>
        resolve(
          err
            ? null
            : stdout.split(/\r?\n/).filter(Boolean).sort().join("\n"),
        ),
    );
  });
}

// ── Watcher ───────────────────────────────────────────────────

/**
 * Scans for Kindles when one is plugged in or removed, and only then.
 *
 * @param getPresence  what is plugged in: a string, "" for nothing, null for
 *                     "don't know"
 * @param detect       runs a scan: ({ mount }) => devices
 * @param onDevices    gets the new device list
 * @param isBusy       true while books are being sent: changes wait until then
 */
function createKindleWatcher({
  getPresence,
  detect,
  onDevices,
  isBusy = () => false,
  scanDelays = SCAN_DELAYS_MS,
  slowScanMs = SLOW_SCAN_MS,
  busyRetryMs = 2000,
}) {
  let presence = null; // last known; null before the first check
  let checkedOnce = false;
  let connected = false; // the window currently shows a Kindle
  let scanTimer = null;
  let scanId = 0; // a scan whose id is out of date is ignored
  let stopped = false;
  let checking = null;

  function cancelScan() {
    scanId++;
    clearTimeout(scanTimer);
    scanTimer = null;
  }

  function report(devices) {
    connected = devices.length > 0;
    onDevices(devices);
  }

  function scheduleScan(attempt = 0, delay = scanDelays[attempt] ?? slowScanMs) {
    cancelScan();
    if (stopped) return;
    const id = scanId;
    scanTimer = setTimeout(async () => {
      if (isBusy()) return scheduleScan(attempt, busyRetryMs);
      let devices = [];
      try {
        devices = await detect({
          mount: attempt >= SCANS_BEFORE_MOUNT && attempt < scanDelays.length,
        });
      } catch (e) {
        console.warn("kindle-watch: scan failed:", e.message);
      }
      if (id !== scanId || stopped) return;
      if (isBusy()) return scheduleScan(attempt, busyRetryMs);
      scanTimer = null;
      if (devices.length > 0) {
        report(devices);
      } else if (connected) {
        // Ejected but still plugged in. Leave it alone from here.
        report([]);
      } else if (presence) {
        scheduleScan(attempt + 1);
      }
    }, delay);
  }

  async function runCheck() {
    let now = null;
    try {
      now = await getPresence();
    } catch (_) {}
    if (stopped) return;
    const first = !checkedOnce;
    checkedOnce = true;
    if (now === null) {
      // Something changed, but we can't tell what: scan once to find out.
      if (!first && !scanTimer) scheduleScan(scanDelays.length - 1, scanDelays[0]);
      return;
    }
    if (now === presence) return;
    if (now === "") {
      // Keep the old value while busy, so the next check looks again.
      if (presence && isBusy()) return;
      const wasPluggedIn = !!presence;
      presence = now;
      if (!wasPluggedIn) return;
      cancelScan();
      if (connected) report([]);
      return;
    }
    presence = now;
    // At start-up the window runs a scan of its own; see noteDetected.
    if (!first || !connected) scheduleScan();
  }

  /** Look for a change now. Overlapping calls share one check. */
  function check() {
    if (!checking) {
      checking = runCheck().finally(() => (checking = null));
    }
    return checking;
  }

  /** Tell the watcher what a scan the user asked for has found. */
  function noteDetected(devices) {
    connected = devices.length > 0;
    if (connected) cancelScan();
    else if (presence && !scanTimer) scheduleScan();
  }

  function stop() {
    stopped = true;
    cancelScan();
  }

  return { check, noteDetected, stop };
}

/**
 * Call check() whenever something may have been plugged in or removed.
 * Linux: look every two seconds (a few small files in /sys).
 * Windows: the system tells every window when devices change. Coming back to
 * the app also counts, in case that message was missed.
 */
function watchForChanges(win, check, { pollMs = 2000, settleMs = 1000 } = {}) {
  if (process.platform === "linux") {
    const timer = setInterval(check, pollMs);
    win.on("closed", () => clearInterval(timer));
  } else if (process.platform === "win32") {
    let timer = null;
    const soon = () => {
      // One plug-in sends several messages: wait for the last.
      clearTimeout(timer);
      timer = setTimeout(check, settleMs);
    };
    win.hookWindowMessage(WM_DEVICECHANGE, soon);
    win.on("focus", soon);
    win.on("closed", () => clearTimeout(timer));
  } else {
    return;
  }
  check();
}

module.exports = {
  createKindleWatcher,
  watchForChanges,
  linuxPresence,
  windowsPresence,
};
