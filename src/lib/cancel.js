/**
 * Helpers for cancelling a send. The signal is an AbortSignal; every helper
 * accepts undefined, which means "can't be cancelled".
 */

const fs = require("fs");
const execFile = require("child_process").execFile;

const CANCELLED_ERROR = "CANCELLED";

function throwIfCancelled(signal) {
  if (signal?.aborted) throw new Error(CANCELLED_ERROR);
}

/** True for our own cancel error and for an aborted request or download. */
function isCancelled(err) {
  return err.message === CANCELLED_ERROR || err.name === "AbortError";
}

/** Every running process as pid → { ppid, started }, from Linux's /proc. */
function listProcesses() {
  const processes = new Map();
  let entries = [];
  try {
    entries = fs.readdirSync("/proc");
  } catch (_) {}
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8");
      // The name before the last ")" can contain spaces.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      processes.set(Number(entry), { ppid: Number(fields[1]), started: fields[19] });
    } catch (_) {} // it has just exited
  }
  return processes;
}

/** The processes that `pid` started, and the ones those started. */
function findDescendants(pid) {
  const processes = listProcesses();
  const found = new Map();
  const visit = (parent) => {
    for (const [child, info] of processes) {
      if (info.ppid !== parent || found.has(child)) continue;
      found.set(child, info);
      visit(child);
    }
  };
  visit(pid);
  return found;
}

/**
 * Stop a converter and the helper processes it started.
 *
 * SIGINT lets the converter delete its own temporary files; after SIGTERM,
 * Calibre leaves them behind. Its page workers don't always notice that it has
 * gone, so any still running once it exits are killed. Windows has no signals,
 * so taskkill ends the whole process tree there.
 */
function stopProcess(child) {
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => {});
    return;
  }
  const helpers = findDescendants(child.pid);
  const force = setTimeout(() => child.kill("SIGKILL"), 5000);
  child.once("exit", () => {
    clearTimeout(force);
    const running = listProcesses();
    for (const [pid, { started }] of helpers) {
      // The start time shows it's still the same process, not a reused id.
      if (running.get(pid)?.started !== started) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch (_) {}
    }
  });
  child.kill("SIGINT");
}

/**
 * execFile that can be cancelled. The callback runs only once the process has
 * gone, so the caller can safely delete the files it was writing. When
 * cancelled, `err.message` is CANCELLED_ERROR.
 *
 * Node's own `signal` option isn't used because it calls back before the
 * process has exited.
 */
function execFileCancellable(cmd, args, options, signal, callback) {
  if (signal?.aborted) {
    process.nextTick(callback, new Error(CANCELLED_ERROR), "", "");
    return;
  }
  const onAbort = () => stopProcess(child);
  const child = execFile(cmd, args, options, (err, stdout, stderr) => {
    signal?.removeEventListener("abort", onAbort);
    callback(
      signal?.aborted ? new Error(CANCELLED_ERROR) : err,
      stdout,
      stderr,
    );
  });
  signal?.addEventListener("abort", onAbort, { once: true });
}

module.exports = {
  CANCELLED_ERROR,
  isCancelled,
  throwIfCancelled,
  execFileCancellable,
};
