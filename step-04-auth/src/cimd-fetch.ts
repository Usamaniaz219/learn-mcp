// How Better Auth downloads a client's ID card (its Client ID Metadata
// Document, such as https://chatgpt.com/oauth/client.json).
//
// Better Auth's ready-made fetcher (@better-auth/cimd/node) needs Node's DNS
// and HTTPS modules, which Workers don't have, so we give it the Workers
// fetch() instead, with one rule: never follow a redirect. A metadata
// document must be served from the exact URL that is the client's ID, so a
// 301/302/303/307/308 is handed back to Better Auth unfollowed, and it
// refuses the client. (A 304 Not Modified is not a redirect: it passes
// through, so Better Auth can revalidate a cached document.)
// Workers can't reach private or internal addresses, which covers the other
// network rule the CIMD spec asks for. Prompt 8's security review tests this.
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

export const fetchClientMetadataResource: ClientMetadataResourceFetch = (input, init) =>
  fetch(input, { ...init, redirect: "manual" });
