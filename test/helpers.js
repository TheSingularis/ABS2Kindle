"use strict";

/**
 * Test helpers: fixture builders, an EXTH reader, and a harness that loads
 * src/main.js with Electron, the ABS client and the Kindle copy step mocked,
 * so the real "send-to-kindle" handler (including Calibre) can be run.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const Module = require("module");
const { execFileSync } = require("child_process");

// ── Tool availability ────────────────────────────────────────

function hasCommand(cmd) {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], {
      stdio: "ignore",
    });
    return true;
  } catch (_) {
    return false;
  }
}

// ── Fixtures ─────────────────────────────────────────────────

/** Write a ZIP (stored, no compression) from [{ name, data }]. */
function writeZip(filePath, entries, { comment = "" } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = zlib.crc32(body);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(body.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(body.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const commentBuf = Buffer.from(comment);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(commentBuf.length, 20);
  fs.writeFileSync(filePath, Buffer.concat([...locals, cd, eocd, commentBuf]));
  return filePath;
}

/** A small greyscale PNG with a simple pattern, so pages aren't blank. */
function makePng(width, height, seed = 0) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      raw[y * (width + 1) + 1 + x] = ((x >> 3) + (y >> 3) + seed) % 2 ? 230 : 30;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeCbz(filePath, pages = 3) {
  const entries = [];
  for (let i = 1; i <= pages; i++) {
    entries.push({ name: `page${String(i).padStart(3, "0")}.png`, data: makePng(600, 900, i) });
  }
  return writeZip(filePath, entries);
}

/** A tiny but valid EPUB 2 built by hand. */
function makeEpub(filePath, title = "Regression Test Book") {
  const xhtml = (n) =>
    `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch ${n}</title></head><body><h1>Chapter ${n}</h1>${"<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>".repeat(40)}</body></html>`;
  return writeZip(filePath, [
    { name: "mimetype", data: "application/epub+zip" },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      name: "OEBPS/content.opf",
      data: `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language><dc:identifier id="uid">urn:uuid:12345678-1234-1234-1234-123456789abc</dc:identifier></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    },
    {
      name: "OEBPS/toc.ncx",
      data: `<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:uuid:12345678-1234-1234-1234-123456789abc"/></head><docTitle><text>${title}</text></docTitle><navMap><navPoint id="n1" playOrder="1"><navLabel><text>One</text></navLabel><content src="c1.xhtml"/></navPoint></navMap></ncx>`,
    },
    { name: "OEBPS/c1.xhtml", data: xhtml(1) },
    { name: "OEBPS/c2.xhtml", data: xhtml(2) },
  ]);
}

function makePdf(filePath) {
  const body =
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
  fs.writeFileSync(filePath, body);
  return filePath;
}

// ── EXTH reader ──────────────────────────────────────────────

/** Return every EXTH record of the first EXTH block as [{ type, data }]. */
function readExth(filePath) {
  const buf = fs.readFileSync(filePath);
  const off = buf.indexOf(Buffer.from("EXTH"));
  if (off < 0) return null;
  const count = buf.readUInt32BE(off + 8);
  const out = [];
  let pos = off + 12;
  for (let i = 0; i < count; i++) {
    const type = buf.readUInt32BE(pos);
    const len = buf.readUInt32BE(pos + 4);
    out.push({ type, data: buf.subarray(pos + 8, pos + len) });
    pos += len;
  }
  return out;
}

function exthValue(records, type) {
  const r = records && records.find((x) => x.type === type);
  return r ? r.data.toString("utf8").replace(/\0+$/, "") : null;
}

/** PalmDB number of records (offset 76). */
function palmRecordCount(filePath) {
  return fs.readFileSync(filePath).readUInt16BE(76);
}

// ── main.js harness ──────────────────────────────────────────

/**
 * Load <root>/src/main.js with mocks and return a function that runs the
 * real "send-to-kindle" handler for one item.
 *
 * @param {string} root  repository root to load (lets tests compare branches)
 * @param {{ userData?: string }} [options]  settings folder to reuse, to act as a restart
 */
function loadApp(root, { userData = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_userdata_")) } = {}) {
  const handlers = {};
  const state = { downloads: [], copies: [], files: {}, items: {}, sendDir: null, onCopy: null, onDownload: null };

  const electronMock = {
    app: {
      getPath: () => userData,
      setName() {},
      commandLine: { appendSwitch() {} },
      requestSingleInstanceLock: () => true,
      whenReady: () => new Promise(() => {}),
      on() {},
      quit() {},
      setAsDefaultProtocolClient() {},
    },
    BrowserWindow: function () {},
    ipcMain: {
      handle: (ch, fn) => (handlers[ch] = fn),
      on() {},
    },
    session: {},
    shell: {},
  };

  const absMock = {
    absRequest: async (_server, _key, endpoint) =>
      JSON.parse(JSON.stringify(state.items[endpoint.replace(/^items\//, "")])),
    downloadFile: async (url, _key, dest, options) => {
      state.downloads.push(url);
      if (state.onDownload) await state.onDownload(options);
      const src = state.files[url];
      if (!src) throw new Error(`Server returned 404 (${url})`);
      fs.copyFileSync(src, dest);
      return dest;
    },
  };

  const srcRoot = path.join(root, "src") + path.sep;
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    const fromApp = parent && parent.filename && parent.filename.startsWith(srcRoot);
    if (request === "electron") return electronMock;
    if (fromApp && request === "./lib/abs-client") return absMock;
    if (fromApp && request === "./lib/kindle-transfer") {
      const real = origLoad.apply(this, arguments);
      return {
        ...real,
        copyToKindle: async (src, dest, device) => {
          if (state.onCopy) await state.onCopy(path.basename(dest), real);
          const out = path.join(state.sendDir, path.basename(dest));
          fs.copyFileSync(src, out);
          state.copies.push({ dest, out, device });
        },
      };
    }
    return origLoad.apply(this, arguments);
  };

  const mainPath = path.join(root, "src", "main.js");
  try {
    delete require.cache[mainPath];
    require(mainPath);
  } finally {
    Module._load = origLoad;
  }
  const { settingsStore } = require(path.join(root, "src", "lib", "settings.js"));
  settingsStore.serverUrl = "http://abs.test";
  settingsStore.apiKey = "key";

  /**
   * Send one item, or several with `items`. Returns
   * { results, events, downloads, copies, sendDir, asinCache }.
   *
   * `documentsPath` is a real folder to copy into, standing in for a mounted
   * Kindle. `onCopy(filename, kindleTransfer)` runs before each copy; make it
   * throw to fail that copy. `onDownload(options)` runs before each download.
   */
  async function send({ item, items = [item], files, device = null, settings = {}, documentsPath = null, onCopy = null, onDownload = null }) {
    state.items = Object.fromEntries(items.map((i) => [i.id, i]));
    state.onCopy = onCopy;
    state.onDownload = onDownload;
    state.files = files;
    state.downloads = [];
    state.copies = [];
    state.sendDir = documentsPath || fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_sent_"));
    for (const k of ["comicConverter", "comicManga", "comicColor", "kccProfile", "kccPath"]) delete settingsStore[k];
    Object.assign(settingsStore, settings);
    const events = [];
    const event = { sender: { send: (_ch, data) => events.push(data) } };
    const res = await handlers["send-to-kindle"](event, {
      itemIds: items.map((i) => i.id),
      kindleDocumentsPath: device && device.isMtpWindows ? null : documentsPath || "/kindle/documents",
      device,
    });
    const cachePath = path.join(userData, "kindle-asin-cache.json");
    const asinCache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};
    return { ...res, events, downloads: state.downloads.slice(), copies: state.copies.slice(), sendDir: state.sendDir, asinCache };
  }

  return { send, handlers, settingsStore, userData };
}

module.exports = {
  hasCommand,
  writeZip,
  makePng,
  makeCbz,
  makeEpub,
  makePdf,
  readExth,
  exthValue,
  palmRecordCount,
  loadApp,
};
