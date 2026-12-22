const fs = require("fs");
const path = require("path");
const execFile = require("child_process").execFile;
const { execFileCancellable } = require("./cancel");

const DOLPHIN_BLOCKING_ERROR = "DOLPHIN_BLOCKING";
const CALIBRE_NOT_FOUND_ERROR = "CALIBRE_NOT_FOUND";

/**
 * Resolve the ebook-convert executable path.
 * On Windows, Calibre is typically not in PATH, so we probe known install dirs.
 */
function resolveEbookConvert() {
  if (process.platform === "win32") {
    const candidates = [
      path.join(
        process.env["ProgramFiles"] || "C:\\Program Files",
        "Calibre2",
        "ebook-convert.exe",
      ),
      path.join(
        process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
        "Calibre2",
        "ebook-convert.exe",
      ),
      path.join(
        process.env["LOCALAPPDATA"] || "",
        "Calibre2",
        "ebook-convert.exe",
      ),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "ebook-convert";
}

/**
 * Detect the ebook format of a downloaded file from its magic bytes as the download endpoint returns a raw binary stream with no file extension.
 * Returns 'epub', 'mobi', or 'unknown'.
 * EPUB files are ZIP archives (PK\x03\x04 magic).
 * MOBI/AZW/AZW3 files are PalmDB files with 'BOOKMOBI' at offset 60.
 */
function detectEbookFormat(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(68);
    const bytesRead = fs.readSync(fd, buf, 0, 68, 0);
    fs.closeSync(fd);
    if (
      bytesRead >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      buf[2] === 0x03 &&
      buf[3] === 0x04
    ) {
      return "epub";
    }
    if (bytesRead >= 68 && buf.toString("ascii", 60, 68) === "BOOKMOBI") {
      return "mobi";
    }
  } catch (_) {}
  return "unknown";
}

/**
 * Convert an EPUB to AZW3 using Calibre's ebook-convert.
 * Throws if ebook-convert is not installed or the conversion fails, or
 * CANCELLED_ERROR if the optional AbortSignal stops it.
 */
function convertEpubToAzw3(epubPath, azw3Path, { signal } = {}) {
  if (fs.existsSync(azw3Path)) fs.unlinkSync(azw3Path);
  return new Promise((resolve, reject) => {
    execFileCancellable(
      resolveEbookConvert(),
      [epubPath, azw3Path, "--output-profile=kindle_pw3"],
      { timeout: 180_000 },
      signal,
      (err) => {
        if (!err) return resolve();
        if (err.code === "ENOENT")
          return reject(new Error(CALIBRE_NOT_FOUND_ERROR));
        reject(err);
      },
    );
  });
}

/**
 * Overwrite EXTH type-113 (primary ASIN) in an AZW3 file in-place.
 *
 * Calibre writes a 36-byte UUID into this record. We write the 10-byte ASIN
 * into the first 10 bytes and null-pad the remaining 26 bytes. The declared
 * record length (rlen = 44) and the total file size are unchanged, so no
 * PalmDB record-list offsets are disturbed.
 *
 * See .vscode/notes/azw3-asin-injection.md for the full rationale.
 */
function injectAsinIntoAzw3(filePath, asin) {
  const buf = fs.readFileSync(filePath);

  const exthOffset = buf.indexOf(Buffer.from("EXTH"));
  if (exthOffset < 0) throw new Error("EXTH section not found in AZW3 file");

  const recordCount = buf.readUInt32BE(exthOffset + 8);
  const asinBytes = Buffer.from(asin, "utf8");

  let pos = exthOffset + 12;
  let type113DataOffset = -1;
  let type113DataLen = 0;

  for (let i = 0; i < recordCount; i++) {
    const rtype = buf.readUInt32BE(pos);
    const rlen = buf.readUInt32BE(pos + 4);
    if (rtype === 113) {
      type113DataOffset = pos + 8;
      type113DataLen = rlen - 8;
      break;
    }
    pos += rlen;
  }

  if (type113DataOffset < 0)
    throw new Error("EXTH type-113 record not found — cannot inject ASIN");
  if (asinBytes.length > type113DataLen)
    throw new Error(
      `ASIN (${asinBytes.length} B) exceeds type-113 data slot (${type113DataLen} B)`,
    );

  const sizeBefore = buf.length;
  asinBytes.copy(buf, type113DataOffset);
  buf.fill(
    0,
    type113DataOffset + asinBytes.length,
    type113DataOffset + type113DataLen,
  );
  fs.writeFileSync(filePath, buf);

  // Sanity-check: file size must not change (would corrupt PalmDB offsets)
  const sizeAfter = fs.statSync(filePath).size;
  if (sizeAfter !== sizeBefore)
    throw new Error(
      `AZW3 size changed after ASIN injection (${sizeBefore} → ${sizeAfter}) — aborting`,
    );
}

/**
 * Parse the ASIN from EXTH type-113 in a Buffer containing (at least the
 * first 64 KB of) an AZW3/MOBI file.
 * Returns the ASIN string, or null if not present / unreadable.
 * Never throws.
 */
function readAsinFromBuffer(buf) {
  try {
    const exthOffset = buf.indexOf(Buffer.from("EXTH"));
    if (exthOffset < 0) return null;

    const recordCount = buf.readUInt32BE(exthOffset + 8);
    let pos = exthOffset + 12;

    for (let i = 0; i < recordCount; i++) {
      if (pos + 8 > buf.length) break;
      const rtype = buf.readUInt32BE(pos);
      const rlen = buf.readUInt32BE(pos + 4);
      if (rtype === 113) {
        const data = buf.slice(pos + 8, pos + rlen);
        const asin = data.toString("utf8").replace(/\0+$/, "").trim();
        return asin.length > 0 ? asin : null;
      }
      if (rlen < 8) break;
      pos += rlen;
    }
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Read the ASIN from EXTH type-113 in an AZW3/MOBI file on disk.
 * Returns the ASIN string (trimmed of null padding), or null if not found.
 * Never throws — any read/parse error returns null.
 */
function readAsinFromAzw3(filePath) {
  try {
    // Read only the first 64 KB — the EXTH section is always near the start
    const fd = fs.openSync(filePath, "r");
    const headBuf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, headBuf, 0, headBuf.length, 0);
    fs.closeSync(fd);
    return readAsinFromBuffer(headBuf.slice(0, bytesRead));
  } catch (_) {
    return null;
  }
}

/**
 * Copy srcPath to destPath on the Kindle using the appropriate method:
 *  - kmtpd (KDE): kioclient5, speaks KIO natively alongside kmtpd
 *  - GVFS/USB:    fs.copyFileSync, then gio copy as fallback
 *  - Fallback failure: throws DOLPHIN_BLOCKING_ERROR sentinel
 */
async function copyToKindle(srcPath, destPath, device) {
  const { execFile } = require("child_process");

  // ── KDE/kmtpd: use kioclient5 ────────────────────────────────
  if (device && device.via === "kmtpd") {
    const filename = path.basename(destPath);
    const kioDestUri = `${device.kioDocumentsUri}/${filename}`;
    await new Promise((resolve, reject) => {
      execFile(
        "kioclient5",
        [
          "--noninteractive",
          "--overwrite",
          "copy",
          `file://${srcPath}`,
          kioDestUri,
        ],
        { timeout: 60000 },
        (err, _stdout, stderr) => {
          if (err) {
            reject(
              new Error(
                `kioclient5 copy failed: ${(stderr || err.message).trim()}`,
              ),
            );
          } else {
            resolve();
          }
        },
      );
    });
    return;
  }

  // ── Windows ───────────────────────────────
  const filename = path.basename(destPath);

  if (process.platform === "win32") {
    if (device && device.isMtpWindows) {
      await copyToKindleWindows(
        srcPath,
        device.deviceName,
        device.storageName,
        filename,
      );
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
    return;
  } else if (process.platform === "linux") {
    // ── Linux (non-KDE): try direct fs copy, then gio fallback ───────

    // ── Attempt 1: direct fs copy (GVFS FUSE / USB mass storage) ─
    try {
      fs.copyFileSync(srcPath, destPath);
      return;
    } catch (e1) {
      console.warn(
        "copyToKindle: fs.copyFileSync failed, trying gio:",
        e1.message,
      );
      // A full Kindle isn't busy, and gio would fail the same way.
      if (e1.code === "ENOSPC") {
        throw new Error("There isn't enough free space on the Kindle");
      }
    }

    // ── Attempt 2: gio copy ──────────────────────────────────────
    try {
      await new Promise((resolve, reject) => {
        execFile(
          "gio",
          ["copy", srcPath, destPath],
          { timeout: 30000 },
          (err, _stdout, stderr) => {
            if (err) {
              reject(
                new Error(`gio copy failed: ${(stderr || err.message).trim()}`),
              );
            } else {
              resolve();
            }
          },
        );
      });
      return;
    } catch (e2) {
      console.warn("copyToKindle: gio copy failed:", e2.message);
    }
  }

  // ── Both methods failed ──────────────────────────────────────
  throw new Error(DOLPHIN_BLOCKING_ERROR);
}

/**
 * Build the PowerShell script that copies one file to a Windows MTP Kindle.
 *
 * CopyHere returns no result and gives no notice when it finishes, and the
 * copy dies with this process, so the script stays alive until the Kindle
 * lists the file at its full size. Its last line is one of:
 *
 *   OK                 the file is there and its size matches
 *   OK-UNVERIFIED      the file is there but the Kindle doesn't report sizes
 *   INCOMPLETE|<size>  timed out, the file is there with another size
 *   MISSING            timed out, the file never appeared
 *
 * If an older file already has the name, a matching size alone could be that
 * old file. The script then waits to see it change, or for holdSeconds.
 */
function buildWindowsCopyScript({
  deviceName,
  storageName,
  srcPath,
  filename,
  expectedSize,
  waitSeconds,
  holdSeconds,
  pollMs = 500,
}) {
  // Escape single quotes for PowerShell single-quoted strings by doubling them
  const psEsc = (s) => s.replace(/'/g, "''");
  return `
        $shell = New-Object -ComObject Shell.Application
        $device = $shell.NameSpace(17).Items() | Where-Object { $_.Name -eq '${psEsc(deviceName)}' }
        if (-not $device) { Write-Error "Device not found"; exit 1 }
        $storage = $device.GetFolder.Items() | Where-Object { $_.Name -like '*${psEsc(storageName)}*' }
        if (-not $storage) { Write-Error "Storage not found"; exit 1 }
        $docs = $storage.GetFolder.Items() | Where-Object { $_.Name -eq 'documents' }
        if (-not $docs) { Write-Error "Documents folder not found"; exit 1 }
        $docsFolder = $docs.GetFolder

        function Find-Book {
            $docsFolder.Items() | Where-Object { $_.Name -eq '${psEsc(filename)}' } | Select-Object -First 1
        }
        # 0 means the Kindle didn't report a size.
        function Get-BookSize($item) {
            $size = 0
            try { $size = [uint64]$item.ExtendedProperty('System.Size') } catch {}
            if (-not $size) { try { $size = [uint64]$item.Size } catch {} }
            return $size
        }

        $expected = [uint64]${expectedSize}
        $old = Find-Book
        $changed = -not $old
        if ($old) { $oldSize = Get-BookSize $old; $oldDate = [string]$old.ModifyDate }

        $docsFolder.CopyHere('${psEsc(srcPath)}')

        $clock = [System.Diagnostics.Stopwatch]::StartNew()
        $sizeMatches = 0
        $size = $null
        while ($clock.Elapsed.TotalSeconds -lt ${waitSeconds}) {
            Start-Sleep -Milliseconds ${pollMs}
            $book = Find-Book
            if (-not $book) { $changed = $true; $sizeMatches = 0; $size = $null; continue }
            $size = Get-BookSize $book
            if ($size -ne $oldSize -or [string]$book.ModifyDate -ne $oldDate) { $changed = $true }
            $held = $clock.Elapsed.TotalSeconds -ge ${holdSeconds}
            if ($size -eq 0) {
                if ($held) { Write-Output "OK-UNVERIFIED"; exit 0 }
            } elseif ($size -eq $expected) {
                # Twice in a row, in case it is listed before it is written.
                $sizeMatches++
                if ($sizeMatches -ge 2 -and ($changed -or $held)) { Write-Output "OK"; exit 0 }
            } else {
                $sizeMatches = 0
            }
        }
        if ($null -eq $size) { Write-Output "MISSING" } else { Write-Output "INCOMPLETE|$size" }
        `;
}

/** Turn the copy script's output into an error message, or null on success. */
function windowsCopyError(stdout, filename) {
  const result = stdout.trim().split("\n").pop().trim();
  if (result === "OK") return null;
  if (result === "OK-UNVERIFIED") {
    console.warn(
      `copyToKindle: "${filename}" is on the Kindle, but Windows didn't report its size`,
    );
    return null;
  }
  if (result === "MISSING") {
    return "The book didn't appear on the Kindle. Check that the Kindle is unlocked and has free space, then try again.";
  }
  if (!result.startsWith("INCOMPLETE")) return "Copy may not have completed";
  return "The book was only partly copied. Remove it from the Kindle, check the free space, then try again.";
}

function copyToKindleWindows(srcPath, deviceName, storageName, filename) {
  return new Promise((resolve, reject) => {
    // CopyHere copies the file keeping its source filename, so we rename the
    // tmp file to the desired destination name before copying, then restore it.
    const srcDir = path.dirname(srcPath);
    const renamedPath = path.join(srcDir, filename);
    let expectedSize = 0;
    try {
      expectedSize = fs.statSync(srcPath).size;
      fs.renameSync(srcPath, renamedPath);
    } catch (e) {
      return reject(new Error(`Failed to stage file for copy: ${e.message}`));
    }

    // Allow for a slow 1 MB/s, on top of a minute to get going.
    const megabytes = Math.ceil(expectedSize / 1e6);
    const waitSeconds = 60 + megabytes;
    const script = buildWindowsCopyScript({
      deviceName,
      storageName,
      srcPath: renamedPath.replace(/\//g, "\\"),
      filename,
      expectedSize,
      waitSeconds,
      holdSeconds: 10 + Math.ceil(megabytes / 2),
    });
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      // CopyHere itself may block for the whole copy before the wait starts.
      { timeout: (waitSeconds * 2 + 60) * 1000 },
      (err, stdout, stderr) => {
        // Restore original tmp filename so main.js can clean it up normally
        try {
          fs.renameSync(renamedPath, srcPath);
        } catch (_) {}
        if (err?.killed)
          return reject(new Error("Copying to the Kindle took too long"));
        if (err) return reject(new Error(stderr || err.message));
        const problem = windowsCopyError(stdout, filename);
        if (problem) reject(new Error(problem));
        else resolve();
      },
    );
  });
}

module.exports = {
  DOLPHIN_BLOCKING_ERROR,
  CALIBRE_NOT_FOUND_ERROR,
  resolveEbookConvert,
  detectEbookFormat,
  convertEpubToAzw3,
  injectAsinIntoAzw3,
  readAsinFromBuffer,
  readAsinFromAzw3,
  copyToKindle,
  buildWindowsCopyScript,
  windowsCopyError,
};
