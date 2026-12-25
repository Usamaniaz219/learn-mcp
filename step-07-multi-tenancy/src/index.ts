// Entry point of the Worker: every HTTP request arrives here.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createServer } from "./server";
import { createAuth } from "./auth";
import { acceptInvitationPage, chooseCompanyPage, consentPage, signInPage } from "./pages";
import { resolveTenant, tenantFrom } from "./tenant";

// The handler is built ONCE per running copy of the Worker (not per request),
// because it owns the notification "bus": a client that opens a
// subscriptions/listen stream registers on this handler's bus, and
// mcpHandler.notify publishes onto the same bus. With a handler per request,
// each request would have its own bus and a notice could never reach anyone.
//
// This keeps no notes or user data in memory. The factory below still builds
// a brand-new McpServer for every request, and the notes stay in KV. `env`
// comes from "cloudflare:workers", which gives the bindings without a request.
// (The ": McpServer" return type lets TypeScript accept the factory using
// mcpHandler before mcpHandler itself is finished being defined.)
// The factory also receives the verified tenant context (see /mcp below).
const mcpHandler = createMcpHandler(({ authInfo }): McpServer => createServer(env, mcpHandler.notify, tenantFrom(authInfo), getAuth()), {
  route: "/mcp",
});

// Better Auth is built once, on the first request that needs it (so tests of
// /mcp alone don't need its secret). It holds only its settings: who is signed
// in is read from D1 and from each request's cookies or token, never kept here.
let auth: ReturnType<typeof createAuth> | undefined;
const getAuth = () => (auth ??= createAuth(env));

// The lock on /mcp. requireMcpAuth checks the bearer token's signature (with
// Better Auth's public key), issuer, expiry and audience (it must be made for
// THIS server's /mcp). No token or a bad one: 401 with a WWW-Authenticate
// header pointing to /.well-known/oauth-protected-resource/mcp, which is how
// Claude and ChatGPT find where to sign in. A good token: our handler runs.
let guardedMcp: ((request: Request) => Promise<Response>) | undefined;
const getGuardedMcp = () =>
  (guardedMcp ??= requireMcpAuth(
    getAuth(),
    async (request, claims) => {
      // Who is asking, for which company, with which role: looked up again on
      // every request (src/tenant.ts).
      const resolved = await resolveTenant(env.AUTH_DB, claims);
      if ("refused" in resolved) {
        // Signed in, but not (or no longer) a member of the token's company,
        // or the company has no database we know. The second is our mistake to
        // fix, so it is logged as an error.
        if (resolved.refused === "no_database") console.error("company has no known database", { org: resolved.orgId });
        const message =
          resolved.refused === "no_database"
            ? "Forbidden: this company isn't set up on this server yet. Contact Stockroom support."
            : "Forbidden: you are not a member of this company.";
        return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32003, message } }, { status: 403 });
      }
      const { tenant } = resolved;
      return mcpHandler.fetch(request, {
        authInfo: {
          token: request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
          clientId: String(claims.client_id ?? claims.azp ?? ""),
          scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
          expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
          extra: { tenant },
        },
      });
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  ));

// The organization plugin also opens its own web routes under
// /api/auth/organization/: about thirty, for inviting, removing, changing
// roles, making or deleting companies and more. Anyone signed in on this site
// could call them and go around our tools and their rules. So only the five our
// pages use stay open; every other one answers 404, including any that a later
// version of the library adds.
const OPEN_ORGANIZATION_ROUTES = new Set(["list", "set-active", "get-invitation", "accept-invitation", "reject-invitation"]);

function isClosedRoute(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return true; // not a readable address
  }
  if (!/organization/i.test(path)) return false;
  // Exactly the plain address, or it's closed: no odd spellings get through.
  const route = /^\/api\/auth\/organization\/([a-z-]+)$/.exec(pathname)?.[1];
  return !route || !OPEN_ORGANIZATION_ROUTES.has(route);
}

// Security headers for the sign-in, company and consent pages:
// - frame-ancestors 'none' / X-Frame-Options: no other site may show these
//   pages inside a frame, so nobody can trick you into clicking "Allow"
//   on an invisible copy (clickjacking).
// - no-store: the browser doesn't keep copies of the pages.
// - no-referrer: the signed sign-in link in the address bar isn't sent to
//   other sites.
// - nosniff: the browser treats the page only as the HTML we say it is.
const html = (body: string) =>
  new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "frame-ancestors 'none'",
      "x-frame-options": "DENY",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });

export default {
  async fetch(request): Promise<Response> {
    const url = new URL(request.url);

    // Door 1: the MCP endpoint, locked: every request needs a valid token.
    if (url.pathname === "/mcp") {
      // A browser asks permission (an OPTIONS "preflight") before calling
      // from a web page. It carries no token and gets no data, so the MCP
      // handler answers it with its CORS headers; everything else needs a token.
      if (request.method === "OPTIONS") return mcpHandler.fetch(request);
      return getGuardedMcp()(request);
    }

    // Door 2: the pages of the sign-in flow, and the one for invitations.
    if (url.pathname === "/sign-in") return html(signInPage());
    if (url.pathname === "/choose-company") return html(chooseCompanyPage());
    if (url.pathname === "/consent") return html(consentPage());
    if (url.pathname === "/accept-invitation") return html(acceptInvitationPage());

    // Doors 3 and 4: Better Auth's own routes (sign-in, oauth2/authorize,
    // oauth2/token, jwks) and the discovery signposts under /.well-known/.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      if (isClosedRoute(url.pathname)) return new Response("Not Found", { status: 404 });
      return getAuth().handler(request);
    }

    // Anything else gets a short hint instead of a blank 404.
    return new Response("learn-mcp-step-07: the MCP endpoint is at /mcp\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
