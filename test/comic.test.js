"use strict";

// Unit tests for src/lib/comic.js — no Calibre needed.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  sniffContainer,
  listZipEntries,
  classifySpecialFormat,
  pickComicEbookFile,
  detectKcc,
  calibreComicArgs,
  kccArgs,
} = require("../src/lib/comic");
const { detectEbookFormat } = require("../src/lib/kindle-transfer");
const { writeZip, makeCbz, makeEpub, makePdf, makePng } = require("./helpers");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_unit_"));
const f = (name) => path.join(dir, name);

const classify = (p, hints) => classifySpecialFormat(p, detectEbookFormat(p), hints);

test("sniffContainer recognises zip, rar4, rar5, 7z, pdf", () => {
  fs.writeFileSync(f("a.rar"), Buffer.from("Rar!\x1a\x07\x00rest", "latin1"));
  fs.writeFileSync(f("b.rar"), Buffer.from("Rar!\x1a\x07\x01\x00rest", "latin1"));
  fs.writeFileSync(f("c.7z"), Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]));
  makePdf(f("d.pdf"));
  makeCbz(f("e.cbz"), 1);
  fs.writeFileSync(f("g.bin"), "hello world");
  assert.equal(sniffContainer(f("a.rar")), "rar");
  assert.equal(sniffContainer(f("b.rar")), "rar");
  assert.equal(sniffContainer(f("c.7z")), "7z");
  assert.equal(sniffContainer(f("d.pdf")), "pdf");
  assert.equal(sniffContainer(f("e.cbz")), "zip");
  assert.equal(sniffContainer(f("g.bin")), "unknown");
  assert.equal(sniffContainer(f("missing")), "unknown");
});

test("listZipEntries reads names, including with an archive comment", () => {
  writeZip(f("comment.zip"), [{ name: "a.png", data: "x" }, { name: "dir/b.jpg", data: "y" }], {
    comment: "made by a scanner",
  });
  assert.deepEqual(listZipEntries(f("comment.zip")), ["a.png", "dir/b.jpg"]);
  fs.writeFileSync(f("broken.zip"), Buffer.from("PK\x03\x04garbage", "latin1"));
  assert.equal(listZipEntries(f("broken.zip")), null);
});

// ── The no-regression rules ──────────────────────────────────

test("EPUBs are never rerouted (null = existing EPUB path)", () => {
  makeEpub(f("book.epub"));
  assert.equal(detectEbookFormat(f("book.epub")), "epub");
  assert.equal(classify(f("book.epub")), null);
});

test("an EPUB full of images (e.g. a fixed-layout EPUB) stays an EPUB", () => {
  writeZip(f("fxl.epub"), [
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: "<container/>" },
    { name: "OEBPS/content.opf", data: "<package/>" },
    { name: "OEBPS/images/p1.jpg", data: makePng(10, 10) },
    { name: "OEBPS/images/p2.jpg", data: makePng(10, 10) },
  ]);
  assert.equal(classify(f("fxl.epub")), null);
});

test("an EPUB missing container.xml but with an OPF stays an EPUB", () => {
  writeZip(f("loose.epub"), [
    { name: "content.opf", data: "<package/>" },
    { name: "cover.jpg", data: makePng(10, 10) },
  ]);
  assert.equal(classify(f("loose.epub")), null);
});

test("an unreadable ZIP keeps the old EPUB behaviour", () => {
  fs.writeFileSync(f("trunc.epub"), Buffer.from("PK\x03\x04truncated", "latin1"));
  assert.equal(detectEbookFormat(f("trunc.epub")), "epub");
  assert.equal(classify(f("trunc.epub")), null);
});

test("a ZIP with no images and no EPUB files keeps the old behaviour", () => {
  writeZip(f("text.zip"), [{ name: "readme.txt", data: "hi" }]);
  assert.equal(classify(f("text.zip")), null);
});

test("MOBI files are never rerouted", () => {
  const b = Buffer.alloc(100);
  b.write("BOOKMOBI", 60, "ascii");
  fs.writeFileSync(f("x.mobi"), b);
  assert.equal(detectEbookFormat(f("x.mobi")), "mobi");
  assert.equal(classify(f("x.mobi")), null);
  assert.equal(classify(f("x.mobi"), { expectComic: true }), null);
});

test("unknown files still return null so the old error is raised", () => {
  assert.equal(classify(f("g.bin")), null);
});

// ── New formats ──────────────────────────────────────────────

test("CBZ, CBR, CB7 and PDF are classified", () => {
  assert.deepEqual(classify(f("e.cbz")), { kind: "comic", comicExt: "cbz" });
  assert.deepEqual(classify(f("a.rar")), { kind: "comic", comicExt: "cbr" });
  assert.deepEqual(classify(f("c.7z")), { kind: "comic", comicExt: "cb7" });
  assert.deepEqual(classify(f("d.pdf")), { kind: "pdf" });
});

test("CBZ with images in subfolders is a comic", () => {
  writeZip(f("nested.cbz"), [
    { name: "Vol 1/", data: "" },
    { name: "Vol 1/001.JPG", data: makePng(10, 10) },
    { name: "ComicInfo.xml", data: "<ComicInfo/>" },
  ]);
  assert.deepEqual(classify(f("nested.cbz")), { kind: "comic", comicExt: "cbz" });
});

test("expectComic treats any archive as the comic that was requested", () => {
  writeZip(f("odd.cbz"), [
    { name: "index.html", data: "<html/>" },
    { name: "001.jpg", data: makePng(10, 10) },
  ]);
  assert.equal(classify(f("odd.cbz")), null);
  assert.deepEqual(classify(f("odd.cbz"), { expectComic: true }), { kind: "comic", comicExt: "cbz" });
});

// ── Picking the comic over the EPUB ──────────────────────────

const lf = (ino, ext, extra = {}) => ({ ino, metadata: { ext }, fileType: "ebook", ...extra });

test("pickComicEbookFile: EPUB-only items download the primary as before", () => {
  const item = {
    media: { ebookFile: lf("1", ".epub") },
    libraryFiles: [lf("1", ".epub"), lf("2", ".pdf"), { ino: "3", metadata: { ext: ".jpg" }, fileType: "image" }],
  };
  assert.equal(pickComicEbookFile(item), null);
  assert.equal(pickComicEbookFile({}), null);
  assert.equal(pickComicEbookFile(null), null);
});

test("pickComicEbookFile: a CBZ beside the primary EPUB wins", () => {
  const item = {
    media: { ebookFile: lf("1", ".epub") },
    libraryFiles: [lf("1", ".epub"), lf("2", ".cbz", { isSupplementary: true })],
  };
  assert.deepEqual(pickComicEbookFile(item), { ino: "2", ext: "cbz", primary: false });
});

test("pickComicEbookFile: primary comic is used; CBZ preferred over CBR/CB7", () => {
  assert.deepEqual(
    pickComicEbookFile({ media: { ebookFile: lf("9", ".CBR") }, libraryFiles: [lf("8", ".cbz")] }),
    { ino: "9", ext: "cbr", primary: true },
  );
  assert.deepEqual(
    pickComicEbookFile({ media: { ebookFile: lf("1", ".epub") }, libraryFiles: [lf("7", ".cb7"), lf("6", ".cbr"), lf("5", ".cbz")] }),
    { ino: "5", ext: "cbz", primary: false },
  );
});

// ── Converter arguments ──────────────────────────────────────

test("Calibre comic args keep aspect ratio and pass metadata", () => {
  const a = calibreComicArgs("in.cbz", "out.azw3", { title: "T", author: "A", manga: true, color: true });
  assert.deepEqual(a, [
    "in.cbz", "out.azw3", "--output-profile=kindle_pw3", "--keep-aspect-ratio",
    "--title", "T", "--authors", "A", "--right2left", "--dont-grayscale",
  ]);
  assert.deepEqual(calibreComicArgs("i", "o", {}), ["i", "o", "--output-profile=kindle_pw3", "--keep-aspect-ratio"]);
});

test("KCC args", () => {
  const a = kccArgs({ prefix: ["kcc-c2e.py"] }, "in.cbz", "/out", { title: "T", author: "A", manga: true, profile: "KS" });
  assert.deepEqual(a, ["kcc-c2e.py", "-p", "KS", "-f", "MOBI", "-o", "/out", "-t", "T", "-a", "A", "-m", "in.cbz"]);
});

test("detectKcc honours a custom path and runs .py files with Python", () => {
  const py = f("kcc-c2e.py");
  fs.writeFileSync(py, "");
  const r = detectKcc(py);
  assert.equal(r.found, true);
  assert.match(r.cmd, /python/);
  assert.deepEqual(r.prefix, [py]);
  assert.equal(detectKcc(f("nope")).found, false);
});
