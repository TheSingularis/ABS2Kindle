/**
 * Helpers for cancelling a send. The signal is an AbortSignal; every helper
 * accepts undefined, which means "can't be cancelled".
 */

const execFile = require("child_process").execFile;

const CANCELLED_ERROR = "CANCELLED";

function throwIfCancelled(signal) {
  if (signal?.aborted) throw new Error(CANCELLED_ERROR);
}

/** True for our own cancel error and for an aborted request or download. */
function isCancelled(err) {
  return err.message === CANCELLED_ERROR || err.name === "AbortError";
}

/**
 * Stop a converter and the helper processes it started.
 *
 * SIGINT rather than SIGTERM: after SIGTERM, Calibre's page workers keep
 * running and its temporary folder stays behind. Windows has no signals, so
 * taskkill ends the whole process tree there.
 */
function stopProcess(child) {
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => {});
    return;
  }
  child.kill("SIGINT");
  const force = setTimeout(() => child.kill("SIGKILL"), 5000);
  child.once("close", () => clearTimeout(force));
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
