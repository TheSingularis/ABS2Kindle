const { requestJson } = require("./server-http");

/**
 * Token handling for the two ways of signing in.
 *
 * API key (authMethod "apikey"): settings.apiKey is sent as is. Nothing here
 * changes it, and it never expires on our side.
 *
 * SSO (authMethod "oidc"): ABS 2.26+ returns a short-lived access token
 * (1 hour by default) and a refresh token (30 days by default, replaced on
 * every refresh). They are stored as settings.accessToken and
 * settings.refreshToken. The access token is renewed through
 * POST /auth/refresh before it expires, and again if the server answers 401.
 *
 * Settings saved by older versions of ABS2Kindle with authMethod "oidc" have
 * no accessToken: their token is in settings.apiKey and is used as before.
 */

// Renew the access token when it has less than this left.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
// Shortest wait before a scheduled renewal, so it can never run in a loop.
const MIN_RENEW_DELAY_MS = 30 * 1000;

class SignInRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = "SignInRequiredError";
    this.status = 401;
  }
}

/** True when the saved settings hold an SSO session from ABS 2.26+. */
function usesSsoTokens(s) {
  return s.authMethod === "oidc" && typeof s.accessToken === "string";
}

/** The token to send right now, without refreshing. */
function currentToken(s) {
  return usesSsoTokens(s) ? s.accessToken : s.apiKey;
}

/** The payload of a JWT, or null when it isn't one. */
function tokenPayload(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** Expiry of a JWT in ms since epoch, or null when it has none or isn't a JWT. */
function tokenExpiry(token) {
  const exp = tokenPayload(token)?.exp;
  return typeof exp === "number" ? exp * 1000 : null;
}

/**
 * When to renew a token, in ms since epoch, or null when it doesn't expire.
 * A server can be set to give out tokens that live for less than the usual
 * margin. Those are renewed after three quarters of their life; otherwise
 * every new token would look due at once.
 */
function renewalTime(token) {
  const exp = tokenExpiry(token);
  if (exp === null) return null;
  const { iat } = tokenPayload(token);
  const life = typeof iat === "number" ? exp - iat * 1000 : Infinity;
  return exp - Math.min(REFRESH_MARGIN_MS, life / 4);
}

/** POST /auth/refresh with the refresh token in x-refresh-token. */
function postRefresh(serverUrl, refreshToken) {
  return requestJson(`${serverUrl}/auth/refresh`, {
    method: "POST",
    headers: {
      "x-refresh-token": refreshToken,
      Accept: "application/json",
      "Content-Length": 0,
    },
  });
}

/**
 * Read the tokens out of an ABS login response (the JSON from
 * /auth/openid/callback or /auth/refresh). Servers before 2.26 send only
 * the old non-expiring user.token, which is used without a refresh token.
 */
function tokensFromLoginResponse(body) {
  const user = body && typeof body === "object" ? body.user : null;
  if (user?.accessToken) {
    return { accessToken: user.accessToken, refreshToken: user.refreshToken || null };
  }
  if (user?.token) return { accessToken: user.token, refreshToken: null };
  return null;
}

/**
 * @param {object} opts
 * @param {object} opts.settingsStore       shared settings object
 * @param {(data: object) => void} opts.saveSettings
 * @param {(token: string) => void} [opts.onTokenChanged]  new access token
 * @param {() => void} [opts.onSignInRequired]  the SSO session is over
 * @param {typeof postRefresh} [opts.refreshRequest]
 * @param {() => number} [opts.now]
 */
function createAuth({
  settingsStore,
  saveSettings,
  onTokenChanged = () => {},
  onSignInRequired = () => {},
  refreshRequest = postRefresh,
  now = () => Date.now(),
}) {
  let inflight = null;
  let timer = null;

  function canRefresh() {
    return usesSsoTokens(settingsStore) && !!settingsStore.refreshToken;
  }

  // One refresh at a time: the server rotates the refresh token, so parallel
  // requests (three books are processed at once) must share the result.
  function refresh() {
    if (inflight) return inflight;
    const { serverUrl, refreshToken } = settingsStore;
    inflight = (async () => {
      const res = await refreshRequest(serverUrl, refreshToken);
      const tokens = res.status === 200 ? tokensFromLoginResponse(res.body) : null;
      if (tokens) {
        // Keep the old refresh token if the server didn't send a new one.
        saveSettings({
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken || refreshToken,
        });
        schedule();
        onTokenChanged(tokens.accessToken);
        return tokens.accessToken;
      }
      if (res.status === 401 || res.status === 403) {
        // The refresh token was rejected (expired, revoked, or the server's
        // secret changed). Only a new sign-in can fix that.
        saveSettings({ accessToken: "", refreshToken: "" });
        clearTimeout(timer);
        onSignInRequired();
        throw new SignInRequiredError(
          "Your SSO session has expired. Sign in again in Settings.",
        );
      }
      // Anything else (server down, proxy error): keep the tokens and let
      // the caller see the failure; the next request tries again.
      const msg =
        typeof res.body === "object" && res.body?.error
          ? res.body.error
          : `HTTP ${res.status}`;
      throw new Error(`Could not renew the SSO session: ${msg}`);
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  /** A token that is valid for at least a few more minutes, if possible. */
  async function getToken() {
    if (!usesSsoTokens(settingsStore)) return settingsStore.apiKey;
    if (canRefresh()) {
      const due = renewalTime(settingsStore.accessToken);
      if (!settingsStore.accessToken || (due !== null && due < now())) {
        return refresh();
      }
    }
    if (!settingsStore.accessToken) {
      throw new SignInRequiredError(
        "Your SSO session has expired. Sign in again in Settings.",
      );
    }
    return settingsStore.accessToken;
  }

  /**
   * Run fn(token). If the server answers 401 and the SSO session can be
   * renewed, renew it and run fn once more.
   */
  async function withToken(fn) {
    const token = await getToken();
    try {
      return await fn(token);
    } catch (e) {
      if (e?.status !== 401 || !canRefresh()) throw e;
      // Another request may already have renewed it.
      const fresh =
        settingsStore.accessToken && settingsStore.accessToken !== token
          ? settingsStore.accessToken
          : await refresh();
      return fn(fresh);
    }
  }

  /**
   * Renew the access token a few minutes before it expires, so the cover
   * image URLs the window builds with it keep working.
   */
  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!canRefresh()) return;
    const due = renewalTime(settingsStore.accessToken);
    if (due === null) return;
    const delay = Math.max(MIN_RENEW_DELAY_MS, due - now());
    // setTimeout overflows past ~24.8 days.
    timer = setTimeout(() => {
      // The user may have switched to an API key since.
      if (canRefresh()) refresh().catch(() => {});
    }, Math.min(delay, 2 ** 31 - 1));
    if (timer.unref) timer.unref();
  }

  /** Store the tokens from a new SSO sign-in. */
  function setSsoTokens({ serverUrl, accessToken, refreshToken }) {
    saveSettings({
      serverUrl,
      authMethod: "oidc",
      accessToken,
      refreshToken: refreshToken || "",
    });
    schedule();
    onTokenChanged(accessToken);
  }

  return { getToken, withToken, refresh, schedule, setSsoTokens };
}

module.exports = {
  createAuth,
  currentToken,
  usesSsoTokens,
  tokenExpiry,
  tokensFromLoginResponse,
  postRefresh,
  SignInRequiredError,
  REFRESH_MARGIN_MS,
};
