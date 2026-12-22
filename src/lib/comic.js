"use strict";

/**
 * Comic (CBZ / CBR / CB7) and PDF support.
 *
 * This module is deliberately separate from the EPUB/MOBI pipeline in
 * kindle-transfer.js. classifySpecialFormat() returns null for every file the
 * EPUB/MOBI path already handles, so those books keep going through exactly
 * the same code (convertEpubToAzw3 + injectAsinIntoAzw3) as before.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { throwIfCancelled, execFileCancellable } = require("./cancel");

const CALIBRE_NOT_FOUND_ERROR = "CALIBRE_NOT_FOUND";

const COMIC_EXTS = ["cbz", "cbr", "cb7"];
const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp|tiff?|avif|jxl)$/i;

// KCC device profiles offered in Settings (subset of `kcc-c2e --help`).
const KCC_PROFILES = {
  KPW5: "Kindle Paperwhite 5 / Signature (2021+)",
  KPW34: "Kindle Paperwhite 3 / 4",
  KO: "Kindle Oasis",
  K11: "Kindle (11th gen, 2022)",
  KS: "Kindle Scribe",
  KCS: "Kindle Colorsoft",
  KV: "Kindle Voyage / Paperwhite 3 (KCC default)",
};

// ── Format sniffing ───────────────────────────────────────────

/** Read the first `n` bytes of a file. Never throws (returns empty Buffer). */
function readHead(filePath, n) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(n);
    const bytesRead = fs.readSync(fd, buf, 0, n, 0);
    fs.closeSync(fd);
    return buf.subarray(0, bytesRead);
  } catch (_) {
    return Buffer.alloc(0);
  }
}

/**
 * Identify a container from its magic bytes.
 * Returns 'zip' | 'rar' | '7z' | 'pdf' | 'unknown'.
 */
function sniffContainer(filePath) {
  const b = readHead(filePath, 8);
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04)
    return "zip";
  // RAR 1.5–4.x: "Rar!\x1a\x07\x00", RAR 5: "Rar!\x1a\x07\x01\x00"
  if (b.length >= 6 && b.toString("latin1", 0, 6) === "Rar!\x1a\x07") return "rar";
  if (
    b.length >= 6 &&
    b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc &&
    b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c
  )
    return "7z";
  if (b.length >= 4 && b.toString("latin1", 0, 4) === "%PDF") return "pdf";
  return "unknown";
}

/**
 * List the entry names of a ZIP file by reading its central directory.
 * Returns an array of names, or null if the directory can't be parsed
 * (callers treat null as "don't know" and fall back to existing behaviour).
 */
function listZipEntries(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const size = fs.fstatSync(fd).size;
    // End-of-central-directory record is 22 bytes + up to 64 KB comment.
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);

    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return null;

    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);

    // ZIP64: the real values live in the ZIP64 end-of-central-directory record.
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) return null;
      const z64Off = Number(tail.readBigUInt64LE(loc + 8));
      const z64 = Buffer.alloc(56);
      fs.readSync(fd, z64, 0, 56, z64Off);
      if (z64.readUInt32LE(0) !== 0x06064b50) return null;
      count = Number(z64.readBigUInt64LE(32));
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    if (cdSize > 64 * 1024 * 1024 || cdOffset + cdSize > size) return null;
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);

    const names = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) return null;
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      names.push(cd.toString("utf8", p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
    }
    return names;
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}

/**
 * True if the ZIP entry list has any sign of being an EPUB. Deliberately
 * generous: anything that looks even slightly like an EPUB stays on the
 * EPUB path, exactly as before comic support existed.
 */
function looksLikeEpub(entries) {
  return entries.some((n) => {
    const l = n.toLowerCase();
    return (
      l === "mimetype" ||
      l === "meta-inf/container.xml" ||
      l.endsWith(".opf") ||
      l.endsWith(".xhtml") ||
      l.endsWith(".html") ||
      l.endsWith(".htm") ||
      l.endsWith(".ncx")
    );
  });
}

/**
 * Decide whether a downloaded file needs the comic/PDF path.
 *
 * @param {string} filePath   the downloaded file
 * @param {string} ebookFmt   result of detectEbookFormat(): 'epub'|'mobi'|'unknown'
 * @param {object} [hints]
 * @param {boolean} [hints.expectComic]  true when the file was downloaded as a comic
 * @returns {null | { kind: 'comic', comicExt: 'cbz'|'cbr'|'cb7' } | { kind: 'pdf' }}
 *   null means "not ours": the caller keeps its existing EPUB/MOBI behaviour.
 */
function classifySpecialFormat(filePath, ebookFmt, { expectComic = false } = {}) {
  if (ebookFmt === "mobi") return null;

  // We asked ABS for a specific comic file (see pickComicEbookFile), so any
  // archive we got back is that comic. Books without a comic file never set
  // this flag and go through the checks below.
  if (expectComic) {
    const c = sniffContainer(filePath);
    if (c === "zip") return { kind: "comic", comicExt: "cbz" };
    if (c === "rar") return { kind: "comic", comicExt: "cbr" };
    if (c === "7z") return { kind: "comic", comicExt: "cb7" };
  }

  if (ebookFmt === "epub") {
    // Every ZIP was treated as EPUB before. Only reroute a ZIP that has no
    // EPUB structure at all and does contain images — i.e. a CBZ. If the
    // central directory can't be read, keep the old behaviour.
    const entries = listZipEntries(filePath);
    if (!entries || looksLikeEpub(entries)) return null;
    if (!entries.some((n) => IMAGE_RE.test(n))) return null;
    return { kind: "comic", comicExt: "cbz" };
  }

  // ebookFmt === 'unknown' — previously always an error, so any match here
  // is new behaviour, not a change to an existing path.
  const c = sniffContainer(filePath);
  if (c === "rar") return { kind: "comic", comicExt: "cbr" };
  if (c === "7z") return { kind: "comic", comicExt: "cb7" };
  if (c === "pdf") return { kind: "pdf" };
  return null;
}

/**
 * If an ABS item has a comic file among its ebook files, return it so the
 * comic is sent instead of any EPUB in the same folder (ABS makes an EPUB the
 * primary ebook when both exist). Returns { ino, ext, primary } or null.
 * null means "no comic here": the caller downloads the primary ebook as before.
 */
function pickComicEbookFile(item) {
  const extOf = (f) =>
    String(f?.metadata?.ext || "").replace(/^\./, "").toLowerCase();
  const isComic = (f) => COMIC_EXTS.includes(extOf(f));

  const primary = item?.media?.ebookFile;
  if (primary && primary.ino && isComic(primary)) {
    return { ino: String(primary.ino), ext: extOf(primary), primary: true };
  }

  const files = Array.isArray(item?.libraryFiles) ? item.libraryFiles : [];
  const comics = files.filter(
    (f) => f && f.ino && isComic(f) && (f.fileType === undefined || f.fileType === "ebook"),
  );
  if (comics.length === 0) return null;
  comics.sort((a, b) => COMIC_EXTS.indexOf(extOf(a)) - COMIC_EXTS.indexOf(extOf(b)));
  return { ino: String(comics[0].ino), ext: extOf(comics[0]), primary: false };
}

// ── KCC detection ────────────────────────────────────────────

function whichSync(cmd) {
  try {
    const finder = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(finder, [cmd], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || null;
  } catch (_) {
    return null;
  }
}

/**
 * Build the command used to run a KCC command-line path.
 * A .py path is run with the system Python.
 */
function kccCommandFor(p) {
  if (/\.py$/i.test(p)) {
    const py = process.platform === "win32" ? "python" : "python3";
    return { cmd: py, prefix: [p] };
  }
  return { cmd: p, prefix: [] };
}

/**
 * Find Kindle Comic Converter's command-line tool.
 * Uses the path from Settings if set, otherwise looks for `kcc-c2e` on PATH.
 * Returns { found, path, cmd, prefix }. Never throws.
 */
function detectKcc(customPath) {
  const custom = (customPath || "").trim();
  if (custom) {
    if (fs.existsSync(custom)) return { found: true, path: custom, ...kccCommandFor(custom) };
    return { found: false, path: custom, cmd: null, prefix: [] };
  }
  for (const name of ["kcc-c2e", "kcc-c2e.py"]) {
    const p = whichSync(name);
    if (p) return { found: true, path: p, ...kccCommandFor(p) };
  }
  return { found: false, path: null, cmd: null, prefix: [] };
}

// ── Converters ───────────────────────────────────────────────

function run(cmd, args, timeout, { signal, env } = {}) {
  return new Promise((resolve, reject) => {
    const options = { timeout, maxBuffer: 16 * 1024 * 1024, env };
    execFileCancellable(cmd, args, options, signal, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout, stderr });
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    });
  });
}

/** Calibre arguments for comic → AZW3 (exported for tests). */
function calibreComicArgs(inPath, outPath, { title, author, manga, color }) {
  const args = [
    inPath,
    outPath,
    "--output-profile=kindle_pw3",
    // Without this Calibre stretches every page to fill the screen.
    "--keep-aspect-ratio",
  ];
  if (title) args.push("--title", title);
  if (author) args.push("--authors", author);
  if (manga) args.push("--right2left");
  if (color) args.push("--dont-grayscale");
  return args;
}

async function convertComicWithCalibre(ebookConvert, inPath, outPath, opts, signal) {
  if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  // Calibre unpacks every page to its temporary folder and can't tidy it up
  // when it's stopped part way, so give it one that is removed afterwards.
  const workDir = fs.mkdtempSync(path.join(path.dirname(outPath), "abs2k_calibre_"));
  try {
    await run(ebookConvert, calibreComicArgs(inPath, outPath, opts), 900_000, {
      signal,
      env: { ...process.env, CALIBRE_TEMP_DIR: workDir },
    });
  } catch (err) {
    throwIfCancelled(signal);
    if (err.code === "ENOENT") throw new Error(CALIBRE_NOT_FOUND_ERROR);
    const detail = (err.stderr || "").trim().split("\n").slice(-3).join(" ");
    throw new Error(`Calibre comic conversion failed${detail ? `: ${detail}` : ""}`);
  } finally {
    // After a cancel, Calibre's page workers finish the page they are on and
    // write it here, so wait for them. A leftover folder isn't an error.
    if (signal?.aborted) await new Promise((r) => setTimeout(r, 1000));
    await fs.promises
      .rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
  }
  if (!fs.existsSync(outPath)) throw new Error("Calibre did not produce an output file");
  return outPath;
}

/** KCC arguments for comic → MOBI (exported for tests). */
function kccArgs(kcc, inPath, outDir, { title, author, manga, color, profile }) {
  const args = [...kcc.prefix, "-p", profile || "KPW5", "-f", "MOBI", "-o", outDir];
  if (title) args.push("-t", title);
  if (author) args.push("-a", author);
  if (manga) args.push("-m");
  if (color) args.push("--forcecolor");
  args.push(inPath);
  return args;
}

async function convertComicWithKcc(kcc, inPath, outDir, opts, signal) {
  fs.mkdirSync(outDir, { recursive: true });
  try {
    await run(kcc.cmd, kccArgs(kcc, inPath, outDir, opts), 900_000, { signal });
  } catch (err) {
    throwIfCancelled(signal);
    const detail = ((err.stderr || "") + (err.stdout || "")).trim().split("\n").slice(-3).join(" ");
    throw new Error(`KCC conversion failed${detail ? `: ${detail}` : ""}`);
  }
  const outputs = fs.readdirSync(outDir).filter((f) => /\.(mobi|azw3)$/i.test(f));
  if (outputs.length !== 1)
    throw new Error(
      outputs.length === 0
        ? "KCC did not produce a MOBI file (is kindlegen installed?)"
        : "KCC produced more than one file",
    );
  return path.join(outDir, outputs[0]);
}

/**
 * Convert a comic for the Kindle.
 *
 * @param {object} p
 * @param {string} p.srcPath       downloaded comic, already named with its comic extension
 * @param {string} p.tmpDir
 * @param {string} p.itemId
 * @param {string} p.ebookConvert  path to Calibre's ebook-convert
 * @param {object} p.settings      { comicConverter: 'auto'|'calibre'|'kcc', comicManga, comicColor, kccProfile, kccPath }
 * @param {object} p.meta          { title, author }
 * @param {function} [p.log]
 * @param {AbortSignal} [p.signal] stops the converter; rejects with CANCELLED_ERROR
 * @returns {Promise<{ outPath: string, ext: 'azw3'|'mobi', converter: 'calibre'|'kcc', cleanupDir: string|null }>}
 */
async function convertComic({ srcPath, tmpDir, itemId, ebookConvert, settings = {}, meta = {}, log = console.warn, signal }) {
  const mode = ["auto", "calibre", "kcc"].includes(settings.comicConverter)
    ? settings.comicConverter
    : "auto";
  const opts = {
    title: meta.title,
    author: meta.author,
    manga: !!settings.comicManga,
    color: !!settings.comicColor,
    profile: KCC_PROFILES[settings.kccProfile] ? settings.kccProfile : "KPW5",
  };

  if (mode !== "calibre") {
    const kcc = detectKcc(settings.kccPath);
    if (kcc.found) {
      const outDir = fs.mkdtempSync(path.join(tmpDir || os.tmpdir(), `abs2k_kcc_${itemId}_`));
      try {
        const outPath = await convertComicWithKcc(kcc, srcPath, outDir, opts, signal);
        return { outPath, ext: "mobi", converter: "kcc", cleanupDir: outDir };
      } catch (e) {
        fs.rmSync(outDir, { recursive: true, force: true });
        throwIfCancelled(signal); // don't start again with Calibre
        if (mode === "kcc") throw e;
        log(`convertComic: ${e.message} — falling back to Calibre`);
      }
    } else if (mode === "kcc") {
      throw new Error(
        kcc.path
          ? `Kindle Comic Converter not found at ${kcc.path}`
          : "Kindle Comic Converter (kcc-c2e) not found. Install it or switch the comic converter to Calibre in Settings.",
      );
    }
  }

  const outPath = path.join(tmpDir || os.tmpdir(), `abs2k_${itemId}.azw3`);
  await convertComicWithCalibre(ebookConvert, srcPath, outPath, opts, signal);
  return { outPath, ext: "azw3", converter: "calibre", cleanupDir: null };
}

module.exports = {
  COMIC_EXTS,
  KCC_PROFILES,
  sniffContainer,
  listZipEntries,
  looksLikeEpub,
  classifySpecialFormat,
  pickComicEbookFile,
  detectKcc,
  calibreComicArgs,
  kccArgs,
  convertComic,
};
