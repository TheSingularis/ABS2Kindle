"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const net = require("net");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const {
  UNTRUSTED,
  configureTrust,
  request,
  checkCertificate,
  isCertificateAccepted,
} = require("../src/lib/server-http");
const { absRequest, downloadFile } = require("../src/lib/abs-client");
const { postRefresh } = require("../src/lib/auth");
const { hasCommand } = require("./helpers");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_http_"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function listen(t, server) {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  return server.address().port;
}

test("time limits", async (t) => {
  await t.test("a server that never answers fails instead of hanging", async (t) => {
    const port = await listen(t, http.createServer(() => {}));
    await assert.rejects(
      request(`http://127.0.0.1:${port}/ping`, { idleTimeoutMs: 100 }),
      (e) => e.code === "ETIMEDOUT" && /stopped responding/.test(e.message),
    );
  });

  await t.test("a TLS handshake that never finishes fails", async (t) => {
    const sockets = [];
    const port = await listen(t, net.createServer((s) => sockets.push(s)));
    await assert.rejects(
      request(`https://127.0.0.1:${port}/ping`, { connectTimeoutMs: 100 }),
      (e) => e.code === "ETIMEDOUT" && /didn't answer/.test(e.message),
    );
    sockets.forEach((s) => s.destroy());
  });

  await t.test("a stalled download fails and leaves no file", async (t) => {
    const port = await listen(
      t,
      http.createServer((_, res) => {
        res.writeHead(200, { "Content-Length": 1000 });
        res.write("part");
      }),
    );
    const dest = path.join(tmp, "stalled");
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/x`, "k", dest, { idleTimeoutMs: 100 }),
      /stopped responding/,
    );
    assert.strictEqual(fs.existsSync(dest), false);
  });

  await t.test("a dropped download fails and leaves no file", async (t) => {
    const port = await listen(
      t,
      http.createServer((_, res) => {
        res.writeHead(200, { "Content-Length": 1000 });
        res.write("part", () => res.destroy());
      }),
    );
    const dest = path.join(tmp, "dropped");
    await assert.rejects(downloadFile(`http://127.0.0.1:${port}/x`, "k", dest));
    assert.strictEqual(fs.existsSync(dest), false);
  });

  await t.test("an aborted download stops and leaves no file", async (t) => {
    let dropped;
    const gone = new Promise((r) => (dropped = r));
    const port = await listen(
      t,
      http.createServer((req, res) => {
        req.on("close", dropped);
        if (req.url === "/silent") return;
        res.writeHead(200, { "Content-Length": 1000 });
        res.write("part");
      }),
    );
    const isAbort = (e) => e.name === "AbortError";
    const dest = path.join(tmp, "aborted");
    const stop = new AbortController();
    const download = downloadFile(`http://127.0.0.1:${port}/x`, "k", dest, { signal: stop.signal });
    while (!fs.existsSync(dest)) await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    await assert.rejects(download, isAbort);
    assert.strictEqual(fs.existsSync(dest), false);
    await gone;

    // Before the server has answered, and before the request starts.
    const early = new AbortController();
    setTimeout(() => early.abort(), 50);
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/silent`, "k", dest, { signal: early.signal }),
      isAbort,
    );
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/x`, "k", dest, { signal: early.signal }),
      isAbort,
    );
  });

  await t.test("a slow download that keeps sending is not cut off", async (t) => {
    const port = await listen(
      t,
      http.createServer((_, res) => {
        let n = 0;
        const timer = setInterval(() => {
          res.write("x");
          if (++n === 10) {
            clearInterval(timer);
            res.end();
          }
        }, 60);
      }),
    );
    const dest = path.join(tmp, "slow");
    await downloadFile(`http://127.0.0.1:${port}/x`, "k", dest, { idleTimeoutMs: 300 });
    assert.strictEqual(fs.readFileSync(dest, "utf8"), "x".repeat(10));
  });
});

test("download redirects", async (t) => {
  const port = await listen(
    t,
    http.createServer((req, res) => {
      if (req.url === "/loop") return res.writeHead(302, { Location: "/loop" }).end();
      if (req.url === "/from") return res.writeHead(302, { Location: "/to" }).end();
      res.end("BOOK");
    }),
  );
  const dest = path.join(tmp, "redirect");
  await downloadFile(`http://127.0.0.1:${port}/from`, "k", dest);
  assert.strictEqual(fs.readFileSync(dest, "utf8"), "BOOK");
  await assert.rejects(downloadFile(`http://127.0.0.1:${port}/loop`, "k", dest), /too many times/);
});

test("certificates", { skip: !hasCommand("openssl") && "openssl not found" }, async (t) => {
  const makeCert = (name) => {
    const key = path.join(tmp, `${name}.key`);
    const cert = path.join(tmp, `${name}.crt`);
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30",
        "-keyout", key, "-out", cert, "-subj", `/CN=${name}`],
      { stdio: "ignore" },
    );
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  };
  const mine = makeCert("abs.home");
  const other = makeCert("impostor");
  const x509 = new crypto.X509Certificate(mine.cert);

  const seen = [];
  const server = https.createServer(mine, (req, res) => {
    seen.push(req.headers.authorization || req.headers["x-refresh-token"]);
    res.end(JSON.stringify({ libraries: [] }));
  });
  const port = await listen(t, server);
  const serverUrl = `https://127.0.0.1:${port}`;
  const key = `127.0.0.1:${port}`;

  let trusted = {};
  const refused = [];
  configureTrust({
    getTrustedCertificates: () => trusted,
    onUntrustedCertificate: (origin) => refused.push(origin),
  });
  t.after(() => configureTrust({ getTrustedCertificates: () => ({}) }));

  await t.test("a self-signed certificate is refused before anything is sent", async () => {
    const untrusted = (e) => e.code === UNTRUSTED;
    await assert.rejects(absRequest(serverUrl, "key", "libraries"), untrusted);
    await assert.rejects(postRefresh(serverUrl, "refresh"), untrusted);
    await assert.rejects(downloadFile(`${serverUrl}/x`, "key", path.join(tmp, "no")), untrusted);
    assert.deepStrictEqual(refused, [serverUrl, serverUrl, serverUrl]);
    assert.deepStrictEqual(seen, []);
  });

  await t.test("the details describe the certificate", async () => {
    const r = await checkCertificate(serverUrl);
    assert.strictEqual(r.trusted, false);
    assert.strictEqual(r.certificate.key, key);
    assert.strictEqual(r.certificate.subject, "abs.home");
    assert.strictEqual(r.certificate.changed, false);
    assert.strictEqual(r.certificate.reason, "It is self-signed.");
    assert.strictEqual(r.certificate.fingerprint, x509.fingerprint256);
    assert.deepStrictEqual(seen, []);
  });

  await t.test("once trusted, every request works", async () => {
    trusted = { [key]: x509.fingerprint256 };
    assert.deepStrictEqual(await checkCertificate(serverUrl), { trusted: true });
    assert.deepStrictEqual(await absRequest(serverUrl, "key", "libraries"), { libraries: [] });
    assert.strictEqual((await postRefresh(serverUrl, "refresh")).status, 200);
    await downloadFile(`${serverUrl}/x`, "key", path.join(tmp, "yes"));
    assert.deepStrictEqual(seen, ["Bearer key", "refresh", "Bearer key"]);
  });

  await t.test("the window accepts only that certificate on that host", () => {
    const fp = (pem) =>
      "sha256/" +
      crypto.createHash("sha256").update(new crypto.X509Certificate(pem).raw).digest("base64");
    assert.strictEqual(isCertificateAccepted(`${serverUrl}/api/items/1/cover`, fp(mine.cert)), true);
    assert.strictEqual(isCertificateAccepted(`${serverUrl}/api/items/1/cover`, fp(other.cert)), false);
    assert.strictEqual(isCertificateAccepted("https://127.0.0.1:1/", fp(mine.cert)), false);
    assert.strictEqual(isCertificateAccepted("https://example.com/", fp(mine.cert)), false);
  });

  await t.test("a different certificate on a trusted host is refused and sent nothing", async (t) => {
    const got = [];
    const impostorPort = await listen(
      t,
      https.createServer(other, (req, res) => {
        got.push(req.headers.authorization);
        res.end("{}");
      }),
    );
    const url = `https://127.0.0.1:${impostorPort}`;
    trusted = { [`127.0.0.1:${impostorPort}`]: x509.fingerprint256 };
    await assert.rejects(absRequest(url, "key", "libraries"), (e) => e.code === UNTRUSTED);
    assert.strictEqual((await checkCertificate(url)).certificate.changed, true);
    assert.deepStrictEqual(got, []);
  });

  await t.test("http servers are never asked about", async () => {
    assert.deepStrictEqual(await checkCertificate("http://127.0.0.1:1"), { trusted: true });
  });
});
