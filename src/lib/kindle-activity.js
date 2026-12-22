"use strict";

const fs = require("fs");

// Which kind to report when several overlap: the most important one first.
const KIND_ORDER = ["sending", "removing", "reading"];

// f_type of a FUSE mount (gvfs, jmtpfs).
const FUSE_SUPER_MAGIC = 0x65735546;

/**
 * Tracks whether the app is using the Kindle, and queues Kindle operations so
 * only one runs at a time (MTP can't do two at once).
 *
 * onChange gets { busy, kind }, kind being "sending", "removing", "reading"
 * or null. It turns busy at once, but idle only after idleDelayMs with no new
 * work, so it never says "idle" in the gap between two operations.
 */
function createKindleActivity({ onChange = () => {}, idleDelayMs = 800 } = {}) {
  const active = new Map(KIND_ORDER.map((kind) => [kind, 0]));
  let state = { busy: false, kind: null };
  let idleTimer = null;
  let tail = Promise.resolve();

  const setState = (next) => {
    if (next.busy === state.busy && next.kind === state.kind) return;
    state = next;
    onChange(state);
  };

  const update = () => {
    clearTimeout(idleTimer);
    const kind = KIND_ORDER.find((k) => active.get(k) > 0);
    if (kind) {
      setState({ busy: true, kind });
    } else {
      idleTimer = setTimeout(
        () => setState({ busy: false, kind: null }),
        idleDelayMs,
      );
    }
  };

  /** Report `kind` while fn runs, without waiting for the queue. */
  async function track(kind, fn) {
    if (!active.has(kind)) throw new Error(`Unknown Kindle activity: ${kind}`);
    active.set(kind, active.get(kind) + 1);
    update();
    try {
      return await fn();
    } finally {
      active.set(kind, active.get(kind) - 1);
      update();
    }
  }

  /**
   * Run fn when every earlier Kindle operation has finished. Don't call run()
   * from inside fn and wait for it: it would wait for itself.
   */
  function run(kind, fn) {
    return track(kind, () => {
      const result = tail.then(fn);
      tail = result.catch(() => {});
      return result;
    });
  }

  return { run, track, getState: () => state };
}

/**
 * Wait until a changed file or folder on a USB drive is on the drive. Linux reports a
 * copy as finished while the data can still be in memory, so unplugging then
 * would damage the book. FUSE mounts are skipped: they send the file to the
 * Kindle when it is closed, and opening it again could download it.
 * Never throws: the copy itself has already succeeded.
 */
async function flushToDrive(filePath) {
  let handle = null;
  try {
    const { type } = await fs.promises.statfs(filePath);
    if (process.platform === "linux" && type === FUSE_SUPER_MAGIC) return false;
    const isDir = (await fs.promises.stat(filePath)).isDirectory();
    handle = await fs.promises.open(filePath, isDir ? "r" : "r+");
    await handle.sync();
    return true;
  } catch (_) {
    return false;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

module.exports = { createKindleActivity, flushToDrive };
