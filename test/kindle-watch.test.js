"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  createKindleWatcher,
  linuxPresence,
  windowsPresence,
} = require("../src/lib/kindle-watch");
const { createKindleActivity, flushToDrive } = require("../src/lib/kindle-activity");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KINDLE = { name: "Kindle", documentsPath: "/k/documents" };

const watchers = [];
test.afterEach(() => watchers.splice(0).forEach((w) => w.stop()));

/** A watcher with fast timers whose inputs the test controls. */
function setup({ scanDelays = [5, 5, 5, 5, 5], slowScanMs = 1000 } = {}) {
  const t = { presence: "", found: [], busy: false, scans: [], reports: [] };
  t.watcher = createKindleWatcher({
    getPresence: async () => t.presence,
    detect: async (opts) => {
      t.scans.push(opts);
      return t.found;
    },
    onDevices: (d) => t.reports.push(d),
    isBusy: () => t.busy,
    scanDelays,
    slowScanMs,
    busyRetryMs: 5,
  });
  watchers.push(t.watcher);
  return t;
}

// ── Watcher ──────────────────────────────────────────────────

test("watcher: plugging in scans once and reports the Kindle", async () => {
  const t = setup();
  await t.watcher.check();
  t.presence = "usb:1-1:4";
  t.found = [KINDLE];
  await t.watcher.check();
  await t.watcher.check();
  await wait(50);
  assert.deepStrictEqual(t.reports, [[KINDLE]]);
  assert.strictEqual(t.scans.length, 1);
});

test("watcher: no scans while nothing changes", async () => {
  const t = setup();
  t.presence = "usb:1-1:4";
  t.watcher.noteDetected([KINDLE]);
  for (let i = 0; i < 5; i++) await t.watcher.check();
  await wait(30);
  assert.strictEqual(t.scans.length, 0);
  assert.deepStrictEqual(t.reports, []);
});

test("watcher: removal is reported without a scan", async () => {
  const t = setup();
  t.presence = "usb:1-1:4";
  t.watcher.noteDetected([KINDLE]);
  await t.watcher.check();
  t.presence = "";
  await t.watcher.check();
  assert.deepStrictEqual(t.reports, [[]]);
  assert.strictEqual(t.scans.length, 0);
});

test("watcher: keeps trying for a locked Kindle, then slows down", async () => {
  const t = setup();
  await t.watcher.check();
  t.presence = "usb:1-1:4";
  await t.watcher.check();
  await wait(100);
  assert.strictEqual(t.scans.length, 5);
  // Only later scans may mount the Kindle themselves.
  assert.deepStrictEqual(
    t.scans.map((s) => s.mount),
    [false, false, false, true, true],
  );
  assert.deepStrictEqual(t.reports, []);
});

test("watcher: a Kindle that only answers much later is still found", async () => {
  const t = setup({ scanDelays: [1, 1, 1, 1], slowScanMs: 10 });
  await t.watcher.check();
  t.presence = "usb:1-1:4";
  await t.watcher.check();
  await wait(80);
  assert.ok(t.scans.length > 4);
  assert.ok(t.scans.slice(4).every((s) => s.mount === false));
  t.found = [KINDLE];
  await wait(40);
  assert.deepStrictEqual(t.reports, [[KINDLE]]);
  const scans = t.scans.length;
  await wait(40);
  assert.strictEqual(t.scans.length, scans);
});

test("watcher: app started with a locked Kindle finds it once unlocked", async () => {
  const t = setup();
  t.presence = "usb:1-1:4";
  await t.watcher.check();
  t.watcher.noteDetected([]);
  await wait(12);
  t.found = [KINDLE];
  await wait(40);
  assert.deepStrictEqual(t.reports, [[KINDLE]]);
});

test("watcher: nothing is scanned or reported during a send", async () => {
  const t = setup();
  t.presence = "usb:1-1:4";
  t.watcher.noteDetected([KINDLE]);
  await t.watcher.check();
  t.busy = true;
  t.presence = "usb:1-1:4\nusb:1-2:5";
  await t.watcher.check();
  await wait(30);
  t.presence = "";
  await t.watcher.check();
  assert.strictEqual(t.scans.length, 0);
  assert.deepStrictEqual(t.reports, []);
  t.busy = false;
  await t.watcher.check();
  assert.deepStrictEqual(t.reports, [[]]);
});

test("watcher: an ejected Kindle that is still plugged in is left alone", async () => {
  const t = setup();
  t.presence = "gvfs:mtp:host=Kindle\nusb:1-1:4";
  t.watcher.noteDetected([KINDLE]);
  await t.watcher.check();
  t.presence = "usb:1-1:4";
  await t.watcher.check();
  await wait(60);
  assert.deepStrictEqual(t.reports, [[]]);
  assert.strictEqual(t.scans.length, 1);
});

test("watcher: a change it can't identify leads to one scan", async () => {
  const t = setup();
  t.presence = null;
  await t.watcher.check();
  await wait(20);
  assert.strictEqual(t.scans.length, 0);
  await t.watcher.check();
  await wait(40);
  assert.strictEqual(t.scans.length, 1);
});

// ── Linux presence ───────────────────────────────────────────

test("linuxPresence: finds Amazon USB devices and Kindle mounts only", {
  skip: process.platform !== "linux" && "needs Linux",
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_watch_"));
  const usbDir = path.join(root, "usb");
  const mountDir = path.join(root, "media");
  const gvfsDir = path.join(root, "gvfs");
  const addUsb = (name, vendor, devnum) => {
    fs.mkdirSync(path.join(usbDir, name), { recursive: true });
    if (vendor) fs.writeFileSync(path.join(usbDir, name, "idVendor"), `${vendor}\n`);
    fs.writeFileSync(path.join(usbDir, name, "devnum"), `${devnum}\n`);
  };
  const look = () => linuxPresence({ usbDir, gvfsDir, mountDirs: [mountDir] });

  assert.strictEqual(look(), "");
  addUsb("1-1", "046d", 2);
  addUsb("1-1:1.0", null, 2);
  fs.mkdirSync(path.join(mountDir, "USB STICK"), { recursive: true });
  assert.strictEqual(look(), "");
  addUsb("1-2", "1949", 7);
  assert.strictEqual(look(), "usb:1-2:7");
  addUsb("1-2", "1949", 8);
  assert.strictEqual(look(), "usb:1-2:8");
  fs.mkdirSync(path.join(mountDir, "Kindle"));
  assert.match(look(), /^mount:.*\/Kindle\nusb:1-2:8$/);
  fs.rmSync(root, { recursive: true });
});

test(
  "windowsPresence: the Plug and Play query works, with no Kindle connected",
  { skip: process.platform !== "win32" && "needs Windows" },
  async () => assert.strictEqual(await windowsPresence(), ""),
);

// ── Activity ─────────────────────────────────────────────────

test("activity: operations run one at a time, and a failure doesn't stop the next", async () => {
  const activity = createKindleActivity({ idleDelayMs: 5 });
  const log = [];
  const op = (name, fail) => async () => {
    log.push(`${name} start`);
    await wait(5);
    log.push(`${name} end`);
    if (fail) throw new Error(name);
    return name;
  };
  const results = await Promise.allSettled([
    activity.run("reading", op("a")),
    activity.run("sending", op("b", true)),
    activity.run("reading", op("c")),
  ]);
  assert.deepStrictEqual(log, ["a start", "a end", "b start", "b end", "c start", "c end"]);
  assert.deepStrictEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
});

test("activity: busy at once, idle only after a quiet spell", async () => {
  const states = [];
  const activity = createKindleActivity({
    onChange: (s) => states.push(s.kind),
    idleDelayMs: 30,
  });
  const first = activity.run("reading", () => wait(5));
  assert.deepStrictEqual(activity.getState(), { busy: true, kind: "reading" });
  await first;
  await wait(5);
  assert.strictEqual(activity.getState().busy, true);
  await activity.run("reading", () => wait(5));
  await wait(60);
  assert.deepStrictEqual(states, ["reading", null]);
});

test("activity: a send outranks a background read", async () => {
  const states = [];
  const activity = createKindleActivity({
    onChange: (s) => states.push(s.kind),
    idleDelayMs: 1,
  });
  await activity.track("sending", async () => {
    await activity.run("reading", () => wait(5));
  });
  await wait(20);
  assert.deepStrictEqual(states, ["sending", null]);
});

test("flushToDrive: flushes a real file and never throws", async () => {
  const file = path.join(os.tmpdir(), `abs2k_flush_${process.pid}`);
  fs.writeFileSync(file, "book");
  assert.strictEqual(await flushToDrive(file), true);
  assert.strictEqual(fs.readFileSync(file, "utf8"), "book");
  fs.unlinkSync(file);
  assert.strictEqual(await flushToDrive("/no/such/file"), false);
});
