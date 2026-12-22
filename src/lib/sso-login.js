const crypto = require("crypto");
const { requestJson } = require("./server-http");
const { tokensFromLoginResponse } = require("./auth");
const { CALLBACK_URL } = require("./url-handler");

/**
 * SSO sign-in through the user's own browser, so that password managers and
 * existing sessions with the identity provider work.
 *
 * 1. The app asks ABS for /auth/openid itself and keeps the session cookies.
 *    ABS answers with a redirect to the identity provider.
 * 2. The browser opens that address. After the sign-in, the provider sends the
 *    browser to ABS's /auth/openid/mobile-redirect, which sends it on to
 *    abs2kindle://callback?code=…&state=…
 * 3. The app exchanges the code at /auth/openid/callback, with the cookies
 *    from step 1 and the PKCE verifier. Neither ever reaches the browser, so
 *    a code caught by another program is of no use to it.
 *
 * ABS's own mobile apps sign in the same way. ABS only accepts redirect
 * addresses on its list, and that list doesn't allow port numbers, so a
 * http://127.0.0.1:<port> callback isn't possible.
 *
 * @param {object} deps
 * @param {() => Promise} deps.registerUrlHandler  claims abs2kindle:// links
 * @param {(url: string) => Promise} deps.openExternal
 * @param {(tokens) => void} deps.onTokens  { serverUrl, accessToken, refreshToken }
 */
function createSsoLogin({ registerUrlHandler, openExternal, onTokens }) {
  let pending = null; // { state, resolveCode, finish } of the sign-in in progress

  function cancel() {
    pending?.finish({ ok: false, cancelled: true });
  }

  /** Start a sign-in. Resolves once it has succeeded, failed or been cancelled. */
  function start(serverUrl) {
    cancel();
    return new Promise((resolve) => {
      const attempt = {
        state: crypto.randomBytes(20).toString("hex"),
        finish(result) {
          if (pending === attempt) pending = null;
          resolve(result);
        },
      };
      const code = new Promise((r) => (attempt.resolveCode = r));
      pending = attempt;
      signIn(serverUrl, attempt, code).then(
        () => attempt.finish({ ok: true }),
        (e) => attempt.finish({ ok: false, error: e.message }),
      );
    });
  }

  async function signIn(serverUrl, attempt, codeReceived) {
    const verifier = crypto.randomBytes(40).toString("hex");
    const { state } = attempt;

    const authUrl = new URL(`${serverUrl}/auth/openid`);
    authUrl.search = new URLSearchParams({
      code_challenge: crypto
        .createHash("sha256")
        .update(verifier)
        .digest("base64url"),
      code_challenge_method: "S256",
      response_type: "code",
      redirect_uri: CALLBACK_URL,
      client_id: "ABS2Kindle",
      state,
    });
    const answer = await requestJson(authUrl);
    const loginUrl = loginPage(answer, authUrl);
    const cookies = (answer.headers["set-cookie"] || [])
      .map((c) => c.split(";")[0])
      .join("; ");

    if (pending !== attempt) return;
    try {
      await registerUrlHandler();
    } catch (e) {
      // It may still be registered from an earlier sign-in.
      console.warn("sso: could not register the link handler:", e.message);
    }
    if (pending !== attempt) return;
    try {
      await openExternal(loginUrl);
    } catch (e) {
      console.warn("sso: could not open the browser:", e.message);
      throw new Error("Your web browser couldn't be opened.");
    }

    const code = await codeReceived;
    const tokenUrl = new URL(`${serverUrl}/auth/openid/callback`);
    tokenUrl.search = new URLSearchParams({
      state,
      code,
      code_verifier: verifier,
    });
    const result = await requestJson(tokenUrl, {
      headers: { Cookie: cookies, Accept: "application/json" },
    });
    // Since ABS 2.26 the response holds a short-lived accessToken and,
    // because this is the "openid-mobile" flow, a refreshToken. Don't use
    // user.token from those servers: it's the old non-expiring token,
    // which can be stale after the server's token secret changes.
    const tokens =
      result.status === 200 ? tokensFromLoginResponse(result.body) : null;
    if (!tokens) throw new Error(`Sign-in failed: ${errorText(result)}`);
    // Cancelled while the server was answering: keep the old sign-in.
    if (pending !== attempt) return;
    onTokens({ serverUrl, ...tokens });
  }

  /** Handle an abs2kindle:// link. Links that belong to no sign-in are ignored. */
  function handleUrl(link) {
    let url;
    try {
      url = new URL(link);
    } catch {
      return;
    }
    if (`${url.protocol}//${url.host}` !== CALLBACK_URL) return;
    if (!pending || url.searchParams.get("state") !== pending.state) {
      console.warn("sso: ignored a link from another sign-in");
      return;
    }
    const code = url.searchParams.get("code");
    // ABS puts "undefined" here when the provider sent no code.
    if (!code || code === "undefined") {
      pending.finish({
        ok: false,
        error: "The login page didn't complete the sign-in. Try again.",
      });
      return;
    }
    pending.resolveCode(code);
  }

  return { start, cancel, handleUrl };
}

function errorText({ status, body }) {
  if (typeof body === "string" && body && body.length < 200) return body;
  return body?.error ?? `HTTP ${status}`;
}

/** The identity provider's address from ABS's answer to /auth/openid. */
function loginPage(answer, authUrl) {
  const { status, headers } = answer;
  if (status >= 300 && status < 400 && headers.location) {
    const url = new URL(headers.location, authUrl);
    // Only web pages: openExternal would start other programs too.
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  }
  const error = errorText(answer);
  if (/redirect_uri/i.test(error)) {
    throw new Error(
      `Your server doesn't allow ABS2Kindle to sign in yet. In Audiobookshelf, open Settings → Authentication and add ${CALLBACK_URL} to Allowed Mobile Redirect URIs.`,
    );
  }
  throw new Error(`The server couldn't start the sign-in: ${error}`);
}

module.exports = { createSsoLogin };
