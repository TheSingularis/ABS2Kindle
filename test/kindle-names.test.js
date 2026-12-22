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

// ── Part 2: a different book with the same title ─────────────────

const plath = book("p1", "Selected Poems", "Sylvia Plath");
const frost = book("f1", "Selected Poems", "Robert Frost");

test("two books with the same title are both kept", async (t) => {
  for (const [name, device] of [
    ["mounted folder", null],
    ["KDE", { name: "Kindle", storageName: "S", via: "kmtpd", kioDocumentsUri: "mtp:/Kindle/S/documents" }],
    ["Windows MTP", { name: "Kindle", deviceName: "Kindle", storageName: "S", isMtpWindows: true, documentsPath: null }],
  ]) {
    await t.test(name, async () => {
      const app = h.loadApp(ROOT);
      const dir = newKindle();
      const r = await sendTo(app, dir, [plath, frost], { device });
      assert.deepEqual(r.results.map((x) => x.ok), [true, true]);
      const both = names(r);
      assert.equal(both[0], "Selected Poems.pdf");
      assert.match(both[1], /^Selected Poems - (Sylvia Plath|Robert Frost)\.pdf$/);
      // Each goes back to its own file next time, whichever is sent first.
      const own = Object.fromEntries(r.copies.map((c, i) => [i, path.basename(c.dest)]));
      const second = both[1].includes("Frost") ? frost : plath;
      const first = second === frost ? plath : frost;
      assert.deepEqual(names(await sendTo(app, dir, [second], { device })), [own[1]]);
      assert.deepEqual(names(await sendTo(app, dir, [first], { device })), [own[0]]);
      assert.equal(fs.readdirSync(dir).length, 2);
    });
  }
});

test("the names are remembered after a restart", async () => {
  const dir = newKindle();
  const app = h.loadApp(ROOT);
  await sendTo(app, dir, [plath]);
  const restarted = h.loadApp(ROOT, { userData: app.userData });
  assert.deepEqual(names(await sendTo(restarted, dir, [frost])), ["Selected Poems - Robert Frost.pdf"]);
});

test("a failed copy doesn't reserve the name", async () => {
  const app = h.loadApp(ROOT);
  const dir = newKindle();
  await sendTo(app, dir, [plath], { onCopy: () => { throw new Error("unplugged"); } });
  assert.deepEqual(names(await sendTo(app, dir, [frost])), ["Selected Poems.pdf"]);
});

test("removing the first book keeps the second one's name", async () => {
  const app = h.loadApp(ROOT);
  const dir = newKindle();
  const device = { name: "Kindle", documentsPath: dir };
  await sendTo(app, dir, [plath], { device });
  await sendTo(app, dir, [frost], { device });
  assert.deepEqual(await app.handlers["delete-kindle-book"]({}, { device, filename: "Selected Poems.pdf" }), { ok: true });
  assert.deepEqual(names(await sendTo(app, dir, [frost], { device })), ["Selected Poems - Robert Frost.pdf"]);
  assert.deepEqual(names(await sendTo(app, dir, [plath], { device })), ["Selected Poems.pdf"]);
  const listed = await app.handlers["list-kindle-books"]({}, { device });
  assert.deepEqual(
    listed.files.map((f) => [f.filename, f.itemId]).sort(),
    [["Selected Poems - Robert Frost.pdf", "f1"], ["Selected Poems.pdf", "p1"]],
  );
});

test("a file the app has no record of is overwritten, as before", async () => {
  const dir = newKindle();
  fs.writeFileSync(path.join(dir, "Selected Poems.pdf"), "from an older version");
  assert.deepEqual(names(await sendTo(h.loadApp(ROOT), dir, [plath])), ["Selected Poems.pdf"]);
});

test("choosing a name", async (t) => {
  const { createKindleNames, buildStem } = require("../src/lib/kindle-names");
  const device = { name: "Kindle", storageName: "S", documentsPath: "mtp:/x", via: "kmtpd" };
  const base = { device, documentsPath: "mtp:/x", title: "T", author: "A. Uthor", ext: "azw3" };
  const fresh = () => createKindleNames({ recordPath: path.join(fs.mkdtempSync(path.join(work, "rec_")), "r.json") });
  const [X, Y] = ["B000000001", "B000000002"];

  await t.test("unrecorded files are told apart by ASIN", () => {
    const names = fresh();
    names.noteListing(device, [{ filename: "T.azw3", asin: X }]);
    assert.equal(names.choose({ ...base, itemId: "1", asin: X }), "T.azw3");
    assert.equal(names.choose({ ...base, itemId: "1", asin: Y }), "T - A. Uthor.azw3");
    assert.equal(names.choose({ ...base, itemId: "1", asin: null }), "T.azw3");
  });
  await t.test("Calibre's random id is not an ASIN", () => {
    const names = fresh();
    names.noteListing(device, [{ filename: "T.azw3", asin: "12345678-1234-1234-1234-123456789abc" }]);
    assert.equal(names.choose({ ...base, itemId: "1", asin: X }), "T.azw3");
  });
  await t.test("a corrected ASIN still overwrites the same item", () => {
    const names = fresh();
    names.noteSent({ ...base, filename: "T.azw3", itemId: "1", asin: X });
    assert.equal(names.choose({ ...base, itemId: "1", asin: Y }), "T.azw3");
  });
  await t.test("case and extension", () => {
    const names = fresh();
    names.noteSent({ ...base, filename: "t.azw3", itemId: "1", asin: null });
    assert.equal(names.choose({ ...base, itemId: "2" }), "T - A. Uthor.azw3");
    assert.equal(names.choose({ ...base, itemId: "2", ext: "pdf" }), "T.pdf");
  });
  await t.test("another Kindle is separate", () => {
    const names = fresh();
    names.noteSent({ ...base, filename: "T.azw3", itemId: "1", asin: null });
    assert.equal(names.choose({ ...base, device: { ...device, name: "Other" }, itemId: "2" }), "T.azw3");
  });
  await t.test("a third book, long names and no author", () => {
    const names = fresh();
    const long = { ...base, title: "L".repeat(200), author: "" };
    const got = ["1", "2", "3"].map((itemId) => {
      const filename = names.choose({ ...long, itemId });
      names.noteSent({ ...long, filename, itemId, asin: null });
      return filename;
    });
    assert.deepEqual(got, ["L".repeat(80), "L".repeat(76) + " (2)", "L".repeat(76) + " (3)"].map((s) => s + ".azw3"));
    assert.equal(buildStem("T", "A", 2), "T - A (2)");
    assert.equal(buildStem("L".repeat(200), "N/me ".repeat(20), 1).length, 80);
  });
});
