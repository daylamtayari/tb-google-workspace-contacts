"use strict";

// Google OAuth 2.0 authorization-code flow with PKCE via identity.launchWebAuthFlow.
// Loaded by both the background page and the options page.

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const DIRECTORY_SCOPE = "https://www.googleapis.com/auth/directory.readonly";
const TOKEN_SKEW_MS = 5 * 60 * 1000;

class AuthRequiredError extends Error {
  constructor(message = "Not signed in") {
    super(message);
    this.name = "AuthRequiredError";
  }
}

function base64url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function tokenRequest(fields) {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body.error_description ? ` — ${body.error_description}` : "";
    const err = new Error(`Token request failed: ${body.error || res.status}${detail}`);
    err.oauthError = body.error;
    throw err;
  }
  return body;
}

async function refreshAccessToken({ refreshToken, clientId, clientSecret }) {
  let tokens;
  try {
    tokens = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });
  } catch (e) {
    if (e.oauthError === "invalid_grant") {
      await Store.set({ refreshToken: null, accessToken: null, accessTokenExpiresAt: 0 });
      throw new AuthRequiredError("Sign-in expired or was revoked — sign in again");
    }
    throw e;
  }
  await Store.set({
    accessToken: tokens.access_token,
    accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
  });
  return tokens.access_token;
}

let pendingRefresh = null;

const Auth = {
  // Both URIs must be registered on the OAuth client. The loopback form is
  // intercepted by Thunderbird itself; no local listener is involved.
  redirectUris() {
    const allizom = messenger.identity.getRedirectURL();
    const subdomain = new URL(allizom).hostname.split(".")[0];
    return { allizom, loopback: `http://127.0.0.1/mozoauth2/${subdomain}` };
  },

  async signIn() {
    const { clientId, clientSecret, settings } = await Store.get("clientId", "clientSecret", "settings");
    if (!clientId || !clientSecret) {
      throw new Error("Enter and save the OAuth client ID and secret first");
    }
    const uris = this.redirectUris();
    const redirectUri = settings.useLoopbackRedirect ? uris.loopback : uris.allizom;

    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));

    const authUrl = new URL(AUTH_ENDPOINT);
    authUrl.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: DIRECTORY_SCOPE,
      access_type: "offline",
      prompt: "consent",
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: "S256",
      state,
    });

    const responseUrl = new URL(
      await messenger.identity.launchWebAuthFlow({ url: authUrl.href, interactive: true })
    );
    const params = responseUrl.searchParams;
    if (params.get("error")) throw new Error(`Google sign-in failed: ${params.get("error")}`);
    if (params.get("state") !== state) throw new Error("OAuth state mismatch");

    const tokens = await tokenRequest({
      grant_type: "authorization_code",
      code: params.get("code"),
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    if (!tokens.refresh_token) throw new Error("Google did not return a refresh token");

    await Store.set({
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token,
      accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
      lastError: null,
    });
  },

  async getAccessToken() {
    const s = await Store.get("accessToken", "accessTokenExpiresAt", "refreshToken", "clientId", "clientSecret");
    if (!s.refreshToken) throw new AuthRequiredError();
    if (s.accessToken && s.accessTokenExpiresAt - TOKEN_SKEW_MS > Date.now()) return s.accessToken;
    pendingRefresh ??= refreshAccessToken(s).finally(() => {
      pendingRefresh = null;
    });
    return pendingRefresh;
  },

  invalidateAccessToken() {
    return Store.set({ accessToken: null, accessTokenExpiresAt: 0 });
  },

  // Leaves the address book in place; the next sign-in does a full resync.
  async signOut() {
    const { refreshToken } = await Store.get("refreshToken");
    if (refreshToken) {
      await fetch(REVOKE_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshToken }),
      }).catch(e => console.warn("[gworkspace-directory] token revoke failed", e));
    }
    await Store.set({
      refreshToken: null,
      accessToken: null,
      accessTokenExpiresAt: 0,
      syncToken: null,
      cursor: { phase: "idle" },
    });
  },
};
