// Removes private details from text before it reaches the log file or the
// clipboard. People paste diagnostics into public issues, so when in doubt a
// rule here removes too much rather than too little.

const net = require("net");

// Addresses that are the same for everyone and help to read a log.
const PUBLIC_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "calibre-ebook.com",
]);

const SECRET_KEY = /key|token|secret|password/i;

// Names every Kindle of that model has. Any other name was chosen by its owner.
const GENERIC_KINDLE =
  /^(?:amazon )?kindle(?: (?:paperwhite|oasis|scribe|voyage|colorsoft|basic|touch|keyboard|signature|edition|internal|storage|\d{1,2}))*$/i;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function wholeWord(value) {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`,
    "giu",
  );
}

function redactIpv6(text) {
  return text.replace(
    /(?<![\w:.])[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*(?:%\w+)?(?![\w:])/gi,
    (match) => {
      const address = match.replace(/\.+$/, "");
      const withoutPort = address.replace(/:\d{1,5}$/, "");
      return net.isIPv6(address) || net.isIPv6(withoutPort)
        ? "[ip]" + match.slice(address.length)
        : match;
    },
  );
}

function redactUrl(match) {
  try {
    const url = new URL(match);
    if (PUBLIC_HOSTS.has(url.hostname)) return url.origin + url.pathname;
  } catch {}
  return "[address]";
}

/**
 * @param {object} opts
 * @param {() => object} opts.getSettings  the live settings; every secret and
 *   the server address in them is removed from the text
 * @param {string} [opts.homeDir]
 */
function createRedactor({ getSettings = () => ({}), homeDir = "" } = {}) {
  // Values stay hidden after they change: an old token or the previous server
  // address is still private.
  const hidden = new Map(); // value → { label, pattern }

  /** Replace this value with "[label]" from now on. */
  function hide(value, label) {
    if (typeof value !== "string") return;
    const text = value.trim();
    if (!text || hidden.has(text)) return;
    // Replacing a very short title everywhere would garble the log, so those
    // are only removed where they are quoted.
    const pattern =
      text.length < 4
        ? new RegExp(`(?<=["'])${escapeRegExp(text)}(?=["'])`, "gi")
        : wholeWord(text);
    hidden.set(text, { label: `[${label}]`, pattern });
  }

  function hideSecret(value) {
    if (typeof value !== "string" || value.length < 4 || hidden.has(value)) return;
    // Not limited to whole words: a secret can be glued to other text.
    hidden.set(value, {
      label: "[secret]",
      pattern: new RegExp(escapeRegExp(value), "g"),
    });
  }

  function hideServer(serverUrl) {
    if (typeof serverUrl !== "string" || !serverUrl) return;
    hide(serverUrl.replace(/\/+$/, ""), "server");
    try {
      const { host, hostname } = new URL(serverUrl);
      hide(host, "server");
      hide(hostname, "server");
    } catch {}
  }

  function hideDevice(device) {
    for (const name of [device?.name, device?.deviceName]) {
      if (typeof name !== "string" || GENERIC_KINDLE.test(name.trim())) continue;
      hide(name, "device");
      hide(name.replace(/'/g, "''"), "device"); // as quoted in PowerShell
    }
  }

  function redact(input) {
    let text = String(input);
    const settings = getSettings() || {};
    for (const [key, value] of Object.entries(settings)) {
      if (SECRET_KEY.test(key)) hideSecret(value);
    }
    hideServer(settings.serverUrl);
    // { "host:port": "certificate fingerprint" } for self-signed servers.
    for (const [host, fingerprint] of Object.entries(settings.trustedCertificates || {})) {
      hideServer(`https://${host}`);
      hide(host, "server");
      hide(fingerprint, "fingerprint");
    }

    // Longest first, so a full address goes before the host name inside it.
    const known = [...hidden].sort((a, b) => b[0].length - a[0].length);
    for (const [, { label, pattern }] of known) {
      text = text.replace(pattern, () => label);
    }

    // Secrets that aren't in the settings, by what they look like.
    text = text
      .replace(/\beyJ[\w-]+(?:\.[\w-]*)*/g, "[secret]")
      .replace(/\b(Bearer|Basic)\s+[^\s"',]+/gi, "$1 [secret]")
      .replace(/\b((?:set-)?cookie["']?\s*[:=]\s*).*/gi, "$1[secret]")
      .replace(
        /([\w-]*(?:token|api[_-]?key|secret|password|verifier|challenge)["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi,
        "$1[secret]",
      )
      .replace(/\b(?:[0-9A-F]{2}:){15,}[0-9A-F]{2}\b/gi, "[fingerprint]")
      .replace(/([?&](?:code|state|key)=)[^\s"'&]+/gi, "$1[secret]");

    // Addresses.
    text = text
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>)\]]+/gi, redactUrl)
      .replace(/(\[server\][^\s"'?]*)\?[^\s"']*/g, "$1")
      .replace(/\babs2kindle:\/\/[^\s"']+/gi, "abs2kindle://[link]")
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
      .replace(/\b(ENOTFOUND|EAI_AGAIN)\s+[^\s,[]+/g, "$1 [address]")
      .replace(/\b(DNS:|Host:\s*|CN\s?=\s?)[^\s,"'[\]]+/g, "$1[address]")
      .replace(
        /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d]|\.\d)/g,
        "[ip]",
      );
    text = redactIpv6(text);

    // Your name in folders.
    if (homeDir && homeDir.length > 1) {
      text = text.replace(
        new RegExp(`${escapeRegExp(homeDir)}(?![\\p{L}\\p{N}_-])`, "giu"),
        "~",
      );
    }
    text = text
      .replace(/([\\/]+Users[\\/]+)[^\\/:"\n]+/gi, "$1[user]")
      .replace(/(\/(?:home|run\/media|media)\/)[^/\s"']+/g, "$1[user]");

    // The Kindle's name and serial number, and which books are on it.
    text = text
      .replace(/[\p{L}\p{N}]+['’]{1,2}s\s+(?:\w+\s+)?Kindle\b/giu, "[device]")
      .replace(/\bmtp:host=[^/\s"']+/g, "mtp:host=[device]")
      .replace(/\bmtp:\/+[^/"'\n]+/g, "mtp:/[device]")
      .replace(/(?<![A-Za-z0-9])[GB][0-9A-Z]{15}(?![A-Za-z0-9])/g, "[serial]")
      .replace(/(?<![A-Za-z0-9])B0[0-9A-Z]{8}(?![A-Za-z0-9])/g, "[asin]")
      .replace(/\b(asin=)(?!null\b)[^\s,]+/gi, "$1[asin]")
      .replace(
        /([^\\/:"\n]{1,200})\.(azw3|azw|mobi|epub|pdf|cbz|cbr|cb7|kfx)\b/gi,
        // Our own temporary files are named after a random ID, not the book.
        (match, name, ext) =>
          /^abs2k_[\w-]+$/.test(name)
            ? match
            : `${/^\s/.test(name) ? " " : ""}[book].${ext}`,
      );
    return text;
  }

  return { redact, hide, hideServer, hideDevice };
}

module.exports = { createRedactor };
