"use strict";

/**
 * Runs the real "send-to-kindle" handler (with real Calibre) against mocked
 * ABS and Kindle endpoints.
 *
 * Part 1 — regression: the EPUB/MOBI path on this branch is compared against
 * the baseline branch (default: main). Download URLs, progress steps, the
 * destination filename, the ASIN written into EXTH 113, the EBOK flag, the
 * PalmDB layout and the Windows ASIN cache must all match.
 *
 * Part 2 — new formats: CBZ, CB7, PDF, comic-beside-EPUB, KCC and fallback.
 *
 * Requires Calibre's ebook-convert on PATH (skipped otherwise).
 * Set ABS2K_BASELINE_REF to compare against another git ref.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const h = require("./helpers");

const ROOT = path.resolve(__dirname, "..");
const HAS_CALIBRE = h.hasCommand("ebook-convert");
const skip = HAS_CALIBRE ? false : "Calibre (ebook-convert) not installed";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_e2e_"));
const fx = (n) => path.join(work, n);

function extractBaseline() {
  const ref = process.env.ABS2K_BASELINE_REF || "main";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_baseline_"));
  const tar = execFileSync("git", ["-C", ROOT, "archive", ref, "src"]);
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  return dir;
}

const ASIN = "B08BKGYQXW";
const URL_PRIMARY = (id) => `http://abs.test/api/items/${id}/ebook`;

// Each item gets its own title: different items sharing one would have the
// author added to the file name (kindle-names.test.js covers that).
function bookItem({ id, ext = ".epub", asin = ASIN, title = `Regression Test Book ${id}`, extraFiles = [] }) {
  const primary = { ino: "100", metadata: { ext, filename: `book${ext}` }, ebookFormat: ext.slice(1) };
  return {
    id,
    media: {
      metadata: { title, asin, authors: [{ name: "Test Author" }] },
      ebookFile: primary,
    },
    libraryFiles: [{ ...primary, fileType: "ebook" }, ...extraFiles],
  };
}

/** The parts of a result that must not change between branches. */
function fingerprint(r) {
  const copy = r.copies[0];
  const exth = copy && /\.(azw3|mobi)$/.test(copy.out) ? h.readExth(copy.out) : null;
  return {
    results: r.results.map(({ ok, error }) => ({ ok, error })),
    statuses: r.events.map((e) => e.status),
    errors: r.events.filter((e) => e.error).map((e) => e.error),
    downloads: r.downloads,
    dest: copy && copy.dest,
    asin113: exth && h.exthValue(exth, 113),
    ebok501: exth && h.exthValue(exth, 501),
    title503: exth && h.exthValue(exth, 503),
    exthTypes: exth && exth.map((x) => x.type),
    palmRecords: copy && /\.(azw3|mobi)$/.test(copy.out) ? h.palmRecordCount(copy.out) : null,
    asinCache: r.asinCache,
  };
}

// ── Part 1: regression against the baseline branch ──────────────

test("EPUB/MOBI path is unchanged from the baseline branch", { skip, timeout: 600_000 }, async (t) => {
  h.makeEpub(fx("book.epub"));
  execFileSync("ebook-convert", [fx("book.epub"), fx("book.mobi")], { stdio: "ignore" });
  fs.writeFileSync(fx("junk.bin"), "this is not an ebook");

  const baseline = h.loadApp(extractBaseline());
  const current = h.loadApp(ROOT);
  const winDevice = { name: "Kindle", isMtpWindows: true, documentsPath: null };

  const cases = [
    ["EPUB with ASIN", { item: bookItem({ id: "e1" }), files: { [URL_PRIMARY("e1")]: fx("book.epub") } }],
    ["EPUB without ASIN", { item: bookItem({ id: "e2", asin: null }), files: { [URL_PRIMARY("e2")]: fx("book.epub") } }],
    ["MOBI with ASIN", { item: bookItem({ id: "m1", ext: ".mobi" }), files: { [URL_PRIMARY("m1")]: fx("book.mobi") } }],
    [
      "EPUB with a PDF beside it (no comic)",
      {
        item: bookItem({ id: "e3", extraFiles: [{ ino: "200", metadata: { ext: ".pdf" }, fileType: "ebook" }] }),
        files: { [URL_PRIMARY("e3")]: fx("book.epub") },
      },
    ],
    ["EPUB to a Windows MTP Kindle (ASIN cache)", { item: bookItem({ id: "w1", title: "Win Book" }), files: { [URL_PRIMARY("w1")]: fx("book.epub") }, device: winDevice }],
    ["EPUB to a Kindle that has KOReader, with KOReader mode off", { item: bookItem({ id: "kr0", title: "Kr Off" }), files: { [URL_PRIMARY("kr0")]: fx("book.epub") }, device: { name: "Kindle", koreader: true } }],
    ["Unrecognised file", { item: bookItem({ id: "u1" }), files: { [URL_PRIMARY("u1")]: fx("junk.bin") } }],
    ["Download failure", { item: bookItem({ id: "d1" }), files: {} }],
  ];

  for (const [name, args] of cases) {
    await t.test(name, async () => {
      const before = fingerprint(await baseline.send(args));
      const after = fingerprint(await current.send(args));
      if (name === "Unrecognised file") {
        // Only the wording of the error lists the new formats.
        assert.match(before.errors[0], /^Unsupported ebook format/);
        assert.match(after.errors[0], /^Unsupported ebook format/);
        before.errors = after.errors = [];
      }
      if (!args.item.media.metadata.asin) {
        // Calibre writes a random UUID into EXTH 113 when there's no ASIN.
        const uuid = /^[0-9a-f-]{36}$/;
        for (const fp of [before, after]) if (fp.asin113 !== null) assert.match(fp.asin113, uuid);
        before.asin113 = after.asin113 = "uuid";
      }
      assert.deepEqual(after, before);
      if (args.item.media.metadata.asin && after.results[0].ok) {
        assert.equal(after.asin113, ASIN, "ASIN must be in EXTH 113");
        assert.equal(after.ebok501, "EBOK");
      }
    });
  }

  await t.test("existing settings without comic options behave the same", async () => {
    // Users upgrading have no comic keys in settings.json — covered above,
    // since send() clears them. Also confirm the comic keys don't affect EPUBs.
    const args = { item: bookItem({ id: "e4" }), files: { [URL_PRIMARY("e4")]: fx("book.epub") } };
    const before = fingerprint(await baseline.send(args));
    const after = fingerprint(
      await current.send({ ...args, settings: { comicConverter: "kcc", comicManga: true, comicColor: true, kccPath: "/nope" } }),
    );
    assert.deepEqual(after, before);
  });
});

// ── Part 2: new formats ──────────────────────────────────────────

test("comics and PDFs", { skip, timeout: 600_000 }, async (t) => {
  const app = h.loadApp(ROOT);
  h.makeCbz(fx("comic.cbz"), 4);
  h.makeEpub(fx("comic-as.epub"), "Comic As EPUB");
  h.makePdf(fx("doc.pdf"));
  const HAS_7Z = h.hasCommand("7z");
  if (HAS_7Z) {
    fs.mkdirSync(fx("pages"), { recursive: true });
    for (let i = 1; i <= 3; i++) fs.writeFileSync(fx(`pages/p${i}.png`), h.makePng(600, 900, i));
    execFileSync("7z", ["a", "-bd", "-y", fx("comic.cb7"), fx("pages") + "/*"], { stdio: "ignore" });
  }

  await t.test("CBZ (primary) → AZW3 with ASIN, title and author", async () => {
    const item = bookItem({ id: "c1", ext: ".cbz", title: "My Comic" });
    const r = await app.send({ item, files: { [URL_PRIMARY("c1")]: fx("comic.cbz") } });
    const fp = fingerprint(r);
    assert.deepEqual(fp.results, [{ ok: true, error: undefined }]);
    assert.deepEqual(fp.statuses, ["downloading", "converting", "copying", "done"]);
    assert.equal(fp.dest, "/kindle/documents/My Comic.azw3");
    assert.equal(fp.asin113, ASIN);
    assert.equal(fp.ebok501, "EBOK");
    assert.equal(fp.title503, "My Comic");
    assert.equal(h.exthValue(h.readExth(r.copies[0].out), 100), "Test Author");
  });

  await t.test("CBZ beside a primary EPUB: the comic is sent", async () => {
    const item = bookItem({
      id: "c2",
      title: "Side By Side",
      extraFiles: [{ ino: "555", metadata: { ext: ".cbz" }, fileType: "ebook", isSupplementary: true }],
    });
    const r = await app.send({
      item,
      files: {
        [URL_PRIMARY("c2")]: fx("comic-as.epub"),
        "http://abs.test/api/items/c2/ebook/555": fx("comic.cbz"),
      },
    });
    const fp = fingerprint(r);
    assert.deepEqual(fp.downloads, ["http://abs.test/api/items/c2/ebook/555"]);
    assert.equal(fp.dest, "/kindle/documents/Side By Side.azw3");
    // A comic AZW3 holds the page images; the EPUB one would be tiny text.
    assert.ok(fs.statSync(r.copies[0].out).size > 100_000);
  });

  await t.test("CBZ without ASIN still sends", async () => {
    const item = bookItem({ id: "c3", ext: ".cbz", asin: null, title: "No Asin" });
    const r = await app.send({ item, files: { [URL_PRIMARY("c3")]: fx("comic.cbz") } });
    assert.equal(r.results[0].ok, true);
    assert.notEqual(fingerprint(r).asin113, ASIN);
  });

  await t.test("CB7 → AZW3", { skip: HAS_7Z ? false : "7z not installed" }, async () => {
    const item = bookItem({ id: "c4", ext: ".cb7", title: "Seven" });
    const r = await app.send({ item, files: { [URL_PRIMARY("c4")]: fx("comic.cb7") } });
    assert.equal(r.results[0].ok, true, JSON.stringify(r.events));
    assert.equal(fingerprint(r).dest, "/kindle/documents/Seven.azw3");
  });

  await t.test("PDF is sent unchanged, with no conversion", async () => {
    const item = bookItem({ id: "p1", ext: ".pdf", title: "A Document" });
    const r = await app.send({ item, files: { [URL_PRIMARY("p1")]: fx("doc.pdf") } });
    const fp = fingerprint(r);
    assert.deepEqual(fp.statuses, ["downloading", "copying", "done"]);
    assert.equal(fp.dest, "/kindle/documents/A Document.pdf");
    assert.deepEqual(fs.readFileSync(r.copies[0].out), fs.readFileSync(fx("doc.pdf")));
  });

  // A stand-in for kcc-c2e: writes "<title>.mobi" into the -o folder.
  const fakeKcc = fx("fake-kcc-c2e");
  fs.writeFileSync(
    fakeKcc,
    `#!/usr/bin/env node
const a = process.argv.slice(2);
const out = a[a.indexOf("-o") + 1];
const title = a[a.indexOf("-t") + 1];
require("fs").writeFileSync(require("path").join(out, title + ".mobi"), "KCC:" + a.join(" "));
`,
  );
  fs.chmodSync(fakeKcc, 0o755);
  const failingKcc = fx("failing-kcc-c2e");
  fs.writeFileSync(failingKcc, "#!/bin/sh\necho 'kindlegen not found' >&2\nexit 1\n");
  fs.chmodSync(failingKcc, 0o755);

  await t.test("KCC: MOBI is sent untouched with profile and manga options", async () => {
    const item = bookItem({ id: "k1", ext: ".cbz", title: "Kcc Comic" });
    const r = await app.send({
      item,
      files: { [URL_PRIMARY("k1")]: fx("comic.cbz") },
      settings: { comicConverter: "auto", kccPath: fakeKcc, kccProfile: "KS", comicManga: true },
    });
    assert.equal(r.results[0].ok, true, JSON.stringify(r.events));
    assert.equal(r.copies[0].dest, "/kindle/documents/Kcc Comic.mobi");
    const body = fs.readFileSync(r.copies[0].out, "utf8");
    assert.match(body, /^KCC:-p KS -f MOBI -o \S+ -t Kcc Comic -a Test Author -m \S+\.cbz$/);
  });

  await t.test("KCC failure in Automatic mode falls back to Calibre", async () => {
    const item = bookItem({ id: "k2", ext: ".cbz", title: "Fallback" });
    const r = await app.send({
      item,
      files: { [URL_PRIMARY("k2")]: fx("comic.cbz") },
      settings: { comicConverter: "auto", kccPath: failingKcc },
    });
    assert.equal(r.results[0].ok, true);
    assert.equal(fingerprint(r).dest, "/kindle/documents/Fallback.azw3");
    assert.equal(fingerprint(r).asin113, ASIN);
  });

  await t.test("KCC-only mode reports a clear error when KCC fails or is missing", async () => {
    const item = bookItem({ id: "k3", ext: ".cbz" });
    let r = await app.send({
      item,
      files: { [URL_PRIMARY("k3")]: fx("comic.cbz") },
      settings: { comicConverter: "kcc", kccPath: failingKcc },
    });
    assert.equal(r.results[0].ok, false);
    assert.match(r.events.at(-1).error, /KCC conversion failed: kindlegen not found/);

    r = await app.send({
      item,
      files: { [URL_PRIMARY("k3")]: fx("comic.cbz") },
      settings: { comicConverter: "kcc", kccPath: fx("does-not-exist") },
    });
    assert.equal(r.results[0].ok, false);
    assert.match(r.events.at(-1).error, /Kindle Comic Converter not found/);
  });

  await t.test("Calibre mode ignores an installed KCC", async () => {
    const item = bookItem({ id: "k4", ext: ".cbz", title: "Calibre Only" });
    const r = await app.send({
      item,
      files: { [URL_PRIMARY("k4")]: fx("comic.cbz") },
      settings: { comicConverter: "calibre", kccPath: fakeKcc },
    });
    assert.equal(fingerprint(r).dest, "/kindle/documents/Calibre Only.azw3");
  });

  await t.test("no temp files are left behind", () => {
    const left = fs.readdirSync(os.tmpdir()).filter((n) => /^abs2k_(c\d|k\d|p\d|kcc_)/.test(n));
    assert.deepEqual(left, []);
  });
});

// ── Part 3: KOReader ─────────────────────────────────────────────

test("KOReader gets books in their own format", { timeout: 300_000 }, async (t) => {
  const app = h.loadApp(ROOT);
  const device = { name: "Kindle", koreader: true, koreaderFolder: ["books"] };
  h.makeEpub(fx("kr.epub"));
  h.makeCbz(fx("kr.cbz"), 2);
  h.makePdf(fx("kr.pdf"));
  // Only the marker that detectEbookFormat() looks for.
  fs.writeFileSync(fx("kr.azw3"), Buffer.concat([Buffer.alloc(60), Buffer.from("BOOKMOBI")]));

  for (const [ext, sentAs] of [["epub", "epub"], ["azw3", "azw"], ["cbz", "cbz"], ["pdf", "pdf"]]) {
    await t.test(`${ext} is sent unchanged as .${sentAs}`, async () => {
      const id = `kr_${ext}`;
      const item = bookItem({ id, ext: `.${ext}`, title: `Book ${ext}` });
      const r = await app.send({ item, files: { [URL_PRIMARY(id)]: fx(`kr.${ext}`) }, device });
      assert.deepEqual(r.events.map((e) => e.status), ["downloading", "copying", "done"]);
      assert.equal(path.basename(r.copies[0].dest), `Book ${ext}.${sentAs}`);
      assert.deepEqual(fs.readFileSync(r.copies[0].out), fs.readFileSync(fx(`kr.${ext}`)));
    });
  }

  await t.test("a missing folder stops the send, with the reason", async () => {
    const item = bookItem({ id: "kr_bad" });
    const r = await app.send({ item, files: {}, device: { ...device, folderError: "No such folder" } });
    assert.equal(r.results[0].ok, false);
    assert.equal(r.events.at(-1).error, "No such folder");
    assert.deepEqual(r.downloads, []);
  });

  await t.test("CB7 is converted, and named so KOReader opens it", { skip: skip || (h.hasCommand("7z") ? false : "7z not installed") }, async () => {
    fs.mkdirSync(fx("krpages"), { recursive: true });
    fs.writeFileSync(fx("krpages/p1.png"), h.makePng(600, 900, 1));
    execFileSync("7z", ["a", "-bd", "-y", fx("kr.cb7"), fx("krpages") + "/*"], { stdio: "ignore" });
    const item = bookItem({ id: "kr_cb7", ext: ".cb7", title: "Seven" });
    const r = await app.send({ item, files: { [URL_PRIMARY("kr_cb7")]: fx("kr.cb7") }, device });
    assert.equal(r.results[0].ok, true, JSON.stringify(r.events));
    assert.equal(path.basename(r.copies[0].dest), "Seven.azw");
  });

  await t.test("no temp files are left behind", () => {
    assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => /^abs2k_kr_/.test(n)), []);
  });
});
