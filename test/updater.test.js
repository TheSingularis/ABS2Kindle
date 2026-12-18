"use strict";

const test = require("node:test");
const assert = require("node:assert");

const {
  createUpdater,
  isNewer,
  parseVersion,
} = require("../src/lib/updater");

// A stand-in for the velopack module. `installed: false` makes UpdateManager
// throw the way the real one does outside a Velopack install.
function fakeVelopack({ installed = true, update = null, pending = null } = {}) {
  const calls = { applied: null, downloaded: false };
  class GithubSource {
    constructor(url) {
      this.url = url;
    }
  }
  class UpdateManager {
    constructor(source) {
      if (!installed) throw new Error("This application is not properly installed");
      this.source = source;
    }
    getUpdatePendingRestart() {
      return pending;
    }
    async checkForUpdatesAsync() {
      return update;
    }
    async downloadUpdateAsync(info, progress) {
      progress(50);
      progress(100);
      calls.downloaded = true;
    }
    waitExitThenApplyUpdate(info, silent, restart) {
      calls.applied = { info, silent, restart };
    }
  }
  return { module: { GithubSource, UpdateManager }, calls };
}

const UPDATE = {
  TargetFullRelease: { Version: "0.3.0" },
  DeltasToTarget: [],
  IsDowngrade: false,
};

function make(opts = {}) {
  const states = [];
  let quits = 0;
  const updater = createUpdater({
    currentVersion: "0.2.5",
    enabled: true,
    isAutoCheckOn: () => true,
    onState: (s) => states.push(s),
    quit: () => quits++,
    ...opts,
  });
  return { updater, states, quits: () => quits };
}

test("parseVersion and isNewer compare release tags", () => {
  assert.deepStrictEqual(parseVersion("v1.2.3"), [1, 2, 3]);
  assert.deepStrictEqual(parseVersion("1.2"), [1, 2, 0]);
  assert.deepStrictEqual(parseVersion("0.3.0-beta.1"), [0, 3, 0]);
  assert.strictEqual(parseVersion("latest"), null);
  assert.ok(isNewer("v0.3.0", "0.2.5"));
  assert.ok(isNewer("0.2.10", "0.2.9"));
  assert.ok(!isNewer("0.2.5", "0.2.5"));
  assert.ok(!isNewer("0.2.4", "0.2.5"));
  assert.ok(!isNewer("", "0.2.5"));
});

test("development builds never check", async () => {
  const vp = fakeVelopack({ update: UPDATE });
  let fetched = false;
  const { updater } = make({
    enabled: false,
    velopack: vp.module,
    fetchLatest: async () => {
      fetched = true;
    },
  });
  assert.strictEqual(updater.getState().mode, "off");
  await updater.check();
  assert.strictEqual(fetched, false);
  assert.strictEqual(vp.calls.downloaded, false);
});

test("Velopack install downloads an update and restarts into it", async () => {
  const vp = fakeVelopack({ update: UPDATE });
  const { updater, states, quits } = make({ velopack: vp.module });
  assert.strictEqual(updater.getState().mode, "velopack");

  const st = await updater.check();
  assert.strictEqual(st.status, "ready");
  assert.strictEqual(st.version, "0.3.0");
  assert.ok(vp.calls.downloaded);
  assert.deepStrictEqual(
    states.map((s) => s.status),
    ["checking", "downloading", "downloading", "downloading", "ready"],
  );

  const res = updater.restartToUpdate();
  assert.deepStrictEqual(res, { ok: true });
  assert.strictEqual(vp.calls.applied.info, UPDATE);
  assert.strictEqual(vp.calls.applied.restart, true);
  assert.strictEqual(quits(), 1);
});

test("Velopack install with no update reports up to date", async () => {
  const vp = fakeVelopack({ update: null });
  const { updater } = make({ velopack: vp.module });
  const st = await updater.check();
  assert.strictEqual(st.status, "up-to-date");
  assert.deepStrictEqual(updater.restartToUpdate().ok, false);
});

test("restart waits while books are being sent", async () => {
  const vp = fakeVelopack({ update: UPDATE });
  let busy = true;
  const { updater, quits } = make({ velopack: vp.module, isBusy: () => busy });
  await updater.check();
  const res = updater.restartToUpdate();
  assert.strictEqual(res.ok, false);
  assert.strictEqual(vp.calls.applied, null);
  assert.strictEqual(quits(), 0);
  busy = false;
  assert.strictEqual(updater.restartToUpdate().ok, true);
});

test("an update downloaded in an earlier session is offered at start", () => {
  const vp = fakeVelopack({ pending: { Version: "0.3.0" } });
  const { updater } = make({ velopack: vp.module });
  const st = updater.getState();
  assert.strictEqual(st.status, "ready");
  assert.strictEqual(st.version, "0.3.0");
});

test("deb, rpm and pacman installs link to a newer GitHub release", async () => {
  const vp = fakeVelopack({ installed: false });
  const { updater } = make({
    velopack: vp.module,
    fetchLatest: async () => ({ version: "0.3.0", url: "https://example/r" }),
  });
  assert.strictEqual(updater.getState().mode, "notify");
  const st = await updater.check();
  assert.strictEqual(st.status, "available");
  assert.strictEqual(st.url, "https://example/r");
  assert.strictEqual(updater.restartToUpdate().ok, false);
});

test("a missing velopack module falls back to the GitHub check", async () => {
  const { updater } = make({
    velopack: null,
    fetchLatest: async () => ({ version: "0.2.5", url: "x" }),
  });
  assert.strictEqual(updater.getState().mode, "notify");
  assert.strictEqual((await updater.check()).status, "up-to-date");
});

test("a failed check reports the error and can be retried", async () => {
  let fail = true;
  const { updater } = make({
    velopack: null,
    fetchLatest: async () => {
      if (fail) throw new Error("offline");
      return { version: "0.2.5" };
    },
  });
  const st = await updater.check();
  assert.strictEqual(st.status, "error");
  assert.strictEqual(st.error, "offline");
  fail = false;
  assert.strictEqual((await updater.check()).status, "up-to-date");
});

test("parallel checks share one request", async () => {
  let n = 0;
  const { updater } = make({
    velopack: null,
    fetchLatest: async () => {
      n++;
      return { version: "0.2.5" };
    },
  });
  await Promise.all([updater.check(), updater.check()]);
  assert.strictEqual(n, 1);
});
