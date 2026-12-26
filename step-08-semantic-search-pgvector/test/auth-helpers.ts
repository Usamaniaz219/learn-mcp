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

const PASSWORD = "a-long-test-password";

export interface Connection {
  accessToken: string;
  refreshToken: string;
  // The pages the browser was sent to, in order.
  pages: string[];
}

// Signs up a new user (which also creates their personal company) and returns
// an access token for /mcp.
export const signUpAndGetToken = async (email: string, name: string): Promise<string> =>
  (await connect({ email, name })).accessToken;

// The whole connect flow. With `name`: a new account. Without: an existing
// user connecting again. `company` is the one to pick on /choose-company, for
// a user who belongs to several.
export async function connect({ email, name, company }: { email: string; name?: string; company?: string }): Promise<Connection> {
  await ensureTestClient();
  const pages: string[] = [];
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
  pages.push(signIn.pathname);

  const credentials = { email, password: PASSWORD, oauth_query: signIn.search.slice(1) };
  const signedIn = name
    ? await postJson("/api/auth/sign-up/email", { name, ...credentials })
    : await postJson("/api/auth/sign-in/email", credentials);
  let next = new URL(signedIn.url, BASE);
  pages.push(next.pathname);

  // The company picker, exactly as the page's script does it (src/pages.ts).
  if (next.pathname === "/choose-company") {
    if (!company) throw new Error("This user belongs to several companies: say which one to pick.");
    await postJson("/api/auth/organization/set-active", { organizationId: company });
    const picked = await postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) });
    next = new URL(picked.url, BASE);
    pages.push(next.pathname);
  }
  // The first time for this app and company, the user must press Allow. After
  // that Better Auth remembers the consent and goes straight back to the app.
  if (next.pathname === "/consent") {
    const allowed = await postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) });
    next = new URL(allowed.url);
  }
  if (!next.href.startsWith(REDIRECT_URI)) throw new Error(`Expected to return to the app, got ${next}`);
  const code = next.searchParams.get("code");
  if (!code) throw new Error(`No code in ${next}`);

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
  const { access_token, refresh_token } = (await token.json()) as { access_token: string; refresh_token: string };
  return { accessToken: access_token, refreshToken: refresh_token, pages };
}

// Asks for a fresh access token, as Claude does when the old one runs out.
export const refresh = (refreshToken: string) =>
  fetchWorker("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      resource: `${BASE}/mcp`,
    }),
  });

// Puts an existing user into a company, straight in D1.
export async function addMember(orgId: string, userId: string, role: "admin" | "member" = "member") {
  await env.AUTH_DB.prepare(
    `insert into "member" ("id", "organizationId", "userId", "role", "createdAt") values (?, ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

// Reads a JWT's payload (the middle part). For tests only: this does NOT check
// the signature; the server does that.
export const decodePayload = (jwt: string) =>
  JSON.parse(atob(jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;

// A signed-in browser on this site, for the pages that need one (accepting an
// invitation). With `name` it creates the account first.
export async function browser({ email, name }: { email: string; name?: string }) {
  const signedIn = await fetchWorker(name ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD, ...(name ? { name } : {}) }),
  });
  if (!signedIn.ok) throw new Error(`sign-in answered ${signedIn.status}: ${await signedIn.text()}`);
  const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return {
    get: (path: string) => fetchWorker(path, { headers: { cookie } }),
    post: (path: string, body: unknown) =>
      fetchWorker(path, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie }, body: JSON.stringify(body) }),
  };
}

// What Stockroom's staff do after checking that an address really belongs to
// the person (step 7's TENANCY.md, section 8).
export const markEmailVerified = (email: string) =>
  env.AUTH_DB.prepare(`update "user" set "emailVerified" = 1 where "email" = ?`).bind(email).run();
