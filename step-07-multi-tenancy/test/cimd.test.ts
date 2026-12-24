// Prompt 8: how we fetch an app's ID card (Client ID Metadata Document).
// The outside world is replaced by a stub of fetch(), so these tests need no
// network and can play a misbehaving server on purpose.
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";
import { BASE } from "./auth-helpers";

const CLIENT_ID = "https://app.example.com/oauth/client.json";
const REDIRECT_URI = "https://app.example.com/callback";
const realFetch = globalThis.fetch;

// A stand-in for the internet: answers the ID-card URL, and, like a real
// browser fetch, FOLLOWS redirects unless asked not to. Records every URL hit.
function stubInternet(answer: () => Response) {
  const hits: string[] = [];
  const stub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://app.example.com/") && !url.startsWith("https://elsewhere.example.net/")) {
      return realFetch(input, init); // anything else (e.g. the Worker itself)
    }
    hits.push(url);
    if (url.startsWith("https://elsewhere.example.net/")) return Response.json({ evil: true });
    const res = answer();
    const location = res.headers.get("location");
    if (location && res.status >= 300 && res.status < 400 && res.status !== 304 && init?.redirect !== "manual") {
      hits.push(location);
      return Response.json({ evil: true }); // followed the redirect
    }
    return res;
  });
  vi.stubGlobal("fetch", stub);
  return hits;
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchClientMetadataResource", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses to follow a ${status} redirect`, async () => {
      const hits = stubInternet(
        () => new Response(null, { status, headers: { location: "https://elsewhere.example.net/fake.json" } }),
      );
      const res = await fetchClientMetadataResource(CLIENT_ID);
      // The redirect comes back to Better Auth as-is, and is never followed.
      expect(res.status).toBe(status);
      expect(hits).toEqual([CLIENT_ID]);
    });
  }

  it("lets 304 Not Modified through, for revalidating a cached document", async () => {
    const hits = stubInternet(() => new Response(null, { status: 304, headers: { etag: '"v1"' } }));
    const res = await fetchClientMetadataResource(CLIENT_ID, { headers: { "if-none-match": '"v1"' } });
    expect(res.status).toBe(304);
    expect(hits).toEqual([CLIENT_ID]);
  });
});

// The whole path: an app introduces itself by its ID-card URL at /authorize.
// Each test uses its own client_id, because Better Auth caches an ID card
// it has already accepted (for up to 60 minutes).
const authorize = (redirectUri: string, clientId = CLIENT_ID) =>
  exports.default!.fetch(
    `${BASE}/api/auth/oauth2/authorize?` +
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid profile",
        state: "s",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
        resource: `${BASE}/mcp`,
      }),
    { redirect: "manual" },
  );

const idCard = () =>
  Response.json({ client_id: CLIENT_ID, client_name: "Example app", redirect_uris: [REDIRECT_URI] });

describe("CIMD sign-in, end to end", () => {
  it("accepts an app whose ID card is served at its own URL", async () => {
    stubInternet(idCard);
    const res = await authorize(REDIRECT_URI);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!, BASE).pathname).toBe("/sign-in");
  });

  it("refuses an app whose ID-card URL redirects somewhere else", async () => {
    stubInternet(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.net/fake.json" } }));
    const res = await authorize(REDIRECT_URI, "https://app.example.com/oauth/moved.json");
    expect(new URL(res.headers.get("location") ?? BASE, BASE).pathname).not.toBe("/sign-in");
  });

  it("refuses a return address the ID card doesn't list", async () => {
    stubInternet(idCard);
    const res = await authorize("https://attacker.example.org/steal");
    const location = res.headers.get("location") ?? "";
    // Never sends the browser (or a code) to the unlisted address.
    expect(location).not.toContain("attacker.example.org");
    expect(new URL(location || BASE, BASE).pathname).not.toBe("/sign-in");
  });
});
