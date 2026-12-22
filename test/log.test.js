"use strict";

/**
 * Unit tests for the log file and Copy Diagnostics (src/lib/redact.js,
 * log.js, diagnostics.js). The text ends up in public issues, so most of
 * these check that private details are gone.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { createRedactor } = require("../src/lib/redact");
const { buildDiagnostics, describeKindles } = require("../src/lib/diagnostics");

// log.js reads the shared settings, whose module asks Electron for a folder.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_log_"));
const origLoad = Module._load;
Module._load = function (request) {
  if (request === "electron") return { app: { getPath: () => userData } };
  return origLoad.apply(this, arguments);
};
const logModule = require("../src/lib/log");
const { settingsStore } = require("../src/lib/settings");
Module._load = origLoad;
const { createLog } = logModule;

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJqbyJ9.c2lnbmF0dXJl-_x";
const settings = () => ({
  serverUrl: "https://books.jones.example:8443/abs",
  apiKey: "plain-old-key-123",
  accessToken: JWT,
  refreshToken: "refresh.with+odd/chars",
  trustedCertificates: { "old.smith.example:444": "q83vEjRWeJA=" },
});
const make = (s = settings(), homeDir = "/home/jo") =>
  createRedactor({ getSettings: () => s, homeDir });

test("secrets and addresses never survive", () => {
  const cases = [
    ["key plain-old-key-123 sent", /plain-old/],
    ["xplain-old-key-123x", /plain-old/],
    ["refresh.with+odd/chars", /odd/],
    [`Bearer abcdef`, /abcdef/],
    [`other ${JWT.replace("jo", "xx")}`, /eyJ/],
    [`{"refreshToken":"unknown-value","x":1}`, /unknown-value/],
    ["access_token=unknown-value", /unknown-value/],
    ["Cookie: connect.sid=s%3Aabc; other=def", /abc|def/],
    ["abs2kindle://callback?code=abc123&state=zzz", /abc123|zzz/],
    ["https://books.jones.example:8443/abs/api/items/1/cover?token=qqq", /jones|qqq/],
    ["getaddrinfo ENOTFOUND books.jones.example", /jones/],
    ["getaddrinfo ENOTFOUND idp.other.example", /other/],
    ["loading 'https://login.idp.example/realms/jones?x=1'", /idp|jones/],
    ["connect ECONNREFUSED 192.168.1.10:13378", /192\.168/],
    ["connect ECONNREFUSED fd12:3456::1:13378", /fd12/],
    ["connect ECONNREFUSED ::1:13378", /::1/],
    ["Host: nas.lan. is not in the cert's altnames: DNS:a.lan, DNS:b.lan", /\blan\b/],
    ["books.jones.example:8443 stopped responding", /jones|8443/],
    ["old.smith.example:444 and old.smith.example", /smith|444/],
    ["fingerprint q83vEjRWeJA= changed", /q83v/],
    [`fingerprint ${"AB:".repeat(31)}CD`, /AB:/],
    ["from jo@jones.example", /jo@|jones/],
  ];
  for (const [input, leaked] of cases) {
    assert.doesNotMatch(make().redact(input), leaked, input);
  }
});

test("names, devices and books never survive", () => {
  const r = make();
  r.hide("Ender's Game", "title");
  r.hide("It", "title");
  r.hideDevice({ name: "Library of Jo", deviceName: "Library of Jo" });
  const cases = [
    ["ENOENT: open '/home/jo/x.txt'", /jo/],
    ["/run/media/jo/Kindle/documents", /jo/],
    ["C:\\Users\\Jo Jones\\AppData\\Local", /Jones/],
    ["C:\\\\Users\\\\Jo Jones\\\\AppData", /Jones/],
    ["/run/user/1000/gvfs/mtp:host=Amazon_Kindle_G000AB1234567890/x", /G000/],
    ["Amazon_Kindle_G000AB1234567890", /G000/],
    ['kioclient5 remove "mtp:/Jo Reader/Internal Storage/documents/My Book.azw3"', /Reader|My Book/],
    ["Kindle scan: Jo's Kindle has no storage", /Jo/],
    ["$_.Name -eq 'Library of Jo'", /Jo/],
    ['skipped for comic "ender\'s game": bad', /ender/i],
    ['no ASIN for "It"', /"It"/],
    ["annotateViaKio: Some Novel.azw3 → asin=B08BKGYQXW", /Novel|B08/],
    ["open '/kindle/documents/Ender's Shadow.pdf'", /Ender/],
  ];
  for (const [input, leaked] of cases) {
    assert.doesNotMatch(r.redact(input), leaked, input);
  }
});

test("useful details stay readable", () => {
  const r = make();
  for (const text of [
    "updater: check failed: GitHub returned HTTP 404",
    "https://github.com/TheSingularis/ABS2Kindle/releases/latest",
    "Command failed: ebook-convert /tmp/abs2k_li-1.epub /tmp/abs2k_li-1.azw3",
    "at 02:57:17 Chromium 146.0.7680.65, ABS2Kindle 0.2.5",
    "Unexpected token '<' in JSON at position 0",
    "asin=null",
    "Kindle Paperwhite not found",
  ]) {
    assert.equal(r.redact(text), text);
  }
  assert.equal(
    r.redact("https://books.jones.example:8443/abs/api/items/1 → 404"),
    "[server]/api/items/1 → 404",
  );
  r.hideDevice({ name: "Kindle Paperwhite" });
  assert.equal(r.redact("Kindle Paperwhite"), "Kindle Paperwhite");
});

test("a replaced key and the previous server stay hidden", () => {
  const s = settings();
  const r = make(s);
  r.redact("");
  s.apiKey = "new-key-456";
  s.serverUrl = "http://nas:1";
  assert.doesNotMatch(r.redact("plain-old-key-123 new-key-456 books.jones.example"), /key-|jones/);
});

test("redacting a long line without matches is quick", () => {
  const started = Date.now();
  for (const c of ["a", ":", "1.", "a:", "/", "eyJ", " "]) make().redact(c.repeat(16000 / c.length));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test("the log file is limited in size and collapses repeats", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_logdir_"));
  const log = createLog({ redact: (t) => t, maxBytes: 2000 });
  log.write("INFO", ["before start is ignored"]);
  log.start(dir);
  for (let i = 0; i < 500; i++) log.write("INFO", [`line ${i}`]);
  for (let i = 0; i < 10; i++) log.write("WARN", ["same"]);
  const text = log.tail(100000);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["abs2kindle.log", "abs2kindle.old.log"]);
  for (const f of fs.readdirSync(dir)) assert.ok(fs.statSync(path.join(dir, f)).size <= 2000);
  assert.match(text, /line 499/);
  assert.doesNotMatch(text, /line 0\n|before start/);
  assert.equal(text.match(/same/g).length, 1);
  assert.match(text, /repeated 9 more times/);
  assert.ok(log.tail(300).length <= 300);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(dir, "abs2kindle.log")).mode & 0o777, 0o600);
  }
});

test("failed requests are logged without their arguments", async () => {
  Object.assign(settingsStore, settings());
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => (handlers[ch] = fn) };
  logModule.logIpcFailures(ipcMain);
  ipcMain.handle("ok", async () => ({ ok: true }));
  ipcMain.handle("fails", async () => ({ ok: false, error: "connect to nas.typed.example" }));
  ipcMain.handle("get-libraries", async () => [{ id: "L", name: "Books" }]);
  ipcMain.handle("throws", async () => {
    throw new Error("boom");
  });

  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const k of Object.keys(original)) console[k] = () => {};
  const listeners = process.listeners("unhandledRejection");
  try {
    logModule.startLog(userData);
    assert.deepEqual(await handlers.ok({}, {}), { ok: true });
    await handlers["get-libraries"]({});
    console.log("3 books");
    const args = { serverUrl: "http://nas.typed.example", apiKey: "typed-key" };
    assert.equal((await handlers.fails({}, args)).ok, false);
    await assert.rejects(handlers.throws({}, args), /boom/);
    console.log("key is", { apiKey: "plain-old-key-123" });
  } finally {
    Object.assign(console, original);
    process.removeAllListeners("uncaughtExceptionMonitor");
    for (const l of process.listeners("unhandledRejection")) {
      if (!listeners.includes(l)) process.removeListener("unhandledRejection", l);
    }
  }
  const text = fs.readFileSync(path.join(userData, "logs", "abs2kindle.log"), "utf8");
  assert.match(text, /WARN {2}fails failed after \d+ ms: connect to \[server\]/);
  assert.match(text, /3 books/, "library names are not device names");
  assert.match(text, /ERROR throws failed .*boom/);
  assert.doesNotMatch(text, /typed|plain-old|\bok failed/);
});

test("diagnostics fit in an issue and hold no private values", async () => {
  const text = await buildDiagnostics({
    version: "0.2.5",
    updateMode: "notify",
    settings: { ...settings(), authMethod: "oidc" },
    ebookConvert: "/nonexistent/ebook-convert",
    kccFound: false,
    kindles: describeKindles([{ name: "Jo's Kindle", via: "kmtpd", bookCount: 3 }]),
    log: "start ``` books.jones.example\n" + "x ".repeat(60000),
    redact: make().redact,
  });
  assert.ok(text.length < 65536);
  assert.match(text, /Server: set \(HTTPS\), SSO, signed in/);
  assert.match(text, /Calibre: not found/);
  assert.match(text, /Kindle via kmtpd, 3 books/);
  assert.doesNotMatch(text, /jones|plain-old|refresh\.with|eyJ|Jo's/);
  assert.equal(text.match(/```/g).length, 2);
});

test("describeKindles covers no Kindle and a failed scan", () => {
  assert.equal(describeKindles([]), "no Kindle found");
  assert.equal(
    describeKindles([{ name: "Kindle", error: "scan-failed", detail: "x" }]),
    "Kindle via mounted folder, error: scan-failed",
  );
});

test("diagnostics cope with a Calibre path that is wrong, and don't show it", async () => {
  const text = await buildDiagnostics({
    version: "0.2.5",
    updateMode: "notify",
    settings: { ...settings(), calibrePath: "/opt/my-calibre" },
    ebookConvert: null,
    kccFound: false,
    kindles: "no Kindle found",
    log: "",
    redact: make().redact,
  });
  assert.match(text, /Calibre: not found, path set in Settings/);
  assert.doesNotMatch(text, /my-calibre/);
});
