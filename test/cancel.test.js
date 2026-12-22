"use strict";

/**
 * Cancelling a send: stopping the converters, and the real "send-to-kindle"
 * handler with "cancel-send" pressed at each stage.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const h = require("./helpers");
const { CANCELLED_ERROR } = require("../src/lib/cancel");
const { convertComic } = require("../src/lib/comic");

const ROOT = path.resolve(__dirname, "..");
const HAS_CALIBRE = h.hasCommand("ebook-convert");
const skip = HAS_CALIBRE ? false : "Calibre (ebook-convert) not installed";
const skipPosix = process.platform === "win32" ? "uses a shell script" : false;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_cancel_"));
const fx = (n) => path.join(work, n);
const cancelled = { message: CANCELLED_ERROR };
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

async function waitFor(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

/** A stand-in for kcc-c2e that says it has started, then never finishes. */
function makeStuckConverter(name) {
  const pidFile = fx(`${name}.pid`);
  fs.writeFileSync(fx(name), `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 60\n`);
  fs.chmodSync(fx(name), 0o755);
  const pid = () => Number(fs.readFileSync(pidFile, "utf8"));
  return {
    path: fx(name),
    started: () => fs.existsSync(pidFile) && pid() > 0,
    running: () => {
      try {
        process.kill(pid(), 0);
        return true;
      } catch (_) {
        return false;
      }
    },
  };
}

// ── Converters ───────────────────────────────────────────────

test("cancelling KCC stops it and doesn't fall back to Calibre", { skip: skipPosix }, async () => {
  const kcc = makeStuckConverter("stuck-kcc");
  const ac = new AbortController();
  const tmpDir = fs.mkdtempSync(fx("kcc_"));
  h.makeCbz(fx("kcc.cbz"));
  const conversion = convertComic({
    srcPath: fx("kcc.cbz"),
    tmpDir,
    itemId: "x",
    ebookConvert: "/must/not/run",
    settings: { comicConverter: "auto", kccPath: kcc.path },
    signal: ac.signal,
  });
  await waitFor(kcc.started, "KCC to start");
  ac.abort();
  await assert.rejects(conversion, cancelled);
  assert.equal(kcc.running(), false);
  assert.deepEqual(fs.readdirSync(tmpDir), []);
});

test("cancelling a Calibre comic stops its page workers and clears its files", { skip: skip || skipPosix }, async () => {
  const ac = new AbortController();
  const tmpDir = fs.mkdtempSync(fx("calibre_"));
  h.makeCbz(fx("long.cbz"), 300);
  const conversion = convertComic({
    srcPath: fx("long.cbz"),
    tmpDir,
    itemId: "x",
    ebookConvert: "ebook-convert",
    settings: { comicConverter: "calibre" },
    signal: ac.signal,
  });
  // Workers inherit CALIBRE_TEMP_DIR, which tells ours apart from any others.
  const ours = () => {
    try {
      return execFileSync("pgrep", ["-f", "calibre-parallel|ebook-convert"], { encoding: "utf8" })
        .trim()
        .split("\n")
        .filter((pid) => {
          try {
            return fs.readFileSync(`/proc/${pid}/environ`, "utf8").includes(tmpDir);
          } catch (_) {
            return false;
          }
        }).length;
    } catch (_) {
      return 0;
    }
  };
  await waitFor(() => ours() > 1, "Calibre's page workers");
  ac.abort();
  await assert.rejects(conversion, cancelled);
  await waitFor(() => ours() === 0, "the page workers to stop");
  assert.deepEqual(fs.readdirSync(tmpDir), []);
});

// ── The whole send ───────────────────────────────────────────

const pdfItem = (id) => ({
  id,
  media: {
    metadata: { title: `Book ${id}`, asin: null, authors: [{ name: "A" }] },
    ebookFile: { ino: "1", metadata: { ext: ".pdf" }, ebookFormat: "pdf" },
  },
  libraryFiles: [],
});
const urlOf = (id) => `http://abs.test/api/items/${id}/ebook`;
const outcome = (r) =>
  Object.fromEntries(r.results.map((x) => [x.itemId, x.ok ? "sent" : x.error]));
const tmpLeft = () => fs.readdirSync(os.tmpdir()).filter((n) => /^abs2k_cx\d/.test(n));

test("cancelling during a copy finishes that book and sends no more", async () => {
  const app = h.loadApp(ROOT);
  h.makePdf(fx("doc.pdf"));
  const ids = ["cx1", "cx2", "cx3", "cx4", "cx5"];
  const files = Object.fromEntries(ids.map((id) => [urlOf(id), fx("doc.pdf")]));
  const items = ids.map(pdfItem);

  const r = await app.send({
    items,
    files,
    onCopy: async () => {
      await app.handlers["cancel-send"]();
      await new Promise((r) => setTimeout(r, 50));
    },
  });
  assert.equal(r.copies.length, 1);
  assert.deepEqual(fs.readFileSync(r.copies[0].out), fs.readFileSync(fx("doc.pdf")));
  const results = outcome(r);
  const sent = ids.filter((id) => results[id] === "sent");
  assert.equal(sent.length, 1);
  assert.equal(r.results.length, 5);
  for (const id of ids) if (id !== sent[0]) assert.equal(results[id], "cancelled");
  // Each book ends exactly once, and books not yet started never download.
  for (const id of ids) {
    const last = r.events.filter((e) => e.itemId === id).map((e) => e.status);
    assert.equal(last.at(-1), id === sent[0] ? "done" : "cancelled");
  }
  assert.ok(r.downloads.length <= 4, `${r.downloads.length} downloads`);
  assert.deepEqual(tmpLeft(), []);

  // The next send, such as Retry failed, isn't affected by the last cancel.
  const again = await app.send({ items: [items[4]], files });
  assert.deepEqual(outcome(again), { cx5: "sent" });
});

test("cancelling during a download stops it and copies nothing", async () => {
  const app = h.loadApp(ROOT);
  let started = false;
  const send = app.send({
    item: pdfItem("cx7"),
    files: {},
    onDownload: ({ signal }) =>
      new Promise((_, reject) => {
        started = true;
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
  });
  await waitFor(() => started, "the download to start");
  await app.handlers["cancel-send"]();
  const r = await send;
  assert.deepEqual(outcome(r), { cx7: "cancelled" });
  assert.equal(r.copies.length, 0);
});

test("cancelling during a conversion copies nothing", { skip: skipPosix }, async () => {
  const app = h.loadApp(ROOT);
  const kcc = makeStuckConverter("stuck-kcc-send");
  h.makeCbz(fx("send.cbz"));
  const item = pdfItem("cx9");
  item.media.ebookFile = { ino: "1", metadata: { ext: ".cbz" }, ebookFormat: "cbz" };
  const send = app.send({
    item,
    files: { [urlOf("cx9")]: fx("send.cbz") },
    settings: { comicConverter: "kcc", kccPath: kcc.path },
  });
  await waitFor(kcc.started, "the conversion to start");
  await app.handlers["cancel-send"]();
  const r = await send;
  assert.deepEqual(outcome(r), { cx9: "cancelled" });
  assert.equal(r.copies.length, 0);
  assert.equal(kcc.running(), false);
  assert.deepEqual(tmpLeft(), []);
});

test("cancelling when nothing is being sent does nothing", async () => {
  const app = h.loadApp(ROOT);
  await app.handlers["cancel-send"]();
  const r = await app.send({ item: pdfItem("cx8"), files: { [urlOf("cx8")]: h.makePdf(fx("d2.pdf")) } });
  assert.deepEqual(outcome(r), { cx8: "sent" });
});
