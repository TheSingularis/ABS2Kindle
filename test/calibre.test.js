"use strict";

// Unit tests for src/lib/calibre.js — no Calibre needed.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { detectCalibre, resolveEbookConvert } = require("../src/lib/calibre");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_calibre_"));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function tool(...parts) {
  const p = path.join(work, ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "#!/bin/sh\n", { mode: 0o755 });
  return p;
}

/** Run fn with some environment variables and, optionally, another platform. */
function withEnv(env, platform, fn) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const savedPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.assign(process.env, env);
  if (platform) Object.defineProperty(process, "platform", { ...savedPlatform, value: platform });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", savedPlatform);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("an empty path finds ebook-convert on PATH", { skip: process.platform === "win32" }, () => {
  const p = tool("bin", "ebook-convert");
  withEnv({ PATH: `${path.dirname(p)}:${process.env.PATH}` }, null, () => {
    for (const empty of [undefined, null, "", "   "]) {
      const r = detectCalibre(empty);
      assert.equal(r.found, true);
      assert.equal(r.path, p);
      assert.equal(r.customPath, "");
      assert.equal(resolveEbookConvert(empty), "ebook-convert");
    }
  });
});

test("an empty path finds Windows install folders", () => {
  const p = tool("LocalAppData", "Calibre2", "ebook-convert.exe");
  const env = {
    ProgramFiles: path.join(work, "none"),
    "ProgramFiles(x86)": path.join(work, "none"),
    LOCALAPPDATA: path.join(work, "LocalAppData"),
  };
  withEnv(env, "win32", () => {
    assert.equal(detectCalibre("").path, p);
    assert.equal(resolveEbookConvert(""), p);
  });
  withEnv({ ...env, LOCALAPPDATA: path.join(work, "none") }, "win32", () => {
    assert.equal(detectCalibre("").found, false);
    assert.equal(resolveEbookConvert(""), "ebook-convert");
  });
});

test("a custom path can be the tool, its folder, a portable folder or Calibre itself", () => {
  for (const [platform, ext] of [["linux", ""], ["win32", ".exe"]]) {
    const p = tool(platform, "Calibre", `ebook-convert${ext}`);
    const gui = tool(platform, "Calibre", `calibre${ext}`);
    const portable = tool(platform, `calibre-portable${ext}`);
    const dir = path.dirname(p);
    withEnv({}, platform, () => {
      for (const custom of [p, `  ${p} `, `"${p}"`, dir, path.dirname(dir), gui, portable]) {
        assert.equal(resolveEbookConvert(custom), p, custom);
        assert.equal(detectCalibre(custom).path, p, custom);
      }
    });
  }
});

test("a custom path can start with ~", () => {
  const p = tool("home", "apps", "ebook-convert");
  withEnv({ HOME: path.join(work, "home") }, "linux", () => {
    assert.equal(resolveEbookConvert("~/apps"), p);
  });
});

test("a wrong custom path is reported, with no fallback to the automatic one", () => {
  const p = tool("bin2", "ebook-convert");
  fs.mkdirSync(path.join(work, "empty"));
  withEnv({ PATH: `${path.dirname(p)}:${process.env.PATH}` }, "linux", () => {
    for (const custom of [path.join(work, "nope"), path.join(work, "empty"), "ebook-convert"]) {
      assert.equal(resolveEbookConvert(custom), null);
      const r = detectCalibre(custom);
      assert.equal(r.found, false);
      assert.equal(r.path, null);
      assert.equal(r.customPath, custom);
    }
  });
});
