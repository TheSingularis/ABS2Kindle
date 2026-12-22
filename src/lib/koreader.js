const fs = require("fs");
const os = require("os");
const path = require("path");
const { kioJoin, runKioclient } = require("./kio");
const windowsMtp = require("./windows-mtp");

/**
 * Sending to KOReader, the reader app for jailbroken Kindles.
 *
 * KOReader has no books folder of its own. It opens the "home folder" its user
 * picked, saved in koreader/settings.reader.lua, so books go there. Without
 * one it starts at the top of the storage, and books go to "documents".
 *
 * A device with `koreader: true` has KOReader installed. useKoreaderFolder()
 * points such a device at KOReader's folder and sets `koreaderFolder`, which
 * is what tells the rest of the app to leave books in their own format.
 */

const SETTINGS_FILE = "settings.reader.lua";
const KINDLE_BOOK_EXTS = [".epub", ".mobi", ".azw3", ".azw", ".pdf"];
const KOREADER_BOOK_EXTS = [...KINDLE_BOOK_EXTS, ".cbz", ".cbr"];

/** True for a file the app lists as a book on this device. */
function isBookFile(filename, device) {
  const exts = device?.koreaderFolder ? KOREADER_BOOK_EXTS : KINDLE_BOOK_EXTS;
  return exts.some((ext) => filename.toLowerCase().endsWith(ext));
}

/**
 * Split a folder as typed or as KOReader saves it ("/mnt/us/books/new") into
 * names from the top of the Kindle's storage. Returns null when it's empty, is
 * the storage itself, or isn't on the storage.
 */
function parseFolder(folder) {
  let rest = String(folder || "").trim().replace(/\\/g, "/");
  const onKindle = rest.match(/^\/mnt\/(?:us|base-us)(?=\/|$)/);
  if (onKindle) rest = rest.slice(onKindle[0].length);
  else if (/^\/mnt(\/|$)/.test(rest)) return null;
  const names = rest.split("/").map((n) => n.trim()).filter((n) => n && n !== ".");
  return names.length > 0 && !names.includes("..") ? names : null;
}

/** KOReader's home folder from its settings file, as parseFolder() gives it. */
function homeFolderFromSettings(lua) {
  // Only the top level is indented by four spaces.
  const m = String(lua || "").match(/^ {4}\["home_dir"\] = "((?:[^"\\]|\\.)*)"/m);
  return m ? parseFolder(m[1].replace(/\\(.)/g, "$1")) : null;
}

/** Names in a folder on the device, or null if it can't be opened. */
async function listFolder(device, folder) {
  try {
    if (device.isMtpWindows) return await windowsMtp.listFolder(device, folder);
    if (device.via === "kmtpd") {
      const out = await runKioclient(["ls", kioJoin(device.kioStorageUri, ...folder)], {
        timeout: 8000,
      });
      return out.split("\n").map((l) => l.trim()).filter(Boolean);
    }
    return fs.readdirSync(path.join(device.path, ...folder));
  } catch (_) {
    return null;
  }
}

async function readSettingsFromWindowsMtp(device) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2kindle_koreader_"));
  try {
    const file = await windowsMtp.copyFromKindle(device, ["koreader"], SETTINGS_FILE, dir);
    // The file shows up before it is complete; its last line is "}".
    for (let tries = 0; ; tries++) {
      const lua = fs.readFileSync(file, "utf8");
      if (/\}\s*$/.test(lua) || tries >= 10) return lua;
      await new Promise((r) => setTimeout(r, 300));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Null when KOReader hasn't been opened yet, or the file can't be read. */
async function readKoreaderSettings(device) {
  try {
    if (device.isMtpWindows) return await readSettingsFromWindowsMtp(device);
    if (device.via === "kmtpd") {
      return await runKioclient(["cat", kioJoin(device.kioStorageUri, "koreader", SETTINGS_FILE)], {
        timeout: 8000,
      });
    }
    return fs.readFileSync(path.join(device.path, "koreader", SETTINGS_FILE), "utf8");
  } catch (e) {
    console.warn("KOReader's settings couldn't be read:", e.message);
    return null;
  }
}

/**
 * Point a device at KOReader's folder. A device without KOReader comes back
 * unchanged, so another Kindle still gets books the usual way.
 *
 * @param {object} device        from kindle-detect.js
 * @param {string} [customFolder] the folder set in Settings, if any. It is
 *   never swapped for another: if it's missing, the device gets `folderError`.
 */
async function useKoreaderFolder(device, customFolder) {
  if (!device.koreader) return device;

  let folder;
  let names;
  if (String(customFolder || "").trim()) {
    folder = parseFolder(customFolder);
    names = folder && (await listFolder(device, folder));
  } else {
    folder = homeFolderFromSettings(await readKoreaderSettings(device));
    names = folder && (await listFolder(device, folder));
    if (!names) {
      folder = ["documents"];
      names = await listFolder(device, folder);
    }
  }

  const target = { ...device, koreaderFolder: folder || [] };
  if (!names) {
    return {
      ...target,
      bookCount: 0,
      folderError:
        "The KOReader folder set in Settings isn't on this Kindle. Create it on the Kindle, or change it in Settings.",
    };
  }
  if (device.via === "kmtpd") {
    target.kioDocumentsUri = kioJoin(device.kioStorageUri, ...folder);
    target.documentsPath = target.kioDocumentsUri;
  } else if (!device.isMtpWindows) {
    target.documentsPath = path.join(device.path, ...folder);
  }
  target.bookCount = names.filter((n) => isBookFile(n, target)).length;
  return target;
}

/**
 * The extension to send a book under when KOReader can open the file as it is,
 * or null when it can't. KOReader goes by the extension, and doesn't know
 * ".azw3" or ".cb7": it opens an AZW3 file named ".azw", and a CB7 comic has
 * to be converted.
 *
 * @param {string} ebookFmt    result of detectEbookFormat()
 * @param {object|null} special result of classifySpecialFormat()
 * @param {string} [sourceExt] the file's extension in Audiobookshelf
 */
function koreaderExtension(ebookFmt, special, sourceExt) {
  if (special?.kind === "pdf") return "pdf";
  if (special?.kind === "comic") return special.comicExt === "cb7" ? null : special.comicExt;
  if (ebookFmt === "epub") return "epub";
  if (ebookFmt === "mobi") return /^\.?azw/i.test(sourceExt || "") ? "azw" : "mobi";
  return null;
}

module.exports = {
  homeFolderFromSettings,
  isBookFile,
  koreaderExtension,
  parseFolder,
  useKoreaderFolder,
};
