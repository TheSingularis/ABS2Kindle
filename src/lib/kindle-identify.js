const fs = require("fs");
const path = require("path");

/**
 * Decides whether a connected device is a Kindle.
 *
 * Strongest sign first: the name, then the USB vendor (every Kindle reports
 * Amazon's), then the folders on it. A device is only ruled out when something
 * shows it isn't a Kindle. One that gives no sign either way is kept as
 * "unknown", so an unusual Kindle isn't lost.
 */

const AMAZON_VENDOR_ID = "1949";

const normaliseVendorId = (id) =>
  String(id || "")
    .trim()
    .toLowerCase()
    .replace(/^0x/, "")
    .padStart(4, "0");

/**
 * @param {object} device
 * @param {string} [device.name]        name the device reports, if any
 * @param {string} [device.vendorId]    USB vendor ID in hex, if known
 * @param {string[]} [device.rootFolders] top-level names from all its storages
 * @returns {"kindle" | "unknown" | "other"}
 */
function identifyDevice({ name, vendorId, rootFolders = [] }) {
  if (/kindle/i.test(name || "")) return "kindle";
  if (vendorId) {
    return normaliseVendorId(vendorId) === AMAZON_VENDOR_ID ? "kindle" : "other";
  }
  const folders = rootFolders.map((f) => f.toLowerCase());
  if (folders.includes("android") || folders.includes("dcim")) return "other";
  if (folders.includes("system")) return "kindle";
  return "unknown";
}

/**
 * Drop entries that aren't Kindles and put certain Kindles first, because the
 * app selects the first device. Entries are [{ identity, device }].
 */
function keepKindles(entries) {
  return ["kindle", "unknown"].flatMap((identity) =>
    entries.filter((e) => e.identity === identity).map((e) => e.device),
  );
}

function readSysfs(file) {
  try {
    return fs.readFileSync(file, "utf8").trim() || null;
  } catch (_) {
    return null;
  }
}

/**
 * USB vendor ID for a Solid device identifier from KDE, such as
 * "/org/kde/solid/udev/sys/devices/pci0000:00/0000:00:14.0/usb1/1-4".
 */
function vendorIdFromUdi(udi, root = "/") {
  const at = (udi || "").indexOf("/sys/devices/");
  if (at < 0) return null;
  return readSysfs(path.join(root, udi.slice(at), "idVendor"));
}

/** USB vendor ID for a bus and device number, as in "[usb:001,005]". */
function vendorIdFromBusAddress(bus, dev, root = "/") {
  const base = path.join(root, "sys/bus/usb/devices");
  let entries;
  try {
    entries = fs.readdirSync(base);
  } catch (_) {
    return null;
  }
  for (const entry of entries) {
    const dir = path.join(base, entry);
    if (
      Number(readSysfs(path.join(dir, "busnum"))) === Number(bus) &&
      Number(readSysfs(path.join(dir, "devnum"))) === Number(dev)
    ) {
      return readSysfs(path.join(dir, "idVendor"));
    }
  }
  return null;
}

module.exports = {
  identifyDevice,
  keepKindles,
  vendorIdFromUdi,
  vendorIdFromBusAddress,
};
