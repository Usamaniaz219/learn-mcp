// Gets a real access token the same way Claude does, but without a browser:
// authorize → sign up on /sign-in → Allow on /consent → swap the code for a
// token with PKCE. Every step goes through the Worker itself.
import { env, exports } from "cloudflare:workers";

// The address the tests use; the same as BETTER_AUTH_URL in test mode.
export const BASE = "http://localhost:5173";
const REDIRECT_URI = "https://client.test/callback";
const CLIENT_ID = "test-client";

const fetchWorker = (path: string, init?: RequestInit) =>
  exports.default!.fetch(BASE + path, { redirect: "manual", ...init });

// A pre-registered test app. Real apps (Claude, ChatGPT) arrive by CIMD instead;
// this one is written straight into D1 so the tests need no network.
async function ensureTestClient() {
  // Asking for the signpost makes Better Auth record our /mcp as a resource.
  await fetchWorker("/.well-known/oauth-protected-resource/mcp");
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `insert or ignore into oauthClient (id, clientId, redirectUris, tokenEndpointAuthMethod, name, grantTypes, responseTypes, requirePKCE, scopes, createdAt, updatedAt)
       values (?1, ?1, ?2, 'none', 'Test app', ?3, ?4, 1, ?5, ?6, ?6)`,
    ).bind(
      CLIENT_ID,
      JSON.stringify([REDIRECT_URI]),
      JSON.stringify(["authorization_code", "refresh_token"]),
      JSON.stringify(["code"]),
      JSON.stringify(["openid", "profile", "email", "offline_access"]),
      now,
    ),
    env.AUTH_DB.prepare(
      `insert or ignore into oauthClientResource (id, clientId, resourceId, createdAt) values ('test-link', ?1, ?2, ?3)`,
    ).bind(CLIENT_ID, `${BASE}/mcp`, now),
  ]);
}

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// Signs up a new user (which also creates their personal company) and returns
// an access token for /mcp.
export async function signUpAndGetToken(email: string, name: string): Promise<string> {
  await ensureTestClient();
  const cookies = new Map<string, string>();
  const send = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("origin", BASE);
    if (cookies.size) headers.set("cookie", [...cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetchWorker(path, { ...init, headers });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return res;
  };
  const postJson = async (path: string, body: unknown) => {
    const res = await send(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
    return (await res.json()) as { url: string };
  };

  // PKCE: a random secret, and its SHA-256 fingerprint for the first step.
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

  const authorize = await send(
    "/api/auth/oauth2/authorize?" +
      new URLSearchParams({
        response_type: "code",
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        scope: "openid profile email offline_access",
        state: "test",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: `${BASE}/mcp`,
      }),
  );
  const signIn = new URL(authorize.headers.get("location")!, BASE);
  if (signIn.pathname !== "/sign-in") throw new Error(`Expected /sign-in, got ${signIn}`);

  const afterSignUp = await postJson("/api/auth/sign-up/email", {
    name,
    email,
    password: "a-long-test-password",
    oauth_query: signIn.search.slice(1),
  });
  const consent = new URL(afterSignUp.url, BASE);
  const afterConsent = await postJson("/api/auth/oauth2/consent", {
    accept: true,
    oauth_query: consent.search.slice(1),
  });
  const code = new URL(afterConsent.url).searchParams.get("code");
  if (!code) throw new Error(`No code in ${afterConsent.url}`);

  const token = await send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }),
  });
  if (!token.ok) throw new Error(`token answered ${token.status}: ${await token.text()}`);
  return ((await token.json()) as { access_token: string }).access_token;
}

// Reads a JWT's payload (the middle part). For tests only: this does NOT check
// the signature; the server does that.
export const decodePayload = (jwt: string) =>
  JSON.parse(atob(jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
