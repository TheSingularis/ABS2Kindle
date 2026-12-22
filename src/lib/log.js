// The log file: <userData>/logs/abs2kindle.log.
//
// startLog() copies everything the main process prints with console.log,
// console.info, console.warn and console.error into the file, so other
// modules just use console. Private details are removed before a line is
// written (see redact.js). When the file is full it becomes
// abs2kindle.old.log, replacing the previous one, so the two together never
// take more than about twice MAX_FILE_BYTES.

const fs = require("fs");
const os = require("os");
const path = require("path");
const util = require("util");
const { createRedactor } = require("./redact");
const { settingsStore } = require("./settings");

const MAX_FILE_BYTES = 512 * 1024;
const MAX_MESSAGE_CHARS = 4000;
const LEVELS = { log: "INFO", info: "INFO", warn: "WARN", error: "ERROR" };

/**
 * @param {object} opts
 * @param {(text: string) => string} opts.redact
 * @param {number} [opts.maxBytes]
 * @param {() => Date} [opts.now]
 */
function createLog({ redact, maxBytes = MAX_FILE_BYTES, now = () => new Date() }) {
  let file = null;
  let oldFile = null;
  let size = 0;
  let last = null; // previous line without its time, to spot repeats
  let repeats = 0;

  function append(line) {
    const bytes = Buffer.byteLength(line);
    try {
      if (size > 0 && size + bytes > maxBytes) {
        fs.renameSync(file, oldFile);
        size = 0;
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
      size += bytes;
    } catch {
      // A full or read-only disk must not stop the app.
    }
  }

  function flushRepeats() {
    if (repeats > 0) {
      append(`${now().toISOString()} INFO  (last message repeated ${repeats} more times)\n`);
    }
    repeats = 0;
  }

  function write(level, args) {
    if (!file) return;
    try {
      // Redact before shortening, so a secret is never cut in half and missed.
      let text = redact(util.format(...args).slice(0, MAX_MESSAGE_CHARS * 4)).trimEnd();
      if (text.length > MAX_MESSAGE_CHARS) {
        text = `${text.slice(0, MAX_MESSAGE_CHARS)}… (shortened)`;
      }
      const line = `${level.padEnd(5)} ${text.replace(/\r?\n/g, "\n    ")}\n`;
      if (line === last) {
        repeats++;
        return;
      }
      flushRepeats();
      last = line;
      append(`${now().toISOString()} ${line}`);
    } catch {
      // Something that can't be printed; logging must never throw.
    }
  }

  function start(dir) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      file = path.join(dir, "abs2kindle.log");
      oldFile = path.join(dir, "abs2kindle.old.log");
      size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    } catch {
      file = null;
    }
  }

  /** The newest lines, up to maxChars, oldest first. */
  function tail(maxChars) {
    if (!file) return "";
    flushRepeats();
    let text = "";
    for (const f of [oldFile, file]) {
      try {
        text += fs.readFileSync(f, "utf8");
      } catch {}
    }
    if (text.length > maxChars) {
      text = text.slice(-maxChars);
      text = text.slice(text.indexOf("\n") + 1);
    }
    return text.trimEnd();
  }

  return { start, write, tail, getDir: () => (file ? path.dirname(file) : null) };
}

const redactor = createRedactor({
  getSettings: () => settingsStore,
  homeDir: os.homedir(),
});
const log = createLog({ redact: redactor.redact });

/** Start writing to the log file. Call once, after the settings are loaded. */
function startLog(userDataDir) {
  log.start(path.join(userDataDir, "logs"));
  for (const [method, level] of Object.entries(LEVELS)) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      original(...args);
      log.write(level, args);
    };
  }
  // The monitor event leaves Electron's own crash handling as it is.
  process.on("uncaughtExceptionMonitor", (e) => log.write("ERROR", ["Uncaught error:", e]));
  process.on("unhandledRejection", (e) => console.error("Unhandled rejection:", e));
}

/**
 * Log every request from the window that fails, now and for handlers added
 * later. Arguments are never logged, because they can hold an API key.
 * Call before the first ipcMain.handle().
 */
function logIpcFailures(ipcMain) {
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) =>
    handle(channel, async (event, ...args) => {
      // An address being tried isn't in the settings yet.
      redactor.hideServer(args[0]?.serverUrl);
      const started = Date.now();
      const took = () => `after ${Date.now() - started} ms`;
      try {
        const result = await fn(event, ...args);
        if (channel === "detect-kindles" && Array.isArray(result)) {
          for (const device of result) redactor.hideDevice(device);
        }
        if (result?.error) console.warn(`${channel} failed ${took()}:`, result.error);
        return result;
      } catch (e) {
        console.error(`${channel} failed ${took()}:`, e);
        throw e;
      }
    });
}

module.exports = {
  createLog,
  startLog,
  logIpcFailures,
  hide: redactor.hide,
  redact: redactor.redact,
  readLogTail: log.tail,
  getLogDir: log.getDir,
};
