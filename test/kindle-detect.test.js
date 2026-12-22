"use strict";

/**
 * Kindle detection and the KDE file commands.
 *
 * KDE and jmtpfs run against stand-in commands placed first on PATH. The
 * Windows scan runs as real PowerShell against a pretend Shell.Application, and
 * is skipped when PowerShell isn't installed.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const h = require("./helpers");
const { kioJoin } = require("../src/lib/kio");
const {
  identifyDevice,
  keepKindles,
  vendorIdFromUdi,
  vendorIdFromBusAddress,
} = require("../src/lib/kindle-identify");
const {
  findKmtpdDevices,
  findJmtpfsDevices,
  identifyGvfsMount,
  parseWindowsScan,
  WINDOWS_SCAN_SCRIPT,
} = require("../src/lib/kindle-detect");
const { copyToKindle } = require("../src/lib/kindle-transfer");
const { removeHiddenMenuEntry } = require("../src/lib/linux-menu-cleanup");

const ROOT = path.resolve(__dirname, "..");
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `abs2k_${name}_`));
const linuxOnly = process.platform === "linux" ? false : "Linux only";

/** Put stand-in commands first on PATH for one test. */
function fakeCommands(t, commands) {
  const dir = tmp("bin");
  const log = path.join(dir, "calls.log");
  for (const [name, body] of Object.entries(commands)) {
    fs.writeFileSync(
      path.join(dir, name),
      `#!${process.execPath}
const args = process.argv.slice(2);
require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(name)}, ...args]) + "\\n");
${body}
`,
      { mode: 0o755 },
    );
  }
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath}`;
  t.after(() => (process.env.PATH = oldPath));
  return (name) =>
    fs.existsSync(log)
      ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c[0] === name).map((c) => c.slice(1))
      : [];
}

/** dbus-send and kioclient5 for a KDE desktop with these MTP devices. */
function fakeKde(t, devices) {
  const folders = {};
  for (const d of devices) {
    for (const [storage, tree] of Object.entries(d.storages)) {
      const base = `mtp:/${d.name || "Kindle"}/${storage}`;
      folders[base] = Object.keys(tree);
      for (const [folder, files] of Object.entries(tree)) folders[`${base}/${folder}`] = files;
    }
  }
  return fakeCommands(t, {
    "dbus-send": `
const devices = ${JSON.stringify(devices.map((d) => ({ name: d.name, udi: d.udi || "", storages: Object.keys(d.storages) })))};
const [obj, method] = args.slice(3);
const paths = (list) => console.log("method return\\n   array [\\n" + list.map((p) => '      object path "' + p + '"').join("\\n") + "\\n   ]");
const props = (o) => console.log("   array [\\n" + Object.entries(o).map(([k, v]) => '      dict entry(\\n         string "' + k + '"\\n         variant             string "' + v + '"\\n      )').join("\\n") + "\\n   ]");
const [, dev, sto] = obj.match(/device(\\d+)(?:\\/storage(\\d+))?/) || [];
if (method.endsWith("listDevices")) paths(devices.map((_, i) => "/modules/kmtpd/device" + i));
else if (method.endsWith("listStorages")) paths(devices[dev].storages.map((_, i) => "/modules/kmtpd/device" + dev + "/storage" + i));
else if (args[5] === "string:org.kde.kmtp.Device") props({ udi: devices[dev].udi, friendlyName: devices[dev].name });
else if (args[5] === "string:org.kde.kmtp.Storage") props({ description: devices[dev].storages[sto] });
else process.exit(1);`,
    kioclient5: `
const folders = ${JSON.stringify(folders)};
const [, verb, url] = args;
if (verb === "ls") {
  if (!folders[url]) process.exit(1);
  console.log(folders[url].join("\\n") + "\\n");
}`,
  });
}

const KINDLE = { documents: ["A.azw3", "B.pdf", "A.sdr"], system: [], fonts: [] };
const PHONE = { documents: ["cv.pdf"], Android: [], DCIM: [] };

// ── Telling a Kindle from a phone ────────────────────────────

test("identifyDevice only rules out a device that shows it isn't a Kindle", () => {
  assert.equal(identifyDevice({ name: "Jo's Kindle" }), "kindle");
  assert.equal(identifyDevice({ name: "Kindle Fire", rootFolders: ["Android"] }), "kindle");
  assert.equal(identifyDevice({ name: "Bookworm", vendorId: "1949" }), "kindle");
  assert.equal(identifyDevice({ name: "Bookworm", vendorId: "0x1949" }), "kindle");
  assert.equal(identifyDevice({ name: "Pixel 9", vendorId: "18d1" }), "other");
  assert.equal(identifyDevice({ name: "Pixel 9", rootFolders: ["Android", "documents"] }), "other");
  assert.equal(identifyDevice({ rootFolders: ["documents", "system"] }), "kindle");
  assert.equal(identifyDevice({ rootFolders: ["documents"] }), "unknown");
  assert.equal(identifyDevice({}), "unknown");
});

test("certain Kindles come before unknown devices", () => {
  const list = [
    { identity: "unknown", device: "a" },
    { identity: "other", device: "b" },
    { identity: "kindle", device: "c" },
  ];
  assert.deepEqual(keepKindles(list), ["c", "a"]);
});

test("the USB vendor is read from sysfs", () => {
  const root = tmp("sysfs");
  const dev = "sys/devices/pci0000:00/usb1/1-4";
  fs.mkdirSync(path.join(root, dev), { recursive: true });
  fs.mkdirSync(path.join(root, "sys/bus/usb/devices"), { recursive: true });
  fs.writeFileSync(path.join(root, dev, "idVendor"), "1949\n");
  fs.writeFileSync(path.join(root, dev, "busnum"), "1\n");
  fs.writeFileSync(path.join(root, dev, "devnum"), "5\n");
  fs.symlinkSync(path.join(root, dev), path.join(root, "sys/bus/usb/devices/1-4"));

  assert.equal(vendorIdFromUdi(`/org/kde/solid/udev/${dev}`, root), "1949");
  assert.equal(vendorIdFromUdi("/org/kde/solid/udev/sys/devices/gone", root), null);
  assert.equal(vendorIdFromUdi(null, root), null);
  assert.equal(vendorIdFromBusAddress("001", "005", root), "1949");
  assert.equal(vendorIdFromBusAddress("001", "006", root), null);
});

test("GNOME mounts: Kindles stay, phones go", () => {
  assert.equal(identifyGvfsMount("Amazon_Amazon_Kindle_G000AB1234567890", []), "kindle");
  assert.equal(identifyGvfsMount("Lab126_Kindle_G000", ["documents"]), "kindle");
  assert.equal(identifyGvfsMount("Google_Pixel_9_1A2B", ["Android", "documents"]), "other");
  assert.equal(identifyGvfsMount("[usb:250,250]", ["documents"]), "unknown");
});

// ── KDE ──────────────────────────────────────────────────────

test("KDE: a phone connected first isn't offered, the Kindle is", { skip: linuxOnly }, async (t) => {
  fakeKde(t, [
    { name: "Pixel 9", storages: { "Internal shared storage": PHONE, "SD card": { documents: [] } } },
    { name: "Kindle", storages: { "Internal Storage": KINDLE } },
  ]);
  assert.deepEqual(await findKmtpdDevices(), [
    {
      name: "Kindle",
      storageName: "Internal Storage",
      documentsPath: "mtp:/Kindle/Internal Storage/documents",
      kioDocumentsUri: "mtp:/Kindle/Internal Storage/documents",
      bookCount: 2,
      via: "kmtpd",
    },
  ]);
});

test("KDE: a renamed Kindle is found, whatever is in its name", { skip: linuxOnly }, async (t) => {
  fakeKde(t, [{ name: 'Jo "$(touch x)" reader', storages: { "Internal Storage": KINDLE } }]);
  const [device] = await findKmtpdDevices();
  assert.equal(device.name, 'Jo "$(touch x)" reader');
  assert.equal(device.bookCount, 2);
});

test("KDE: a device with no telling signs is still offered, after the Kindle", { skip: linuxOnly }, async (t) => {
  fakeKde(t, [
    { name: "Reader", storages: { Main: { documents: [] } } },
    { name: "Kindle", storages: { "Internal Storage": KINDLE } },
  ]);
  assert.deepEqual((await findKmtpdDevices()).map((d) => d.name), ["Kindle", "Reader"]);
});

test("names are escaped for kioclient5 only where it would misread them", () => {
  const docs = "mtp:/Kindle/Internal Storage/documents";
  assert.equal(kioJoin(docs, "The $100 Startup.azw3"), `${docs}/The $100 Startup.azw3`);
  assert.equal(kioJoin(docs, "#1 Best? 50%41.azw3"), `${docs}/%231 Best%3F 50%2541.azw3`);
  assert.equal(kioJoin("mtp:/", "Kindle", "Internal Storage"), "mtp:/Kindle/Internal Storage");
});

test("KDE: removing a book passes its exact name and never runs it", { skip: linuxOnly }, async (t) => {
  const docs = "mtp:/Kindle/Internal Storage/documents";
  const device = { via: "kmtpd", kioDocumentsUri: docs };
  const calls = fakeKde(t, []);
  const marker = path.join(tmp("marker"), "ran");
  const remove = h.loadApp(ROOT).handlers["delete-kindle-book"];
  // A filename can't hold "/", so build the marker path inside the command.
  process.env.ABS2K_MARKER = marker;
  t.after(() => delete process.env.ABS2K_MARKER);

  for (const filename of [
    "The $100 Startup.azw3",
    '$(touch "$ABS2K_MARKER").azw3',
    "`touch $ABS2K_MARKER`.azw3",
    "#1 Bestseller.azw3",
  ]) {
    assert.deepEqual(await remove(null, { device, filename }), { ok: true });
    assert.deepEqual(calls("kioclient5").at(-1), ["--noninteractive", "remove", kioJoin(docs, filename)]);
  }
  assert.equal(fs.existsSync(marker), false);

  const count = calls("kioclient5").length;
  for (const filename of ["", "../x", "a/b", "a\\b"]) {
    assert.equal((await remove(null, { device, filename })).ok, false);
  }
  assert.equal(calls("kioclient5").length, count);
});

test("KDE: a Kindle with KOReader is marked, others aren't", { skip: linuxOnly }, async (t) => {
  const base = "mtp:/Kindle/Internal Storage";
  fakeKde(t, [
    { name: "Kindle", storages: { "Internal Storage": { ...KINDLE, koreader: [] } } },
    { name: "Kindle 2", storages: { "Internal Storage": KINDLE } },
  ]);
  const [first, second] = await findKmtpdDevices();
  assert.equal(first.koreader, true);
  assert.equal(first.kioStorageUri, base);
  assert.equal(first.kioDocumentsUri, `${base}/documents`);
  assert.equal("koreader" in second, false);
});

test("KDE: books are listed and read by their exact names", { skip: linuxOnly }, async (t) => {
  const calls = fakeKde(t, [
    { name: "Kindle", storages: { "Internal Storage": { documents: ["The $100 Startup.azw3", "#1.azw3", "x.sdr"] } } },
  ]);
  const [device] = await findKmtpdDevices();
  const res = await h.loadApp(ROOT).handlers["list-kindle-books"]({}, { device });
  assert.deepEqual(res.files.map((f) => f.filename), ["The $100 Startup.azw3", "#1.azw3"]);
  assert.deepEqual(
    calls("kioclient5").filter((c) => c[1] === "cat").map((c) => c[2]),
    [`${device.kioDocumentsUri}/The $100 Startup.azw3`, `${device.kioDocumentsUri}/%231.azw3`],
  );
});

test("KDE: a book is copied to its exact name", { skip: linuxOnly }, async (t) => {
  const calls = fakeKde(t, []);
  const docs = "mtp:/Kindle/Internal Storage/documents";
  const device = { via: "kmtpd", kioDocumentsUri: docs };
  for (const [filename, sent] of [
    ["The $100 Startup.azw3", "The $100 Startup.azw3"],
    ["Émile, or: [On] Education & more.azw3", "Émile, or: [On] Education & more.azw3"],
    ["Dune #1.azw3", "Dune %231.azw3"],
    ["50%41.azw3", "50%2541.azw3"],
  ]) {
    await copyToKindle("/tmp/x.azw3", path.join(docs, filename), device);
    assert.deepEqual(calls("kioclient5").at(-1), [
      "--noninteractive", "--overwrite", "copy", "file:///tmp/x.azw3", `${docs}/${sent}`,
    ]);
  }
});

// ── jmtpfs ───────────────────────────────────────────────────

test("jmtpfs: phones are never mounted", { skip: linuxOnly }, (t) => {
  const calls = fakeCommands(t, {
    fusermount: "",
    jmtpfs: `
if (args[0] === "-l") {
  console.log("Available devices (busLocation, devNum, productId, vendorId, product, vendor):");
  console.log("1, 250, 0x4ee1, 0x18d1, Nexus/Pixel (MTP), Google Inc");
  console.log("1, 251, 0x9981, 0x1949, UNKNOWN, UNKNOWN");
} else {
  require("fs").mkdirSync(args[1] + "/Internal Storage/documents", { recursive: true });
}`,
  });
  t.after(() => fs.rmSync(path.join(os.tmpdir(), "abs2kindle_mtp_1_251"), { recursive: true, force: true }));
  assert.equal(findJmtpfsDevices().length, 1);
  assert.deepEqual(calls("jmtpfs").map((c) => c[0]), ["-l", "-device=1,251"]);
});

// ── Windows ──────────────────────────────────────────────────

test("Windows: results become device objects", () => {
  const out = [
    '{"kind":"mtp","name":"Kindle","storage":"Internal Storage","books":3}',
    '{"kind":"drive","name":"Kindle","root":"E:\\\\","books":7}',
    '{"kind":"mtp","na',
  ].join("\r\n");
  // A device found before the time limit still counts.
  assert.deepEqual(parseWindowsScan({ killed: true }, `\uFEFF${out}`, ""), [
    { name: "Kindle", deviceName: "Kindle", storageName: "Internal Storage", path: null, documentsPath: null, bookCount: 3, isMtpWindows: true },
    { name: "Kindle", path: "E:\\", documentsPath: "E:\\documents", bookCount: 7 },
  ]);
});

test("Windows: a failed scan is an error, an empty one isn't", () => {
  assert.deepEqual(parseWindowsScan(null, "", ""), []);
  assert.throws(() => parseWindowsScan({ killed: true, message: "x" }, "", ""), /too long/);
  assert.throws(() => parseWindowsScan({ message: "Command failed" }, "", "blocked by policy\r\n"), /^Error: blocked by policy$/);
  assert.throws(() => parseWindowsScan({ message: "spawn powershell ENOENT" }, "", ""), /ENOENT/);
  assert.throws(() => parseWindowsScan(null, '{"kind":"error","message":"Kindle: denied"}', ""), /Kindle: denied/);
});

// Windows PowerShell on Windows, as the app uses; PowerShell 7 elsewhere.
const PWSH = [process.platform === "win32" ? "powershell" : "pwsh"].find(h.hasCommand);

test("Windows: the scan finds the right devices", { skip: PWSH ? false : "PowerShell not installed" }, () => {
  const drives = tmp("drives");
  const drive = (name, folders) => {
    for (const f of folders) fs.mkdirSync(path.join(drives, name, f), { recursive: true });
    fs.writeFileSync(path.join(drives, name, "documents", "a.azw3"), "");
    return path.join(drives, name);
  };
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const driveObj = (root, label, type = "Removable") =>
    `[pscustomobject]@{ DriveType = '${type}'; IsReady = $true; Name = 'X'; VolumeLabel = ${q(label)}; RootDirectory = [pscustomobject]@{ FullName = ${q(root)} } }`;
  const folder = (name, children, devicePath = "") =>
    `(Folder ${q(name)} ${q(devicePath)} @(${children.join(", ")}))`;
  const mtp = "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\\\\\?\\";
  const docs = folder("documents", [folder("One.azw3", []), folder("Two.PDF", []), folder("One.sdr", [])]);

  const mocks = `
    function Folder($name, $path, $children) {
      $f = [pscustomobject]@{ Children = $children }
      $f | Add-Member ScriptMethod Items { $this.Children }
      [pscustomobject]@{ Name = $name; Path = $path; GetFolder = $f }
    }
    $testDrives = @(
      ${driveObj(drive("k1", ["documents"]), "Kindle")},
      ${driveObj(drive("k2", ["documents", "system/thumbnails", "koreader"]), "BOOKS")},
      ${driveObj(drive("stick", ["documents", "system"]), "STICK")},
      ${driveObj(drive("hdd", ["documents", "system/thumbnails"]), "Kindle", "Fixed")}
    )
    $broken = [pscustomobject]@{ Name = 'Broken Kindle'; Path = ${q(mtp + "usb#vid_1949&pid_0004#x")}; GetFolder = $null }
    $computer = Folder 'PC' '' @(
      ${folder("Kindle (E:)", [], "E:\\")},
      ${folder("Pixel 9", [folder("Internal", [docs, folder("system", [])])], mtp + "usb#vid_18d1&pid_4ee1#x")},
      ${folder("Old phone", [folder("Internal", [docs, folder("Android", []), folder("system", [])])], mtp + "swd#wpd#x")},
      ${folder("Cloud Drive", [folder("Internal", [docs, folder("system", [])])], "::{ABC}")},
      ${folder("Kindle", [folder("Internal Storage", [docs])], "")},
      ${folder("José", [folder("Internal Storage", [folder("koreader", []), docs])], mtp + "usb#vid_1949&pid_9981#x")},
      ${folder("Unlabelled", [folder("Internal Storage", [docs, folder("system", [])])], mtp + "swd#wpd#y")},
      $broken
    )
    function New-Object { $s = [pscustomobject]@{}; $s | Add-Member ScriptMethod NameSpace { param($n) $computer.GetFolder }; $s }
  `;
  const script = WINDOWS_SCAN_SCRIPT.replace("[System.IO.DriveInfo]::GetDrives()", "$testDrives");
  assert.notEqual(script, WINDOWS_SCAN_SCRIPT);

  const stdout = execFileSync(PWSH, ["-NoProfile", "-NonInteractive", "-Command", mocks + script], { encoding: "utf8" });
  const found = parseWindowsScan(null, stdout, "");
  assert.deepEqual(
    found.map((d) => [d.name, d.storageName || "drive", d.bookCount]),
    [
      ["Kindle", "drive", 1],
      ["BOOKS", "drive", 1],
      ["Kindle", "Internal Storage", 2],
      ["José", "Internal Storage", 2],
      ["Unlabelled", "Internal Storage", 2],
    ],
  );
  assert.deepEqual(found.filter((d) => d.koreader).map((d) => d.name), ["BOOKS", "José"]);
  assert.match(stdout, /"kind":"error"/);
  assert.doesNotMatch(stdout, /Broken/); // errors are logged, so no names
});

// ── Linux menu entry ─────────────────────────────────────────

test("the hidden menu entry from older versions is removed, others are kept", { skip: linuxOnly }, () => {
  const home = tmp("home");
  const dir = path.join(home, ".local/share/applications");
  const entry = path.join(dir, "abs2kindle.desktop");
  const script = path.join(dir, "abs2kindle-url-handler.sh");
  assert.equal(removeHiddenMenuEntry(home), false);

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(script, "#!/bin/sh\n");
  // As written by v0.2.5
  fs.writeFileSync(entry, `[Desktop Entry]\nName=ABS2Kindle\nType=Application\nExec=${script} %u\nMimeType=x-scheme-handler/abs2kindle;\nNoDisplay=true\n`);
  assert.equal(removeHiddenMenuEntry(home), true);
  assert.deepEqual(fs.readdirSync(dir), []);

  fs.writeFileSync(entry, "[Desktop Entry]\nName=ABS2Kindle\nExec=/opt/ABS2Kindle/abs2kindle %U\n");
  assert.equal(removeHiddenMenuEntry(home), false);
  assert.equal(fs.existsSync(entry), true);
});
