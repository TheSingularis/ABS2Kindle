const fs = require("fs");
const path = require("path");
const { readAsinFromAzw3 } = require("./kindle-transfer");

/**
 * Chooses each book's file name on the Kindle.
 *
 * The name is "<title>.<ext>", and sending a book again overwrites it. Only
 * when a *different* book already has that name is the author added:
 * "<title> - <author>.<ext>", then "<title> - <author> (2).<ext>" and so on.
 *
 * To tell whose file it is, the app records the item id of every file it
 * sends. For files sent before that record existed, two different ASINs mean
 * two different books. When neither settles it, the file is overwritten, as
 * the app always did.
 *
 * Asking the Kindle again before each copy would be slow over MTP, so for MTP
 * devices the last book listing says which files exist.
 */

const MAX_STEM = 80;
const ASIN_PATTERN = /^[A-Z0-9]{10}$/i;

const sanitize = (s) => s.replace(/[<>:"/\\|?*]/g, "_");

/** The name without its extension. `attempt` 0 is the plain title. */
function buildStem(title, author, attempt) {
  if (attempt === 0) return sanitize(title).slice(0, MAX_STEM);
  const by = sanitize(author || "").trim().slice(0, 30).trim();
  // Without an author the first alternative is already "<title> (2)".
  const number = by ? attempt : attempt + 1;
  const suffix = (by ? ` - ${by}` : "") + (number > 1 ? ` (${number})` : "");
  return sanitize(title).slice(0, MAX_STEM - suffix.length).trimEnd() + suffix;
}

const deviceKey = (device, documentsPath) =>
  device
    ? [
        device.deviceName || device.name,
        device.storageName,
        // KOReader's folder has its own files; "documents" is the usual one.
        device.koreaderFolder?.join("/").replace(/^documents$/, ""),
      ]
        .filter(Boolean)
        .join("/")
    : String(documentsPath);

// Kindle storage ignores case, so "a.azw3" and "A.azw3" are one file.
const fileKey = (filename) => filename.toLowerCase();

/**
 * @param {string} recordPath     JSON file that keeps { device: { file: itemId } }
 * @param {function} cachedAsin   filename → ASIN known for a Windows MTP file
 */
function createKindleNames({ recordPath, cachedAsin = () => null }) {
  let sent = {};
  try {
    sent = JSON.parse(fs.readFileSync(recordPath, "utf8")) || {};
  } catch (_) {}
  const listings = new Map(); // device key → Map(file key → ASIN or null)

  const save = () => {
    try {
      fs.writeFileSync(recordPath, JSON.stringify(sent, null, 2));
    } catch (_) {}
  };

  const listingFor = (key) => {
    if (!listings.has(key)) listings.set(key, new Map());
    return listings.get(key);
  };

  /** What's known about a file: null if absent, else { itemId, asin }. */
  function lookUp(device, documentsPath, filename) {
    const key = deviceKey(device, documentsPath);
    const listing = listingFor(key);
    const mounted =
      documentsPath && !device?.via && fs.existsSync(documentsPath);
    const filePath = mounted ? path.join(documentsPath, filename) : null;
    if (filePath ? !fs.existsSync(filePath) : !listing.has(fileKey(filename)))
      return null;
    let asin = filePath
      ? readAsinFromAzw3(filePath)
      : listing.get(fileKey(filename));
    if (!asin && device?.isMtpWindows) asin = cachedAsin(filename);
    return { itemId: sent[key]?.[fileKey(filename)] ?? null, asin };
  }

  /** "free", "same" (this book), "other" (another book) or "unknown". */
  function ownerOf(file, { itemId, asin }) {
    if (!file) return "free";
    if (file.itemId === itemId) return "same";
    const comparable =
      ASIN_PATTERN.test(asin || "") && ASIN_PATTERN.test(file.asin || "");
    // The same ASIN under another item id is the same book, for example after
    // the library was rebuilt.
    if (comparable && asin.toUpperCase() === file.asin.toUpperCase())
      return "same";
    return file.itemId || comparable ? "other" : "unknown";
  }

  return {
    /** The file name to send this book as. */
    choose({ device, documentsPath, title, author, ext, itemId, asin }) {
      let firstUsable = null;
      for (let attempt = 0; ; attempt++) {
        const filename = `${buildStem(title, author, attempt)}.${ext}`;
        const owner = ownerOf(lookUp(device, documentsPath, filename), {
          itemId,
          asin,
        });
        // Prefer the file this book already has, even if a shorter name has
        // become free since, so sending it again doesn't leave two copies.
        if (owner === "same") return filename;
        if (owner !== "other") firstUsable = firstUsable ?? filename;
        if (owner === "free" && attempt > 0) return firstUsable;
      }
    },

    /** Record a finished copy. */
    noteSent({ device, documentsPath, filename, itemId, asin }) {
      const key = deviceKey(device, documentsPath);
      sent[key] = { ...sent[key], [fileKey(filename)]: itemId };
      listingFor(key).set(fileKey(filename), asin ?? null);
      save();
    },

    /** Record a listing: [{ filename, asin }]. Returns it with item ids. */
    noteListing(device, files) {
      const key = deviceKey(device, device.documentsPath);
      listings.set(
        key,
        new Map(files.map((f) => [fileKey(f.filename), f.asin ?? null])),
      );
      return files.map((f) => ({
        ...f,
        itemId: sent[key]?.[fileKey(f.filename)] ?? null,
      }));
    },

    /** Record that a file was removed. */
    noteDeleted(device, filename) {
      const key = deviceKey(device, device.documentsPath);
      listingFor(key).delete(fileKey(filename));
      if (sent[key]) delete sent[key][fileKey(filename)];
      save();
    },
  };
}

module.exports = { createKindleNames, buildStem };
