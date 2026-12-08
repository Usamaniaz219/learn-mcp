// Proves the server keeps no request data between requests: 20 calls to
// `greet` run at the same time, and each reply must contain only its own name.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC tools/call to /mcp and returns the parsed JSON-RPC reply.
async function callTool(id: number, name: string, args: Record<string, unknown>) {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // The 2026-07-28 spec has no handshake: every request says which
      // protocol version it speaks, and names its method in headers too.
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        // The client describes itself on every request, in _meta.
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stateless-test", version: "1.0.0" },
        },
      },
    }),
  });
  expect(response.status).toBe(200);

  // The reply may be plain JSON or a short event stream ("data: {...}").
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
  return JSON.parse(json) as {
    id: number;
    result: { structuredContent: { greeting: string } };
  };
}

describe("stateless MCP server", () => {
  it("keeps 20 concurrent greet calls separate", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);

    // Promise.all starts all 20 requests before any of them finishes.
    const replies = await Promise.all(
      names.map((name, i) => callTool(i + 1, "greet", { name })),
    );

    replies.forEach((reply, i) => {
      const greeting = reply.result.structuredContent.greeting;
      expect(reply.id).toBe(i + 1);
      expect(greeting).toContain(names[i]);
      // No other user's name may leak into this reply.
      for (const other of names) {
        if (other !== names[i]) expect(greeting).not.toMatch(new RegExp(`\\b${other}\\b`));
      }
    });
  });
});
