"use strict";

/**
 * Runs the real Windows copy script in PowerShell against a pretend
 * Shell.Application, whose Kindle changes with each look at its folder.
 * Skipped without PowerShell. This can't show how a real Kindle behaves.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("child_process");

const h = require("./helpers");
const { buildWindowsCopyScript, windowsCopyError } = require("../src/lib/kindle-transfer");

const shell = ["pwsh", "powershell"].find((c) => h.hasCommand(c));
const skip = shell ? false : "PowerShell not installed";
const NAME = "It's a Book.azw3";

/**
 * `before` is the listing before the copy, then `after` has one listing per
 * look, the last one repeating. A listing is null (no file) or
 * { size, date, viaSize }: viaSize reports it in .Size only.
 */
function run({ before = null, after, waitSeconds = 2, holdSeconds = 1, folder }) {
  const item = (l) =>
    l
      ? `@(New-Item2 '${NAME.replace(/'/g, "''")}' ${l.size} '${l.date || "new"}' $${!!l.viaSize})`
      : "@()";
  const fake = `
    function New-Item2($name, $size, $date, $viaSize) {
      $o = [pscustomobject]@{ Name = $name; Size = $(if ($viaSize) { $size } else { 0 }); ModifyDate = $date; Real = $(if ($viaSize) { $null } else { $size }) }
      $o | Add-Member ScriptMethod ExtendedProperty { param($p) $this.Real } -PassThru
    }
    $global:copied = $null; $global:looks = 0
    $global:before = ${item(before)}
    $global:after = @(${after.map((l) => `,(${item(l)})`).join("; ")})
    $docs = [pscustomobject]@{}
    $docs | Add-Member ScriptMethod Items {
      if (-not $global:copied) { return $global:before }
      $n = [Math]::Min($global:looks, ${after.length - 1}); $global:looks++
      return $global:after[$n]
    }
    $docs | Add-Member ScriptMethod CopyHere { param($p) $global:copied = $p }
    function Wrap($name, $folder) { [pscustomobject]@{ Name = $name; GetFolder = $folder } }
    function Folder($child) { $f = [pscustomobject]@{ Child = $child }; $f | Add-Member ScriptMethod Items { $this.Child } -PassThru }
    $global:sh = [pscustomobject]@{ Root = (Folder (Wrap 'Kindle' (Folder (Wrap 'Internal Storage' (Folder @((Wrap 'documents' $docs), (Wrap 'My Books' (Folder (Wrap 'It''s new' $docs))))))))) }
    $global:sh | Add-Member ScriptMethod NameSpace { param($n) $this.Root }
    function New-Object { param([string]$ComObject) $global:sh }
  `;
  const script = buildWindowsCopyScript({
    deviceName: "Kindle",
    storageName: "Internal Storage",
    srcPath: `C:\\Temp\\${NAME}`,
    filename: NAME,
    folder,
    expectedSize: 5000,
    waitSeconds,
    holdSeconds,
    pollMs: 20,
  });
  return new Promise((resolve, reject) =>
    execFile(shell, ["-NoProfile", "-NonInteractive", "-Command", fake + script], (err, stdout, stderr) =>
      err || stderr ? reject(new Error(stderr || err.message)) : resolve(stdout.trim()),
    ),
  );
}

const cases = [
  ["new book, listed at full size", { after: [{ size: 5000 }] }, "OK"],
  ["new book that grows while copying", { after: [null, { size: 100 }, { size: 3000 }, { size: 5000 }] }, "OK"],
  ["size only in the plain Size property", { after: [{ size: 5000, viaSize: true }] }, "OK"],
  ["book never appears", { after: [null] }, "MISSING"],
  ["copy stops part-way", { after: [{ size: 3000 }] }, "INCOMPLETE|3000"],
  ["older copy is never replaced", { before: { size: 4000, date: "old" }, after: [{ size: 4000, date: "old" }] }, "INCOMPLETE|4000"],
  ["older copy is replaced", { before: { size: 4000, date: "old" }, after: [{ size: 4000, date: "old" }, null, { size: 5000 }] }, "OK"],
  ["older copy of the same size, replaced", { before: { size: 5000, date: "old" }, after: [{ size: 5000, date: "old" }, { size: 5000 }], holdSeconds: 99 }, "OK"],
  ["older copy of the same size, no visible change", { before: { size: 5000, date: "old" }, after: [{ size: 5000, date: "old" }] }, "OK"],
  ["KOReader folder inside another folder", { after: [{ size: 5000 }], folder: ["my books", "It's new"] }, "OK"],
  ["Kindle reports no sizes", { after: [{ size: 0 }] }, "OK-UNVERIFIED"],
];

test("Windows copy script", { skip, concurrency: 3 }, async (t) => {
  await Promise.all(
    cases.map(([name, args, expected]) => t.test(name, async () => assert.equal(await run(args), expected))),
  );
});

test("Windows copy to a folder that isn't there", { skip }, async () => {
  await assert.rejects(run({ after: [{ size: 5000 }], folder: ["My Books", "gone"] }), /Books folder not found/);
});

test("Windows copy results", () => {
  assert.equal(windowsCopyError("OK\r\n", NAME), null);
  assert.equal(windowsCopyError("OK-UNVERIFIED\r\n", NAME), null);
  assert.match(windowsCopyError("MISSING\r\n", NAME), /didn't appear/);
  assert.match(windowsCopyError("INCOMPLETE|3000\r\n", NAME), /only partly copied/);
  assert.match(windowsCopyError("", NAME), /may not have completed/);
});
