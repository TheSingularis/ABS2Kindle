"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const SETTINGS = path.join(__dirname, "..", "src", "lib", "settings.js");

/** Stand-in for Electron's safeStorage: reversible, and can be locked. */
function fakeKeyring({ available = true, backend = "kwallet6" } = {}) {
  const ring = {
    locked: false,
    isEncryptionAvailable: () => available && !ring.locked,
    getSelectedStorageBackend: () => backend,
    encryptString: (s) => Buffer.from("enc:" + Buffer.from(s).toString("hex")),
    decryptString: (b) => {
      if (ring.locked) throw new Error("keyring locked");
      const s = b.toString();
      if (!s.startsWith("enc:")) throw new Error("not encrypted");
      return Buffer.from(s.slice(4), "hex").toString();
    },
  };
  return ring;
}

/** A fresh copy of settings.js, as after an app start, using this folder. */
function start(dir, safeStorage) {
  const orig = Module._load;
  Module._load = function (request) {
    if (request === "electron") return { app: { getPath: () => dir }, safeStorage };
    return orig.apply(this, arguments);
  };
  try {
    delete require.cache[SETTINGS];
    const settings = require(SETTINGS);
    settings.loadSettings();
    return settings;
  } finally {
    Module._load = orig;
    delete require.cache[SETTINGS];
  }
}

function setup(t, initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_settings_"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "settings.json");
  if (initial) fs.writeFileSync(file, JSON.stringify(initial), { mode: 0o644 });
  return { dir, file, read: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}

const OLD = {
  serverUrl: "https://abs.home",
  authMethod: "oidc",
  apiKey: "my-key",
  accessToken: "access",
  refreshToken: "refresh",
  comicConverter: "kcc",
};

const posix = process.platform !== "win32";

test("a sign-in from an older version is kept and encrypted", (t) => {
  const { dir, file, read } = setup(t, OLD);
  const ring = fakeKeyring();
  assert.deepStrictEqual({ ...start(dir, ring).settingsStore }, OLD);
  const raw = fs.readFileSync(file, "utf8");
  for (const s of ["my-key", "access\"", "refresh\""]) assert.ok(!raw.includes(s), s);
  assert.deepStrictEqual(Object.keys(read()).sort(), ["authMethod", "comicConverter", "secrets", "serverUrl"]);
  if (posix) assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  // Next start, from the encrypted file.
  assert.deepStrictEqual({ ...start(dir, ring).settingsStore }, OLD);
  assert.deepStrictEqual(fs.readdirSync(dir), ["settings.json"]);
});

test("without a keyring the sign-in still works, in a private file", (t) => {
  for (const ring of [undefined, fakeKeyring({ available: false }), ...(process.platform === "linux" ? [fakeKeyring({ backend: "basic_text" })] : [])]) {
    const { dir, file, read } = setup(t, OLD);
    assert.deepStrictEqual({ ...start(dir, ring).settingsStore }, OLD);
    assert.deepStrictEqual(read(), OLD);
    if (posix) assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test("a keyring that can't read back what it wrote isn't used", (t) => {
  const { dir, read } = setup(t, OLD);
  const ring = fakeKeyring();
  ring.decryptString = () => "garbage";
  start(dir, ring);
  assert.deepStrictEqual(read(), OLD);
});

test("a locked keyring doesn't lose the sign-in", (t) => {
  const { dir, read } = setup(t, OLD);
  const ring = fakeKeyring();
  start(dir, ring);
  const { secrets } = read();

  ring.locked = true;
  const s = start(dir, ring);
  assert.strictEqual(s.isSignInLocked(), true);
  assert.strictEqual(s.settingsStore.apiKey, undefined);
  assert.strictEqual(s.settingsStore.comicConverter, "kcc");
  s.saveSettings({ comicManga: true, apiKey: "" });
  assert.strictEqual(read().secrets, secrets);

  ring.locked = false;
  const again = start(dir, ring);
  assert.strictEqual(again.isSignInLocked(), false);
  assert.strictEqual(again.settingsStore.refreshToken, "refresh");
  assert.strictEqual(again.settingsStore.comicManga, true);
});

test("signing in again replaces a locked sign-in", (t) => {
  const { dir } = setup(t, OLD);
  const ring = fakeKeyring();
  start(dir, ring);
  ring.locked = true;
  const s = start(dir, ring);
  ring.locked = false;
  s.saveSettings({ apiKey: "new-key" });
  assert.strictEqual(s.isSignInLocked(), false);
  assert.strictEqual(start(dir, ring).settingsStore.apiKey, "new-key");
});

test("a sign-in saved later by an older version wins", (t) => {
  const { dir, file, read } = setup(t, OLD);
  const ring = fakeKeyring();
  start(dir, ring);
  fs.writeFileSync(file, JSON.stringify({ ...read(), apiKey: "newer" }));
  assert.strictEqual(start(dir, ring).settingsStore.apiKey, "newer");
  assert.strictEqual(read().apiKey, undefined);
});

test("a failed write leaves the old settings as they were", (t) => {
  const { dir, file, read } = setup(t, OLD);
  const s = start(dir, undefined);
  fs.mkdirSync(`${file}.tmp`); // the temporary file can't be written
  assert.throws(() => s.saveSettings({ serverUrl: "https://new" }));
  assert.deepStrictEqual(read(), OLD);
});

test("a linked settings file stays a link", { skip: !posix }, (t) => {
  const { dir, file } = setup(t);
  const real = path.join(dir, "real.json");
  fs.writeFileSync(real, JSON.stringify(OLD));
  fs.symlinkSync(real, file);
  start(dir, fakeKeyring()).saveSettings({ comicManga: true });
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.strictEqual(JSON.parse(fs.readFileSync(real, "utf8")).comicManga, true);
});
