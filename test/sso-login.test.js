const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { createSsoLogin } = require("../src/lib/sso-login");
const {
  DESKTOP_FILE,
  desktopEntry,
  findAppUrl,
  registerUrlHandler,
} = require("../src/lib/url-handler");

const tick = () => new Promise((r) => setTimeout(r, 20));

describe("SSO sign-in in the browser", () => {
  let server, serverUrl, abs, opened, saved, sso;

  // Answers like ABS: the callback needs the cookies and the PKCE verifier
  // that belong to the first request.
  beforeEach(async () => {
    abs = { allowed: ["abs2kindle://callback"], exchanges: 0 };
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://abs");
      const q = url.searchParams;
      if (url.pathname === "/sub/auth/openid") {
        if (!abs.allowed.includes(q.get("redirect_uri"))) {
          return res.writeHead(400).end("Invalid redirect_uri");
        }
        abs.challenge = q.get("code_challenge");
        abs.state = q.get("state");
        res.writeHead(302, {
          "Set-Cookie": ["connect.sid=s1; Path=/; HttpOnly", "auth_method=openid-mobile; Path=/"],
          Location: abs.location ?? `https://idp.test/login?state=${abs.state}`,
        });
        return res.end();
      }
      abs.exchanges++;
      const ok =
        url.pathname === "/sub/auth/openid/callback" &&
        q.get("code") === "c0de" &&
        req.headers.cookie === "connect.sid=s1; auth_method=openid-mobile" &&
        crypto.createHash("sha256").update(q.get("code_verifier")).digest("base64url") === abs.challenge;
      res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
      res.end(JSON.stringify(ok ? { user: { accessToken: "a1", refreshToken: "r1", token: "old" } } : { error: "Unauthorized" }));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    serverUrl = `http://127.0.0.1:${server.address().port}/sub`;
    opened = [];
    saved = [];
    sso = createSsoLogin({
      registerUrlHandler: async () => {},
      openExternal: async (url) => opened.push(url),
      onTokens: (t) => saved.push(t),
    });
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  async function untilOpened(n = 1) {
    while (opened.length < n) await tick();
  }

  it("opens the provider's page and saves the tokens", async () => {
    const result = sso.start(serverUrl);
    await untilOpened();
    assert.deepStrictEqual(opened, [`https://idp.test/login?state=${abs.state}`]);
    sso.handleUrl(`abs2kindle://callback?code=c0de&state=${abs.state}`);
    assert.deepStrictEqual(await result, { ok: true });
    assert.deepStrictEqual(saved, [{ serverUrl, accessToken: "a1", refreshToken: "r1" }]);
  });

  it("ignores links that don't belong to the sign-in", async () => {
    sso.handleUrl("abs2kindle://callback?code=c0de&state=x");
    const result = sso.start(serverUrl);
    await untilOpened();
    sso.handleUrl("abs2kindle://callback?code=evil&state=wrong");
    sso.handleUrl(`abs2kindle://other?code=evil&state=${abs.state}`);
    sso.handleUrl("abs2kindle://%");
    await tick();
    assert.strictEqual(abs.exchanges, 0);
    sso.handleUrl(`abs2kindle://callback/?code=c0de&state=${abs.state}`);
    assert.deepStrictEqual(await result, { ok: true });
  });

  it("saves nothing after Cancel", async () => {
    const result = sso.start(serverUrl);
    await untilOpened();
    sso.cancel();
    assert.deepStrictEqual(await result, { ok: false, cancelled: true });
    sso.handleUrl(`abs2kindle://callback?code=c0de&state=${abs.state}`);
    await tick();
    assert.strictEqual(abs.exchanges, 0);
    assert.deepStrictEqual(saved, []);
  });

  it("a second sign-in replaces the first", async () => {
    const first = sso.start(serverUrl);
    await untilOpened();
    const second = sso.start(serverUrl);
    assert.deepStrictEqual(await first, { ok: false, cancelled: true });
    await untilOpened(2);
    sso.handleUrl(`abs2kindle://callback?code=c0de&state=${abs.state}`);
    assert.deepStrictEqual(await second, { ok: true });
  });

  it("explains a redirect address the server doesn't allow", async () => {
    abs.allowed = ["audiobookshelf://oauth"];
    const result = await sso.start(serverUrl);
    assert.match(result.error, /add abs2kindle:\/\/callback to Allowed Mobile Redirect URIs/);
    assert.deepStrictEqual(opened, []);
  });

  it("only opens web pages", async () => {
    abs.location = "file:///etc/passwd";
    const result = await sso.start(serverUrl);
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(opened, []);
  });

  it("reports a refused code and a missing one", async () => {
    let result = sso.start(serverUrl);
    await untilOpened();
    sso.handleUrl(`abs2kindle://callback?code=bad&state=${abs.state}`);
    assert.deepStrictEqual(await result, { ok: false, error: "Sign-in failed: Unauthorized" });
    result = sso.start(serverUrl);
    await untilOpened(2);
    sso.handleUrl(`abs2kindle://callback?code=undefined&state=${abs.state}`);
    assert.match((await result).error, /didn't complete/);
    assert.deepStrictEqual(saved, []);
  });
});

describe("abs2kindle:// links", () => {
  const app = (over) => ({
    isPackaged: true,
    getAppPath: () => "/src/app",
    commandLine: { hasSwitch: () => false },
    ...over,
  });

  it("finds the link in a command line", () => {
    assert.strictEqual(
      findAppUrl(["ABS2Kindle.exe", "--x", "abs2kindle://callback?code=1"]),
      "abs2kindle://callback?code=1",
    );
    assert.strictEqual(findAppUrl(["electron", "."]), null);
  });

  it("quotes the program path in the desktop entry", () => {
    const text = desktopEntry(["/opt/My $app 100%/a", "/b"]);
    assert.ok(text.includes('Exec="/opt/My \\\\$app 100%%/a" /b %u\n'), text);
    assert.ok(text.includes("TryExec=/opt/My $app 100%/a\n"), text);
  });

  it("Linux: points to the AppImage and leaves the menu entry alone", { skip: process.platform !== "linux" }, async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "abs2k_data_"));
    const oldPath = process.env.PATH;
    process.env.PATH = data; // no xdg-mime: must not fail, or touch this system
    try {
      await registerUrlHandler(app(), {
        platform: "linux",
        env: { XDG_DATA_HOME: data, APPIMAGE: "/home/me/ABS2Kindle.AppImage" },
      });
    } finally {
      process.env.PATH = oldPath;
    }
    const dir = path.join(data, "applications");
    assert.deepStrictEqual(fs.readdirSync(dir), [DESKTOP_FILE]);
    assert.notStrictEqual(DESKTOP_FILE, "abs2kindle.desktop");
    assert.match(
      fs.readFileSync(path.join(dir, DESKTOP_FILE), "utf8"),
      /^Exec=\/home\/me\/ABS2Kindle\.AppImage %u$/m,
    );
  });

  it("Windows: registers with the system", async () => {
    const calls = [];
    const win = app({ setAsDefaultProtocolClient: (...a) => calls.push(a) > 0 });
    await registerUrlHandler(win, { platform: "win32" });
    assert.deepStrictEqual(calls, [["abs2kindle", process.execPath, []]]);
    await assert.rejects(
      registerUrlHandler(app({ setAsDefaultProtocolClient: () => false }), { platform: "win32" }),
    );
  });
});
