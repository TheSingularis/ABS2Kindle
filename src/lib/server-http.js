const http = require("http");
const https = require("https");
const net = require("net");
const tls = require("tls");

/**
 * Every request to the Audiobookshelf server goes through here, so they all
 * get the same time limits and the same certificate check.
 *
 * Certificates are checked against Node's own list of authorities plus the
 * operating system's. A server that fails the check (self-signed, expired,
 * wrong name) is refused unless the user has trusted that exact certificate
 * for that host and port. Then only that certificate is accepted there.
 */

// Reaching the server: DNS, TCP and TLS together.
const CONNECT_TIMEOUT_MS = 15 * 1000;
// Longest silence while waiting for an answer or between two pieces of one.
// It starts again each time data arrives, so big downloads aren't cut off.
const IDLE_TIMEOUT_MS = 60 * 1000;

const UNTRUSTED = "certificate-untrusted";

// Verification failures reported by Node when it refuses a certificate.
const CERT_ERROR_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_SIGNATURE_FAILURE",
  "CERT_NOT_YET_VALID",
  "CERT_HAS_EXPIRED",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "INVALID_CA",
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

// Trusted certificates as { "host:port": "AA:BB:…" } (SHA-256 fingerprints).
let getTrusted = () => ({});
let onUntrusted = () => {};
// Fingerprints that passed the normal check since the app started, by host.
const verified = new Map();

/**
 * @param {object} opts
 * @param {() => object} opts.getTrustedCertificates
 * @param {(origin: string) => void} [opts.onUntrustedCertificate]
 */
function configureTrust({ getTrustedCertificates, onUntrustedCertificate }) {
  getTrusted = () => getTrustedCertificates() || {};
  onUntrusted = onUntrustedCertificate || (() => {});
}

/** Also accept authorities installed in the operating system. */
function useSystemCertificates() {
  try {
    const all = [
      ...tls.getCACertificates("default"),
      ...tls.getCACertificates("system"),
    ];
    tls.setDefaultCACertificates([...new Set(all)]);
  } catch (e) {
    console.warn("Could not read the system certificates:", e.message);
  }
}

function hostKey(url) {
  return `${url.hostname}:${url.port || 443}`;
}

/** URL hostnames keep the brackets of an IPv6 address; sockets don't want them. */
function socketHost(url) {
  return url.hostname.replace(/^\[|\]$/g, "");
}

function serverError(message, code) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function connectTimeoutError(url) {
  return serverError(
    `${url.host} didn't answer. Check that the server is running and that the Server URL is right.`,
    "ETIMEDOUT",
  );
}

function untrustedError(url) {
  const e = serverError(
    `The certificate of ${url.host} isn't trusted. Restart ABS2Kindle, or enter the Server URL again in Settings, to check it.`,
    UNTRUSTED,
  );
  onUntrusted(url.origin);
  return e;
}

/**
 * Open a TLS connection whatever the certificate, so it can be looked at.
 * Nothing is sent over it here.
 */
function connectUnchecked(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const host = socketHost(url);
    const socket = tls.connect({
      host,
      port: url.port || 443,
      servername: net.isIP(host) ? "" : host,
      ALPNProtocols: ["http/1.1"],
      rejectUnauthorized: false,
    });
    const timer = setTimeout(
      () => socket.destroy(connectTimeoutError(url)),
      timeoutMs,
    );
    socket.once("error", reject);
    socket.once("close", () => clearTimeout(timer));
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      socket.removeListener("error", reject);
      resolve(socket);
    });
  });
}

/**
 * Connection for a server with a trusted certificate. The certificate is
 * compared before the socket is handed over, so the token is never sent to
 * a server that shows a different one.
 */
async function connectTrusted(url, fingerprint, timeoutMs) {
  const socket = await connectUnchecked(url, timeoutMs);
  if (
    !socket.authorized &&
    socket.getPeerX509Certificate()?.fingerprint256 !== fingerprint
  ) {
    socket.destroy();
    throw untrustedError(url);
  }
  return socket;
}

/**
 * Start a request and resolve with the response once its headers are in.
 * The time limits keep running until the body has been read.
 */
function openRequest(
  target,
  {
    method = "GET",
    headers = {},
    signal,
    connectTimeoutMs = CONNECT_TIMEOUT_MS,
    idleTimeoutMs = IDLE_TIMEOUT_MS,
  } = {},
) {
  return new Promise((resolve, reject) => {
    const url = new URL(target);
    const secure = url.protocol === "https:";
    const options = {
      hostname: socketHost(url),
      port: url.port || (secure ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers,
      signal,
    };
    const fingerprint = secure ? getTrusted()[hostKey(url)] : null;
    if (fingerprint) {
      options.createConnection = (_, done) => {
        connectTrusted(url, fingerprint, connectTimeoutMs).then(
          (socket) => done(null, socket),
          (e) => done(e),
        );
      };
    }

    let response = null;
    const fail = (e) => {
      response?.destroy(e);
      req.destroy(e);
    };

    const req = (secure ? https : http).request(options, (res) => {
      response = res;
      if (secure && res.socket.authorized) {
        const cert = res.socket.getPeerX509Certificate();
        if (cert) verified.set(hostKey(url), cert.fingerprint256);
      }
      resolve(res);
    });

    const connectTimer = setTimeout(
      () => fail(connectTimeoutError(url)),
      connectTimeoutMs,
    );
    req.once("close", () => clearTimeout(connectTimer));
    req.once("socket", (socket) => {
      const connected = () => {
        clearTimeout(connectTimer);
        req.setTimeout(idleTimeoutMs, () =>
          fail(
            serverError(
              `${url.host} stopped responding. Check that the server is running and try again.`,
              "ETIMEDOUT",
            ),
          ),
        );
      };
      // Reused and trusted-certificate sockets are connected already.
      if (req.reusedSocket || fingerprint) connected();
      else socket.once(secure ? "secureConnect" : "connect", connected);
    });
    req.on("error", (e) => {
      clearTimeout(connectTimer);
      reject(CERT_ERROR_CODES.has(e.code) ? untrustedError(url) : e);
    });
    req.end();
  });
}

/** Make a request and read the whole answer as text. */
async function request(target, options) {
  const res = await openRequest(target, options);
  res.setEncoding("utf8");
  let body = "";
  for await (const chunk of res) body += chunk;
  return { status: res.statusCode, headers: res.headers, body };
}

/** Same, with the body parsed as JSON when it is JSON. */
async function requestJson(target, options) {
  const r = await request(target, options);
  try {
    return { ...r, body: JSON.parse(r.body) };
  } catch {
    return r;
  }
}

const REASONS = {
  DEPTH_ZERO_SELF_SIGNED_CERT: "It is self-signed.",
  SELF_SIGNED_CERT_IN_CHAIN:
    "It was issued by an authority your computer doesn't know.",
  CERT_HAS_EXPIRED: "It has expired.",
  CERT_NOT_YET_VALID: "It isn't valid yet.",
  ERR_TLS_CERT_ALTNAME_INVALID: "It was issued for a different address.",
};

/** "CN=abs.local\nO=Home" → "abs.local" */
function commonName(name) {
  const lines = (name || "").split("\n");
  const cn = lines.find((l) => l.startsWith("CN="));
  return cn ? cn.slice(3) : lines.join(", ") || "Not given";
}

/**
 * Look at a server's certificate without sending it anything.
 * Resolves with { trusted: true } or with the details to show the user.
 */
async function checkCertificate(serverUrl) {
  const url = new URL(serverUrl);
  if (url.protocol !== "https:") return { trusted: true };
  const socket = await connectUnchecked(url, CONNECT_TIMEOUT_MS);
  const cert = socket.getPeerX509Certificate();
  const { authorized, authorizationError } = socket;
  socket.destroy();
  if (authorized) return { trusted: true };
  const known = getTrusted()[hostKey(url)];
  if (cert && cert.fingerprint256 === known) return { trusted: true };
  return {
    trusted: false,
    certificate: {
      key: hostKey(url),
      host: url.host,
      changed: !!known,
      reason:
        REASONS[authorizationError?.code || authorizationError] ||
        "Your computer can't confirm who issued it.",
      subject: commonName(cert?.subject),
      issuer: commonName(cert?.issuer),
      validTo: cert ? new Date(cert.validTo).toISOString() : null,
      fingerprint: cert?.fingerprint256 ?? null,
    },
  };
}

/**
 * For Electron's certificate-error event: should the window accept this
 * certificate? Yes when the user trusted it, or when our own requests to the
 * same host have verified it (Chromium doesn't read every system store).
 * @param {string} target       URL being loaded
 * @param {string} fingerprint  "sha256/<base64>", as Electron gives it
 */
function isCertificateAccepted(target, fingerprint) {
  try {
    const key = hostKey(new URL(target));
    const hex = Buffer.from(
      fingerprint.replace(/^sha256\//, ""),
      "base64",
    ).toString("hex");
    return [getTrusted()[key], verified.get(key)].some(
      (f) => !!f && f.replace(/:/g, "").toLowerCase() === hex,
    );
  } catch {
    return false;
  }
}

module.exports = {
  UNTRUSTED,
  configureTrust,
  useSystemCertificates,
  openRequest,
  request,
  requestJson,
  checkCertificate,
  isCertificateAccepted,
};
