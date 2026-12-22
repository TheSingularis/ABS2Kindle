"use strict";

/** Finding KOReader's folder on a Kindle, and choosing what to send there. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const h = require("./helpers");
const {
  homeFolderFromSettings,
  isBookFile,
  koreaderExtension,
  parseFolder,
  useKoreaderFolder,
} = require("../src/lib/koreader");
const { listFolder, copyFromKindle } = require("../src/lib/windows-mtp");

/** settings.reader.lua as KOReader writes it. */
const settingsLua = (home) =>
  `-- ./settings.reader.lua\nreturn {\n    ["folder_shortcuts"] = {\n        ["home_dir"] = "/mnt/us/wrong",\n    },\n${home ? `    ["home_dir"] = ${JSON.stringify(home)},\n` : ""}    ["lastdir"] = "/mnt/us/other",\n}\n`;

function kindle({ home, folders = [], opened = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_koreader_"));
  for (const f of ["documents", "koreader", ...folders]) fs.mkdirSync(path.join(root, f), { recursive: true });
  if (opened) fs.writeFileSync(path.join(root, "koreader/settings.reader.lua"), settingsLua(home));
  fs.writeFileSync(path.join(root, "documents/a.azw3"), "");
  return { name: "Kindle", path: root, documentsPath: path.join(root, "documents"), bookCount: 1, koreader: true };
}

function onPath(t, name, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_bin_"));
  fs.writeFileSync(path.join(dir, name), script, { mode: 0o755 });
  const old = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${old}`;
  t.after(() => (process.env.PATH = old));
}

test("folders are read from the top of the Kindle's storage", () => {
  assert.deepEqual(parseFolder("/mnt/us/books/new/"), ["books", "new"]);
  assert.deepEqual(parseFolder("/mnt/base-us/books"), ["books"]);
  assert.deepEqual(parseFolder("My Books\\SF"), ["My Books", "SF"]);
  for (const f of ["", null, "/", "/mnt/us", "/mnt/us/", "/mnt/usb/x", "/mnt/us/../etc", "../x"])
    assert.equal(parseFolder(f), null, String(f));
});

test("the home folder comes from KOReader's settings, top level only", () => {
  assert.deepEqual(homeFolderFromSettings(settingsLua("/mnt/us/books")), ["books"]);
  assert.deepEqual(homeFolderFromSettings(settingsLua('/mnt/us/a "b"')), ['a "b"']);
  assert.equal(homeFolderFromSettings(settingsLua(null)), null);
  assert.equal(homeFolderFromSettings(settingsLua("/mnt/us")), null);
  assert.equal(homeFolderFromSettings(null), null);
});

test("mounted Kindle: books go to KOReader's home folder", async () => {
  const device = kindle({ home: "/mnt/us/books", folders: ["books/x.sdr"] });
  for (const f of ["a.epub", "b.CBZ", "c.txt"]) fs.writeFileSync(path.join(device.path, "books", f), "");
  const d = await useKoreaderFolder(device);
  assert.deepEqual(d.koreaderFolder, ["books"]);
  assert.equal(d.documentsPath, path.join(device.path, "books"));
  assert.equal(d.bookCount, 2);
  assert.equal(d.folderError, undefined);
});

test("no usable home folder: books go to documents", async () => {
  for (const options of [{}, { opened: false }, { home: "/mnt/us" }, { home: "/mnt/us/deleted" }]) {
    const device = kindle(options);
    const d = await useKoreaderFolder(device);
    assert.deepEqual(d.koreaderFolder, ["documents"]);
    assert.equal(d.documentsPath, device.documentsPath);
  }
});

test("the folder from Settings wins, and is never swapped for another", async () => {
  const device = kindle({ home: "/mnt/us/books", folders: ["books", "mine"] });
  assert.deepEqual((await useKoreaderFolder(device, "mine")).koreaderFolder, ["mine"]);
  for (const bad of ["gone", "../mine"]) assert.match((await useKoreaderFolder(device, bad)).folderError, /isn't on this Kindle/);
});

test("a Kindle without KOReader is left alone", async () => {
  const device = { ...kindle(), koreader: undefined };
  assert.equal(await useKoreaderFolder(device, "mine"), device);
});

test("KDE: the folder is read and escaped through kioclient5", async (t) => {
  const base = "mtp:/Kindle/Internal Storage";
  onPath(t, "kioclient5", `#!${process.execPath}
const [, verb, url] = process.argv.slice(2);
if (verb === "cat" && url === "${base}/koreader/settings.reader.lua") process.stdout.write(${JSON.stringify(settingsLua("/mnt/us/#1 books"))});
else if (verb === "ls" && url === "${base}/%231 books") console.log("a.epub\\nb.cbr\\na.sdr");
else process.exit(1);
`);
  const d = await useKoreaderFolder({ name: "Kindle", via: "kmtpd", kioStorageUri: base, koreader: true });
  assert.equal(d.kioDocumentsUri, `${base}/%231 books`);
  assert.equal(d.documentsPath, d.kioDocumentsUri);
  assert.equal(d.bookCount, 2);
});

test("only files KOReader can open are sent as they are", () => {
  assert.equal(koreaderExtension("epub", null, ".epub"), "epub");
  assert.equal(koreaderExtension("mobi", null, ".mobi"), "mobi");
  assert.equal(koreaderExtension("mobi", null, ".azw3"), "azw");
  assert.equal(koreaderExtension("epub", { kind: "comic", comicExt: "cbz" }), "cbz");
  assert.equal(koreaderExtension("unknown", { kind: "comic", comicExt: "cbr" }), "cbr");
  assert.equal(koreaderExtension("unknown", { kind: "comic", comicExt: "cb7" }), null);
  assert.equal(koreaderExtension("unknown", { kind: "pdf" }), "pdf");
  assert.equal(koreaderExtension("unknown", null), null);
});

test("comics are only listed as books in KOReader's folder", () => {
  assert.equal(isBookFile("a.cbz", {}), false);
  assert.equal(isBookFile("a.cbz", { koreaderFolder: ["books"] }), true);
  assert.equal(isBookFile("a.EPUB", {}), true);
});

const PWSH = h.hasCommand("pwsh");
test("Windows MTP: settings, folder listing and target", { skip: PWSH ? false : "PowerShell not installed" }, async (t) => {
  // The app runs "powershell"; this one puts a pretend Kindle, backed by a real
  // folder, in front of the script.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_win_"));
  fs.mkdirSync(path.join(root, "koreader"));
  fs.mkdirSync(path.join(root, "documents"));
  fs.mkdirSync(path.join(root, "Jo's books"));
  fs.writeFileSync(path.join(root, "koreader/settings.reader.lua"), settingsLua("/mnt/us/Jo's books"));
  fs.writeFileSync(path.join(root, "Jo's books/one.epub"), "1");
  fs.writeFileSync(path.join(root, "documents/two.azw3"), "2");
  const mocks = `
    function Wrap($name, $path) {
      $f = [pscustomobject]@{ P = $path }
      $f | Add-Member ScriptMethod Items { Get-ChildItem -LiteralPath $this.P | ForEach-Object { Wrap $_.Name $_.FullName } }
      $f | Add-Member ScriptMethod CopyHere { param($i) Copy-Item -LiteralPath $i.P -Destination $this.P }
      [pscustomobject]@{ Name = $name; P = $path; GetFolder = $f }
    }
    $root = [pscustomobject]@{}; $root | Add-Member ScriptMethod Items { $d = Wrap 'x' '${root}'; $s = [pscustomobject]@{ Name = 'Internal Storage'; GetFolder = $d.GetFolder }; $g = [pscustomobject]@{ S = $s }; $g | Add-Member ScriptMethod Items { $this.S }; [pscustomobject]@{ Name = 'Kindle'; GetFolder = $g } }
    function New-Object { $s = [pscustomobject]@{}; $s | Add-Member ScriptMethod NameSpace { param($n) if ($n -eq 17) { $root } else { (Wrap 'dest' $n).GetFolder } }; $s }
  `;
  onPath(t, "powershell", `#!${process.execPath}
const a = process.argv.slice(2);
const r = require("child_process").spawnSync("pwsh", [...a.slice(0, -1), ${JSON.stringify(mocks)} + a.at(-1)], { encoding: "utf8" });
process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status);
`);
  const device = { name: "Kindle", deviceName: "Kindle", storageName: "Internal Storage", isMtpWindows: true, documentsPath: null, koreader: true };
  assert.deepEqual(await listFolder(device, ["documents"]), ["two.azw3"]);
  await assert.rejects(listFolder(device, ["gone", "deeper"]), /Folder not found/);
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_dest_"));
  assert.equal(fs.readFileSync(await copyFromKindle(device, ["documents"], "two.azw3", dest), "utf8"), "2");

  const d = await useKoreaderFolder(device);
  assert.deepEqual(d.koreaderFolder, ["Jo's books"]);
  assert.equal(d.bookCount, 1);
  assert.equal(d.documentsPath, null);
});
