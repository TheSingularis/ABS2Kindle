const { execFile } = require("child_process");

/**
 * Folders on a Windows MTP Kindle. Windows gives them no drive letter, so
 * PowerShell has to walk to them through Shell.Application, one name at a time.
 */

// Escape single quotes for PowerShell single-quoted strings by doubling them.
const psEsc = (s) => s.replace(/'/g, "''");

/** The folder books go to: Amazon's own unless KOReader's is in use. */
const bookFolder = (device) => device?.koreaderFolder ?? ["documents"];

/**
 * PowerShell that sets $docs to a folder inside $storage, or $null if it isn't
 * there. `folder` is a list of names, such as ["documents"].
 */
function findFolderScript(folder) {
  return `
        $docs = $storage
        foreach ($part in ${folder.map((name) => `'${psEsc(name)}'`).join(", ")}) {
          $docs = $docs.GetFolder.Items() | Where-Object { $_.Name -eq $part } | Select-Object -First 1
          if (-not $docs) { break }
        }`;
}

const openFolderScript = (device, folder) => `
        $shell = New-Object -ComObject Shell.Application
        $dev = $shell.NameSpace(17).Items() | Where-Object { $_.Name -eq '${psEsc(device.deviceName)}' }
        if (-not $dev) { Write-Error "Device not found"; exit 1 }
        $storage = $dev.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(device.storageName)}' }
        if (-not $storage) { Write-Error "Storage not found"; exit 1 }
        ${findFolderScript(folder)}
        if (-not $docs) { Write-Error "Folder not found"; exit 1 }`;

function runPowerShell(script, options) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, ...options },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()));
        else resolve(stdout.trim());
      },
    );
  });
}

/** Names of everything in a folder. Rejects if the folder isn't there. */
async function listFolder(device, folder) {
  const stdout = await runPowerShell(
    `${openFolderScript(device, folder)}
        foreach ($f in $docs.GetFolder.Items()) { Write-Output $f.Name }`,
  );
  return stdout.split("\n").map((l) => l.trim()).filter(Boolean);
}

/**
 * Copy one file to a folder on this computer and return its path there. The
 * caller deletes it. Resolves when the file appears, which can be before it is
 * complete.
 */
function copyFromKindle(device, folder, filename, destDir) {
  return runPowerShell(
    `${openFolderScript(device, folder)}
        $file = $docs.GetFolder.Items() | Where-Object { $_.Name -eq '${psEsc(filename)}' }
        if (-not $file) { Write-Error "File not found"; exit 1 }
        $shell.NameSpace('${psEsc(destDir)}').CopyHere($file)
        $dest = Join-Path '${psEsc(destDir)}' '${psEsc(filename)}'
        $timeout = 60; $elapsed = 0
        while ($elapsed -lt $timeout) {
          if (Test-Path -LiteralPath $dest) { Write-Output $dest; exit 0 }
          Start-Sleep -Milliseconds 500; $elapsed += 0.5
        }
        Write-Error "Timeout waiting for copy"; exit 1`,
    { timeout: 90000 },
  );
}

module.exports = {
  bookFolder,
  copyFromKindle,
  findFolderScript,
  listFolder,
  openFolderScript,
  psEsc,
};
