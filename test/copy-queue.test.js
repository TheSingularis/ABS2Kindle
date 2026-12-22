"use strict";

/** The copy queue, and copyToKindle()'s errors on Linux. No Calibre needed. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const h = require("./helpers");
const { copyToKindle, DOLPHIN_BLOCKING_ERROR } = require("../src/lib/kindle-transfer");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_queue_"));
const pdf = h.makePdf(path.join(work, "doc.pdf"));
const app = h.loadApp(path.resolve(__dirname, ".."));

const items = ["One", "Two", "Three", "Four", "Five"].map((title, i) => ({
  id: `q${i}`,
  media: { metadata: { title }, ebookFile: { ino: "1", metadata: { ext: ".pdf" }, ebookFormat: "pdf" } },
  libraryFiles: [],
}));
const files = Object.fromEntries(items.map((i) => [`http://abs.test/api/items/${i.id}/ebook`, pdf]));

/** Send all items, failing the first copy with `message`. */
async function sendFailingFirst(message) {
  const attempts = [];
  let running = 0;
  const r = await app.send({
    items,
    files,
    onCopy: async (name) => {
      assert.equal(++running, 1, "only one copy may run at a time");
      attempts.push(name);
      await new Promise((done) => setTimeout(done, 5));
      running--;
      if (attempts.length === 1) throw new Error(message);
    },
  });
  return { ...r, attempts, sent: r.results.filter((x) => x.ok), failed: r.results.filter((x) => !x.ok) };
}

test("one failed copy doesn't stop the books after it", async () => {
  const r = await sendFailingFirst("cable wobble");
  assert.equal(r.attempts.length, 5);
  assert.equal(r.sent.length, 4);
  assert.equal(r.failed.length, 1);
  assert.deepEqual(r.events.filter((e) => e.error).map((e) => e.error), ["cable wobble"]);
});

test("a busy device still stops the books after it", async () => {
  const r = await sendFailingFirst(DOLPHIN_BLOCKING_ERROR);
  assert.equal(r.attempts.length, 1);
  assert.equal(r.failed.length, 5);
  assert.equal(r.failed.filter((x) => x.error === "dolphin-blocking").length, 1);
});

test("no temp files are left behind", () => {
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => /^abs2k_q\d/.test(n)), []);
});

test("both Linux copy methods failing is reported as a busy device", { skip: process.platform !== "linux" }, async () => {
  await assert.rejects(copyToKindle(pdf, path.join(work, "no-such-folder", "a.pdf"), null), {
    message: DOLPHIN_BLOCKING_ERROR,
  });
});

test("a full Kindle is reported as full, not busy", { skip: process.platform !== "linux" }, async (t) => {
  t.mock.method(fs, "copyFileSync", () => {
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  });
  await assert.rejects(copyToKindle(pdf, path.join(work, "a.pdf"), null), /enough free space/);
});
