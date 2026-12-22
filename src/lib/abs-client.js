const fs = require("fs");
const { pipeline } = require("stream/promises");

const { openRequest, request } = require("./server-http");

const MAX_REDIRECTS = 5;

/** Error for a 401 answer; `status` lets callers renew an SSO session. */
function unauthorized() {
  const e = new Error(
    "The server rejected the sign-in (401). Check the API key, or sign in again in Settings.",
  );
  e.status = 401;
  return e;
}

/**
 * Make an authenticated GET request to the ABS API.
 * @param {string} serverUrl  e.g. "https://abs.example.com"
 * @param {string} apiKey
 * @param {string} endpoint   e.g. "items/abc123"  (no leading /api/)
 */
async function absRequest(serverUrl, apiKey, endpoint) {
  const { status, body } = await request(`${serverUrl}/api/${endpoint}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (status === 401) throw unauthorized();
  try {
    return JSON.parse(body);
  } catch (e) {
    throw new Error("Could not parse response: " + e.message);
  }
}

/**
 * Download a URL (with Bearer auth) to a local file path.
 * Follows 301/302 redirects. A failed download leaves no file behind.
 * @param {object} [options]
 * @param {AbortSignal} [options.signal]  stops the download; it then rejects
 *   with an AbortError once the partial file is gone
 * @param {number} [options.connectTimeoutMs]
 * @param {number} [options.idleTimeoutMs]
 */
async function downloadFile(url, apiKey, destPath, options = {}, redirects = 0) {
  const res = await openRequest(url, {
    ...options,
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (res.statusCode === 301 || res.statusCode === 302) {
    res.resume();
    if (redirects >= MAX_REDIRECTS) {
      throw new Error("The server redirected the download too many times.");
    }
    const next = new URL(res.headers.location, url).toString();
    return downloadFile(next, apiKey, destPath, options, redirects + 1);
  }
  if (res.statusCode !== 200) {
    res.resume();
    if (res.statusCode === 401) throw unauthorized();
    throw new Error(`Server returned ${res.statusCode}`);
  }

  const file = fs.createWriteStream(destPath);
  const closed = new Promise((r) => file.once("close", r));
  try {
    await pipeline(res, file, { signal: options.signal });
  } catch (e) {
    await closed; // Windows can't delete a file that is still open
    fs.rmSync(destPath, { force: true });
    throw e;
  }
  return destPath;
}

module.exports = { absRequest, downloadFile };
