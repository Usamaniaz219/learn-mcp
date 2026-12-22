// Better Auth: the "front desk" (OAuth authorization server) for this Worker.
// It signs people in, asks them to approve an app, and issues the access
// tokens that Claude and ChatGPT send to /mcp. Its records live in D1.
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";

// Only the three bindings auth needs, so tests and scripts can pass their own.
export type AuthEnv = Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">;

export function createAuth(env: AuthEnv) {
  // This Worker's own address, e.g. https://learn-mcp-step-06.<sub>.workers.dev
  // (http://localhost:5173 in `npm run dev`). Set per mode in cloudflare.config.ts.
  const baseURL = env.BETTER_AUTH_URL;

  const auth = betterAuth({
    baseURL,
    // All of Better Auth's own routes live under /api/auth (sign-in, oauth2/*, jwks).
    basePath: "/api/auth",
    // Signs session cookies and the signed login/consent links. A Worker secret,
    // never in Git (book 14.7).
    secret: env.BETTER_AUTH_SECRET,
    // D1 holds users, sessions, companies, members, apps and signing keys.
    // Better Auth recognises a D1 binding and talks to it directly.
    database: env.AUTH_DB,
    // The plain session /token route isn't needed: apps get tokens from
    // /oauth2/token instead (Better Auth's MCP docs ask for this).
    disabledPaths: ["/token"],
    // The sign-in method you chose: email and password, hashed by Better Auth.
    emailAndPassword: { enabled: true },
    plugins: [
      // Signs access tokens as JWTs and publishes the public key at
      // /api/auth/jwks, so /mcp can check a token without a database call.
      // The header option stops it adding a JWT to ordinary sign-in responses.
      jwt({ disableSettingJwtHeader: true }),
      // Companies (tenants), members and roles. Whoever creates a company is
      // its "admin" (the plugin's default would be "owner"); others join as
      // "member".
      organization({ creatorRole: "admin" }),
      // Makes Better Auth the OAuth server for MCP. `resource` is the address
      // of our /mcp: every token gets it as its audience (`aud`), so a token
      // made for another server is refused. It also serves the signposts at
      // /.well-known/oauth-protected-resource and
      // /.well-known/oauth-authorization-server/api/auth.
      // Dynamic Client Registration stays off (its default).
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        // Which company is this connection for? Decided ONCE, while the user
        // connects, and stored with their consent (its "reference id"). Today
        // everyone has one company, so no picker page is shown
        // (shouldRedirect: false) and we take the session's active company,
        // or else the user's first membership.
        postLogin: {
          page: "/sign-in",
          shouldRedirect: () => false,
          consentReferenceId: async ({ user, session }): Promise<string> => {
            if (typeof session.activeOrganizationId === "string" && session.activeOrganizationId) {
              return session.activeOrganizationId;
            }
            // Read the member table in D1 directly (a plain SQL query).
            const membership = await env.AUTH_DB.prepare(
              `select "organizationId" from "member" where "userId" = ? order by "createdAt" limit 1`,
            )
              .bind(user.id)
              .first<{ organizationId: string }>();
            // Every user should have a company (see the hook below). If not,
            // refuse to issue a token rather than issue one with no company.
            if (!membership) throw new Error("This account belongs to no company.");
            return membership.organizationId;
          },
        },
        // Put that company into every access token as the `org` claim. The
        // token is signed, so /mcp can trust it: the company comes from the
        // verified token, never from a tool argument.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org: referenceId } : {}),
      }),
      // Client ID Metadata Documents: an app's ID is a URL to its ID card,
      // fetched with our Workers-safe fetcher. The MCP 2026-07-28 profile
      // requires the card to name the app and its allowed return addresses.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company: the first sign-up creates a
          // personal one, with the new user as its admin.
          after: async (user) => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },
  });

  return auth;
}
