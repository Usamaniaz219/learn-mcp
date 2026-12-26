// Better Auth: the "front desk" (OAuth authorization server) for this Worker.
// It signs people in, asks them to approve an app, and issues the access
// tokens that Claude and ChatGPT send to /mcp. Its records live in D1.
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";

// Only the three bindings auth needs, so tests and scripts can pass their own.
export type AuthEnv = Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">;

// The IDs of the companies a user belongs to right now, oldest membership first.
async function companiesOf(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare(`select "organizationId" as id from "member" where "userId" = ? order by "createdAt"`)
    .bind(userId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export function createAuth(env: AuthEnv) {
  // This Worker's own address, e.g. https://learn-mcp-step-08.<sub>.workers.dev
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
      organization({
        creatorRole: "admin",
        // An invitation is for one email address, so the person accepting it
        // must be signed in with that address AND it must be verified.
        // Otherwise anyone could sign up with a friend's address and take
        // their invitation. This server sends no email, so Stockroom's staff
        // mark an address as verified by hand (step 7's TENANCY.md, section 8).
        requireEmailVerificationOnInvitation: true,
        organizationHooks: {
          // Every new company joins the companies list (migrations/0002) as a
          // shared customer. Only Stockroom's staff move one to its own
          // database. If this insert ever failed, the company would have no
          // row, and the router would refuse it instead of guessing.
          afterCreateOrganization: async ({ organization }) => {
            await env.AUTH_DB.prepare(`insert into "tenants" ("org_id", "tier", "db_binding") values (?, 'shared', 'HYPERDRIVE')`)
              .bind(organization.id)
              .run();
          },
          // An invitation is only as good as the admin who sent it. If they
          // were removed or demoted since, it no longer works.
          beforeAcceptInvitation: async ({ invitation }) => {
            const inviter = await env.AUTH_DB.prepare(`select "role" from "member" where "organizationId" = ? and "userId" = ?`)
              .bind(invitation.organizationId, invitation.inviterId)
              .first<{ role: string }>();
            if (inviter?.role !== "admin") {
              throw new APIError("FORBIDDEN", { message: "This invitation is no longer valid. Ask a company admin for a new one." });
            }
          },
        },
      }),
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
        // connects, and stored with their consent (its "reference id").
        // Someone in one company goes straight on. Someone in several sees
        // /choose-company EVERY time they connect, because reconnecting is
        // how they move to another company (no tool can switch it).
        postLogin: {
          page: "/choose-company",
          // Better Auth asks this before the consent page. true = show the
          // picker. It asks again, with isContinuation: true, when the picker
          // sends the user back; the answer must then be false, or the user
          // would go round in a loop. isContinuation alone proves nothing (the
          // browser sends it), so the choice itself is checked too. Everything
          // is read from D1, never from memory: the next request may run in
          // another copy of the Worker.
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const companies = await companiesOf(env.AUTH_DB, user.id);
            if (companies.length < 2) return false;
            return !(isContinuation && companies.includes(String(session.activeOrganizationId)));
          },
          consentReferenceId: async ({ user, session }): Promise<string> => {
            const companies = await companiesOf(env.AUTH_DB, user.id);
            if (companies.length === 1) return companies[0]!;
            const chosen = String(session.activeOrganizationId);
            // No company, or several and no valid choice: refuse to go on
            // rather than guess which company a token should speak for.
            if (!companies.includes(chosen)) {
              throw new APIError("FORBIDDEN", { message: "Choose one of your companies first, then connect again." });
            }
            return chosen;
          },
        },
        // Put that company into every access token as the `org` claim. The
        // token is signed, so /mcp can trust it: the company comes from the
        // verified token, never from a tool argument. This also runs when an
        // app refreshes its token, so a removed member gets no new ones.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await companiesOf(env.AUTH_DB, user.id)).includes(referenceId)) {
            throw new APIError("FORBIDDEN", { message: "You are not a member of this company." });
          }
          return { org: referenceId };
        },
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
