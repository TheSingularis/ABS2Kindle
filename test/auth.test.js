"use strict";

const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const path = require("path");

const {
  createAuth,
  currentToken,
  tokenExpiry,
  tokensFromLoginResponse,
  postRefresh,
  SignInRequiredError,
} = require("../src/lib/auth");
const { absRequest, downloadFile } = require("../src/lib/abs-client");
const { loadApp } = require("./helpers");

const NOW = 1_800_000_000_000;

/** Unsigned JWT with the given exp (seconds); only the payload is read. */
function jwt(expMs, extra = {}) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const payload = { userId: "u1", type: "access", ...extra };
  if (expMs !== null) payload.exp = Math.floor(expMs / 1000);
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
}

function setup(settings, refreshResponses = []) {
  const store = { ...settings };
  const calls = { refresh: [], changed: [], signIn: 0 };
  const auth = createAuth({
    settingsStore: store,
    saveSettings: (d) => Object.assign(store, d),
    onTokenChanged: (t) => calls.changed.push(t),
    onSignInRequired: () => calls.signIn++,
    refreshRequest: async (serverUrl, refreshToken) => {
      calls.refresh.push({ serverUrl, refreshToken });
      const r = refreshResponses.shift();
      if (!r) throw new Error("unexpected refresh");
      return typeof r === "function" ? r() : r;
    },
    now: () => NOW,
  });
  return { store, calls, auth };
}

const refreshed = (accessToken, refreshToken) => ({
  status: 200,
  body: { user: { accessToken, refreshToken } },
});

test("API key login is unchanged", async (t) => {
  await t.test("the API key is used as is and never refreshed", async () => {
    const { auth, calls } = setup({ authMethod: "apikey", apiKey: "my-key", refreshToken: "r" });
    assert.strictEqual(await auth.getToken(), "my-key");
    const seen = [];
    await assert.rejects(
      auth.withToken(async (tok) => {
        seen.push(tok);
        const e = new Error("401");
        e.status = 401;
        throw e;
      }),
      /401/,
    );
    assert.deepStrictEqual(seen, ["my-key"]);
    assert.strictEqual(calls.refresh.length, 0);
  });

  await t.test("settings with no authMethod use the API key", async () => {
    const { auth } = setup({ apiKey: "key" });
    assert.strictEqual(await auth.getToken(), "key");
    assert.strictEqual(currentToken({ apiKey: "key" }), "key");
  });

  await t.test("SSO settings saved by older versions keep using apiKey", async () => {
    // Before this change SSO saved user.token into apiKey.
    const { auth, calls } = setup({ authMethod: "oidc", apiKey: "legacy" });
    assert.strictEqual(await auth.getToken(), "legacy");
    assert.strictEqual(calls.refresh.length, 0);
  });

  await t.test("signing in with SSO leaves the API key alone", () => {
    const { auth, store } = setup({ authMethod: "apikey", apiKey: "my-key" });
    auth.setSsoTokens({ serverUrl: "http://abs", accessToken: jwt(NOW + 3600e3), refreshToken: "r1" });
    assert.strictEqual(store.apiKey, "my-key");
    assert.strictEqual(store.authMethod, "oidc");
    // Switching back to API key uses the key again.
    store.authMethod = "apikey";
    assert.strictEqual(currentToken(store), "my-key");
  });
});

test("SSO access and refresh tokens", async (t) => {
  await t.test("a valid access token is used without refreshing", async () => {
    const access = jwt(NOW + 30 * 60e3);
    const { auth, calls } = setup({ authMethod: "oidc", accessToken: access, refreshToken: "r1" });
    assert.strictEqual(await auth.getToken(), access);
    assert.strictEqual(calls.refresh.length, 0);
  });

  await t.test("a token about to expire is renewed and the new tokens saved", async () => {
    const fresh = jwt(NOW + 3600e3);
    const { auth, calls, store } = setup(
      { serverUrl: "http://abs", authMethod: "oidc", accessToken: jwt(NOW + 60e3), refreshToken: "r1" },
      [refreshed(fresh, "r2")],
    );
    assert.strictEqual(await auth.getToken(), fresh);
    assert.deepStrictEqual(calls.refresh, [{ serverUrl: "http://abs", refreshToken: "r1" }]);
    assert.strictEqual(store.accessToken, fresh);
    assert.strictEqual(store.refreshToken, "r2");
    assert.deepStrictEqual(calls.changed, [fresh]);
  });

  await t.test("a 401 renews the token and retries once", async () => {
    const stale = jwt(NOW + 30 * 60e3); // looks valid, server rejects it
    const fresh = jwt(NOW + 3600e3, { n: 2 });
    const { auth, calls } = setup(
      { authMethod: "oidc", accessToken: stale, refreshToken: "r1" },
      [refreshed(fresh, "r2")],
    );
    const seen = [];
    const out = await auth.withToken(async (tok) => {
      seen.push(tok);
      if (tok === stale) {
        const e = new Error("401");
        e.status = 401;
        throw e;
      }
      return "ok";
    });
    assert.strictEqual(out, "ok");
    assert.deepStrictEqual(seen, [stale, fresh]);
    assert.strictEqual(calls.refresh.length, 1);
  });

  await t.test("parallel requests share one refresh", async () => {
    const fresh = jwt(NOW + 3600e3);
    let release;
    const gate = new Promise((r) => (release = r));
    const { auth, calls } = setup(
      { authMethod: "oidc", accessToken: jwt(NOW - 1000), refreshToken: "r1" },
      [async () => (await gate, refreshed(fresh, "r2"))],
    );
    const all = Promise.all([auth.getToken(), auth.getToken(), auth.getToken()]);
    release();
    assert.deepStrictEqual(await all, [fresh, fresh, fresh]);
    assert.strictEqual(calls.refresh.length, 1);
  });

  await t.test("a missing new refresh token keeps the old one", async () => {
    const fresh = jwt(NOW + 3600e3);
    const { auth, store } = setup(
      { authMethod: "oidc", accessToken: jwt(NOW - 1000), refreshToken: "r1" },
      [refreshed(fresh, null)],
    );
    await auth.getToken();
    assert.strictEqual(store.refreshToken, "r1");
  });

  await t.test("a rejected refresh token asks the user to sign in again", async () => {
    const { auth, store, calls } = setup(
      { authMethod: "oidc", accessToken: jwt(NOW - 1000), refreshToken: "r1", apiKey: "k" },
      [{ status: 401, body: { error: "Invalid refresh token" } }],
    );
    await assert.rejects(auth.getToken(), SignInRequiredError);
    assert.strictEqual(store.accessToken, "");
    assert.strictEqual(store.refreshToken, "");
    assert.strictEqual(store.apiKey, "k");
    assert.strictEqual(calls.signIn, 1);
    // Later requests fail clearly instead of sending an empty token.
    await assert.rejects(auth.getToken(), /Sign in/);
  });

  await t.test("a server error keeps the session for the next try", async () => {
    const { auth, store, calls } = setup(
      { authMethod: "oidc", accessToken: jwt(NOW - 1000), refreshToken: "r1" },
      [{ status: 502, body: "Bad Gateway" }],
    );
    await assert.rejects(auth.getToken(), /Could not renew the SSO session: HTTP 502/);
    assert.strictEqual(store.refreshToken, "r1");
    assert.strictEqual(calls.signIn, 0);
  });

  await t.test("a token without exp (ABS before 2.26) is used as is", async () => {
    const old = jwt(null);
    const { auth, calls } = setup({ authMethod: "oidc", accessToken: old, refreshToken: "" });
    assert.strictEqual(await auth.getToken(), old);
    assert.strictEqual(calls.refresh.length, 0);
  });
});

test("login response parsing", () => {
  // ABS 2.26+ openid-mobile callback response
  assert.deepStrictEqual(
    tokensFromLoginResponse({ user: { token: "old", accessToken: "a", refreshToken: "r" } }),
    { accessToken: "a", refreshToken: "r" },
  );
  // Older servers only have user.token
  assert.deepStrictEqual(tokensFromLoginResponse({ user: { token: "old" } }), {
    accessToken: "old",
    refreshToken: null,
  });
  assert.strictEqual(tokensFromLoginResponse("No session"), null);
  assert.strictEqual(tokensFromLoginResponse({ error: "x" }), null);
  assert.strictEqual(tokenExpiry("not-a-jwt"), null);
  assert.strictEqual(tokenExpiry(jwt(NOW)), NOW);
});

test("against a fake ABS server", async (t) => {
  let valid = "access-1";
  const refreshCalls = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/auth/refresh") {
      refreshCalls.push(req.headers["x-refresh-token"]);
      if (req.headers["x-refresh-token"] !== "r1") {
        res.writeHead(401, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Invalid refresh token" }));
      }
      valid = "access-2";
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ user: { accessToken: "access-2", refreshToken: "r2" } }));
    }
    if (req.headers.authorization !== `Bearer ${valid}`) {
      res.writeHead(401);
      return res.end("Unauthorized");
    }
    if (req.url === "/api/libraries") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ libraries: [{ id: "l1" }] }));
    }
    if (req.url === "/api/items/i1/ebook") {
      res.writeHead(200);
      return res.end("EBOOK");
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const serverUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());

  await t.test("absRequest and downloadFile flag 401 with status", async () => {
    await assert.rejects(absRequest(serverUrl, "bad", "libraries"), (e) => e.status === 401);
    const dest = path.join(require("os").tmpdir(), `abs2k_auth_${process.pid}`);
    await assert.rejects(downloadFile(`${serverUrl}/api/items/i1/ebook`, "bad", dest), (e) => e.status === 401);
  });

  await t.test("postRefresh sends x-refresh-token and reads the new tokens", async () => {
    const r = await postRefresh(serverUrl, "nope");
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.body.error, "Invalid refresh token");
  });

  await t.test("an expired session is renewed and the request succeeds", async () => {
    const store = { serverUrl, authMethod: "oidc", accessToken: "access-0", refreshToken: "r1" };
    const auth = createAuth({ settingsStore: store, saveSettings: (d) => Object.assign(store, d) });
    const libs = await auth.withToken((tok) => absRequest(serverUrl, tok, "libraries"));
    assert.deepStrictEqual(libs, { libraries: [{ id: "l1" }] });
    assert.strictEqual(store.accessToken, "access-2");
    assert.strictEqual(store.refreshToken, "r2");
    assert.deepStrictEqual(refreshCalls.slice(-1), ["r1"]);
  });
});

test("the window never receives the refresh token", async () => {
  const app = loadApp(path.join(__dirname, ".."));
  const s = app.settingsStore;
  const before = { ...s };
  try {
    Object.assign(s, { authMethod: "oidc", accessToken: jwt(Date.now() + 3600e3), refreshToken: "secret" });
    const out = await app.handlers["get-settings"]();
    assert.strictEqual(out.refreshToken, undefined);
    assert.strictEqual(out.authToken, s.accessToken);
    s.authMethod = "apikey";
    assert.strictEqual((await app.handlers["get-settings"]()).authToken, "key");
  } finally {
    for (const k of Object.keys(s)) delete s[k];
    Object.assign(s, before);
  }
});

test("a server with short-lived access tokens", async (t) => {
  const short = (agoMs, n = 0) =>
    jwt(NOW - agoMs + 60e3, { iat: (NOW - agoMs) / 1000, n });

  await t.test("a new one is used, and renewed near its end", async () => {
    const token = short(0);
    const fresh = setup({ authMethod: "oidc", accessToken: token, refreshToken: "r1" });
    assert.strictEqual(await fresh.auth.getToken(), token);
    assert.strictEqual(fresh.calls.refresh.length, 0);

    const next = short(0, 1);
    const old = setup({ authMethod: "oidc", accessToken: short(50e3), refreshToken: "r1" }, [refreshed(next, "r2")]);
    assert.strictEqual(await old.auth.getToken(), next);
    assert.strictEqual(old.store.refreshToken, "r2");
  });

  await t.test("scheduled renewals never run in a loop", (tt) => {
    tt.mock.timers.enable({ apis: ["setTimeout"] });
    // No iat: the usual five minute margin makes it look due at once.
    const { auth, calls } = setup({ authMethod: "oidc", accessToken: jwt(NOW + 60e3), refreshToken: "r1" }, [refreshed(jwt(NOW + 60e3), "r2")]);
    auth.schedule();
    tt.mock.timers.tick(29e3);
    assert.strictEqual(calls.refresh.length, 0);
    tt.mock.timers.tick(2e3);
    assert.strictEqual(calls.refresh.length, 1);
  });
});
