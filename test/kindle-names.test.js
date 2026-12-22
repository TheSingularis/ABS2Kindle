"use strict";

/**
 * File names on the Kindle.
 *
 * Part 1 — regression: every name that was right before stays the same as on
 * the baseline branch (default: main). Set ABS2K_BASELINE_REF to change it.
 *
 * Part 2 — a different book that already has the name isn't overwritten.
 *
 * Most cases send PDFs, which skip conversion, so they need no Calibre.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const h = require("./helpers");

const ROOT = path.resolve(__dirname, "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_names_"));
const pdf = h.makePdf(path.join(work, "doc.pdf"));

function extractBaseline() {
  const ref = process.env.ABS2K_BASELINE_REF || "main";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_baseline_"));
  const tar = execFileSync("git", ["-C", ROOT, "archive", ref, "src"]);
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  return dir;
}

const book = (id, title, author = "Some Author", asin = null) => ({
  id,
  media: {
    metadata: { title, asin, authorName: author },
    ebookFile: { ino: "1", metadata: { ext: ".pdf" }, ebookFormat: "pdf" },
  },
  libraryFiles: [],
});
const filesFor = (items, src = pdf) =>
  Object.fromEntries(items.map((i) => [`http://abs.test/api/items/${i.id}/ebook`, src]));
const newKindle = () => fs.mkdtempSync(path.join(work, "documents_"));
const sendTo = (app, documentsPath, items, extra = {}) =>
  app.send({ items, files: filesFor(items), documentsPath, ...extra });
const names = (r) => r.copies.map((c) => path.basename(c.dest));

// ── Part 1: regression against the baseline branch ──────────────

const TITLES = [
  "Selected Poems",
  "The $100 Startup",
  'A/B\\C: "What?" <Now> | *Then*',
  "Ends with a dot.",
  "  padded  ",
  "Ünïcödé — 日本語 's",
  "Long ".repeat(40),
  "x".repeat(80) + " tail",
  "CASE and case",
];

test("file names are unchanged from the baseline branch", async (t) => {
  const baseline = h.loadApp(extractBaseline());
  const current = h.loadApp(ROOT);
  const items = TITLES.map((title, i) => book(`n${i}`, title, i % 2 ? "Some Author" : ""));
  const devices = {
    "mounted folder": {},
    "KDE": { device: { name: "Kindle", storageName: "Internal Storage", via: "kmtpd", kioDocumentsUri: "mtp:/Kindle/Internal Storage/documents" } },
    "Windows MTP": { device: { name: "Kindle", deviceName: "Kindle", storageName: "Internal Storage", isMtpWindows: true, documentsPath: null } },
  };
  for (const [name, extra] of Object.entries(devices)) {
    await t.test(name, async () => {
      const [a, b] = [newKindle(), newKindle()];
      const before = names(await sendTo(baseline, a, items, extra)).sort();
      const after = names(await sendTo(current, b, items, extra)).sort();
      assert.equal(after.length, TITLES.length);
      assert.deepEqual(after, before);
      // Sending the same books again overwrites them, as before.
      const again = names(await sendTo(current, b, items, extra)).sort();
      assert.deepEqual(again, before);
      assert.deepEqual(fs.readdirSync(b).sort(), before);
    });
  }
  await t.test("a book with no title uses its item id", async () => {
    const item = book("untitled", undefined);
    assert.deepEqual(names(await sendTo(current, newKindle(), [item])), ["untitled.pdf"]);
  });
});
