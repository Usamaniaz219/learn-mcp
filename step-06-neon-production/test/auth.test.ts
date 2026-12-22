// The lock on /mcp and the discovery signposts (prompt 5).
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, decodePayload, signUpAndGetToken } from "./auth-helpers";

const callMcp = (headers: Record<string, string> = {}) =>
  exports.default!.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
      // Real requests always carry a Host header; the MCP handler refuses
      // localhost requests without one (protection against DNS rebinding).
      host: "localhost:5173",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "auth-test", version: "1.0.0" },
        },
      },
    }),
  });

describe("auth", () => {
  it("refuses /mcp without a token, pointing to the signpost", async () => {
    const res = await callMcp();
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("serves both signposts, with CIMD on and DCR off", async () => {
    const resource = await (await exports.default!.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json<
      Record<string, unknown>
    >();
    expect(resource.resource).toBe(`${BASE}/mcp`);
    expect(resource.authorization_servers).toEqual([`${BASE}/api/auth`]);

    const server = await (
      await exports.default!.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`)
    ).json<Record<string, unknown>>();
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.code_challenge_methods_supported).toContain("S256");
    expect(server.registration_endpoint).toBeUndefined();
  });

  it("issues a token for this /mcp, naming the user's company, and accepts it", async () => {
    const token = await signUpAndGetToken("ali@example.com", "Ali");
    const claims = decodePayload(token);
    expect(claims.aud).toContain(`${BASE}/mcp`);
    expect(typeof claims.sub).toBe("string");
    expect(typeof claims.org).toBe("string");

    const res = await callMcp({ authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
  });

  it("refuses a token whose signature was changed", async () => {
    const token = await signUpAndGetToken("sara@example.com", "Sara");
    const tampered = token.slice(0, -4) + (token.endsWith("AAAA") ? "BBBB" : "AAAA");
    const res = await callMcp({ authorization: `Bearer ${tampered}` });
    expect(res.status).toBe(401);
  });
});
