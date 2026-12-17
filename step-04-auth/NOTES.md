# Step 04 notes: Authorization with Better Auth and D1

**Live MCP URL:** https://learn-mcp-step-04.usama-niaz-mcp-219.workers.dev/mcp

The notes server from steps 2 and 3, now behind sign-in. Claude and ChatGPT run OAuth when the connector is added, then send an access token with every call. Every user belongs to a company (a tenant) with a role (`admin` or `member`); a first sign-up creates a personal company with the user as its admin. Notes stay in Workers KV (`learn-mcp-step-04-notes`), each under `org:<orgId>:user:<userId>:note:<noteId>`, so each user sees only their own. Better Auth keeps its records in D1 (`learn-mcp-step-04-auth`).

## How a call is checked

1. No token, or a bad one: **401** with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`, the signpost that starts the sign-in flow.
2. Valid token (signature, issuer, expiry, and audience = this server's `/mcp`, checked by Better Auth's `requireMcpAuth`): the server reads `userId` (`sub`) and `orgId` (`org`) from the token, and looks the **role** up in D1 on every request.
3. Not a member of that company (any more): **403**.
4. Tools get the caller. No tool takes a company or user ID as an argument.

## Files

- `src/auth.ts`: Better Auth with email and password, D1, and the plugins `jwt()` (signs tokens, publishes keys), `organization()` (companies and roles, creator is `admin`), `mcp()` (the OAuth server; puts the company into each token as `org`; DCR off) and `cimd()` (Client ID Metadata Documents, MCP 2026-07-28 profile).
- `src/cimd-fetch.ts`: fetches an app's ID card with the Workers `fetch`, never following redirects.
- `src/caller.ts`: works out who is calling (user, company, current role).
- `src/pages.ts`: the `/sign-in` and `/consent` pages.
- `src/index.ts`: routes `/mcp` (locked), the two pages, `/api/auth/*` and `/.well-known/*`.
- `src/server.ts`: the notes tools, resource and prompt, with per-user keys, plus the admin-only `list_company_members`.
- `migrations/0001_better_auth.sql`: Better Auth's 15 tables, generated with `npx auth generate --config scripts/auth-schema.ts`.
- `test/`: 30 tests in 5 files: `stateless` (the step 3 notes tests, now with a token), `auth` (401 and signposts, CIMD on and DCR off, token names the company, tampered token refused), `isolation` (another user's note can't be read, listed or deleted; key format; admin tool for admins only, role re-checked after a demotion), `cimd` (redirects 301/302/303/307/308 refused, 304 let through, a full CIMD sign-in, an unlisted return address refused) and `security` (page headers, cross-site sign-up refused, short passwords refused, CORS preflight).

## Client registration

Claude and ChatGPT both identify themselves with a **Client ID Metadata Document** (CIMD): their client ID is a URL to a JSON "ID card" (ChatGPT's is `https://chatgpt.com/oauth/client.json`), which Better Auth fetches and checks. Dynamic Client Registration is **off**: Better Auth would need to let anyone register an app, and neither client needs it.

## Security review (prompt 8)

| Area | Finding | Result |
|---|---|---|
| Token validation | `requireMcpAuth` checks signature (Better Auth's keys), issuer, expiry and audience on every request; company from the signed token; role from D1 each call | OK, tested (missing, tampered, demoted) |
| Redirect URIs | Must exactly match one listed in the app's ID card | OK, tested (unlisted address refused) |
| CIMD fetcher | Ours, because Better Auth's needs Node's DNS and HTTPS. `redirect: "manual"`: 301/302/303/307/308 are never followed; 304 passes through for revalidation. Workers can't reach private addresses | OK, 6 tests |
| Secrets | `BETTER_AUTH_SECRET`: `.dev.vars` locally (git-ignored), Worker secret when deployed, set from a temporary git-ignored file that was deleted. Git history checked: only placeholders. Tests use a throwaway value | OK |
| CSRF | Better Auth refuses sign-in and consent requests from other origins | OK, tested |
| CORS | `/mcp` answered a browser's preflight with 401, so browser-based clients (such as the MCP Inspector) couldn't connect | **Fixed**: preflight passes to the MCP handler (no data, no token needed) |
| Clickjacking | The consent page could be shown inside another site's frame | **Fixed**: `frame-ancestors 'none'`, `X-Frame-Options: DENY`, plus `no-store`, `no-referrer`, `nosniff` |
| Passwords | At least 8 characters, hashed by Better Auth | OK, tested |
| Rate limiting | Better Auth's default rate limit is kept in memory, which each Worker copy has separately | Follow-up for step 16 (shared store or Cloudflare rate limiting) |

## Run, test and deploy

```
npm install
copy .dev.vars.example .dev.vars        # then put a random BETTER_AUTH_SECRET in it
npx cf d1 migrations apply d080f190-f16c-4349-b96b-55995565c81e --local
npm run typecheck
npm test
npm run dev                             # http://localhost:5173/mcp
npx cf d1 migrations apply d080f190-f16c-4349-b96b-55995565c81e   # real D1
npm run deploy
```

The first deploy of a Worker with a required secret needs the secret in the same command: `npx cf deploy --secrets-file <git-ignored file>`, then delete the file. Later changes: `npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-04`.

`compatibilityDate` is 2026-12-15, one day before this step was created, because the local Workers runtime installed with the tests only supported dates up to 15 December.

## Connected clients

- **Claude:** added as a custom connector, signed up on `/sign-in`, allowed on `/consent`; notes tools and `list_company_members` work (`claude.png`).
- **ChatGPT:** added at chatgpt.com/plugins as a custom MCP server with OAuth (CIMD); the same account signs in; tools work (`chatgpt.png`).

## Project defence

Video link: 

## Practice questions

Practice: 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 B, 9 C, 10 A, 11 B, 12 D, 13 C, 14 B, 15 A

Score: 14 of 15. Missed 8 (answer D): `.gitignore` only controls what Git commits, not what an agent can read; a deny rule in Claude Code's settings is enforced by the tool. To re-read: book 12.3, Permissions, and plan before you act.

## Reflection

- What I learned: how to secure an MCP server with OAuth sign-in, and how to build multi-tenancy in from the start, so every user belongs to a company and only sees their own notes.
- What was hard, and how I got past it: understanding the sign-in flow (401, discovery, consent, token) was difficult for me. I got past it by going through it step by step with diagrams, one concept at a time, and then watching each step work in Claude and ChatGPT.
- What I will learn next on my own: how to manage context efficiently when a server runs serverless, with no memory kept between requests.
