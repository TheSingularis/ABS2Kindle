const { execFile } = require("child_process");

// kioclient5 reads its arguments as URLs, so "#" would start a fragment, "?" a
// query and "%41" would turn into "A". Everything else can stay as it is.
function encodeKioSegment(name) {
  return name.replace(/[%#?]/g, encodeURIComponent);
}

/**
 * Add a file or folder name to a kio URL. Use this for every name that comes
 * from a device or a book title: without it, "#1 Bestseller.azw3" in
 * "mtp:/Kindle/Internal Storage/documents" points at the documents folder.
 */
function kioJoin(baseUri, ...names) {
  return [baseUri.replace(/\/$/, ""), ...names.map(encodeKioSegment)].join("/");
}

/**
 * Run a command without a shell and resolve with its output. Rejects if it
 * fails, with the command's own error message when it gave one.
 */
function runCommand(command, args, { timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { encoding: "utf8", timeout },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || "").trim() || err.message));
        else resolve(stdout);
      },
    );
    child.stdin?.end();
  });
}

/**
 * Run kioclient5. kmtpd handles one operation at a time, so wait for each call
 * to finish before starting the next.
 */
const runKioclient = (args, options) =>
  runCommand("kioclient5", ["--noninteractive", ...args], options);

module.exports = { kioJoin, runCommand, runKioclient };
