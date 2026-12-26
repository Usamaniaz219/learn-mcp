// The MCP server is stateless: a brand-new McpServer answers every request,
// so concurrent calls never share state. Step 5 removed the notes tools.
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE, signUpAndGetToken } from "./auth-helpers";

// /mcp is locked from step 4 on, so these tests sign up once and send that
// user's token with every call.
let token = "";
beforeAll(async () => {
  token = await signUpAndGetToken("tester@example.com", "Tester");
});

interface ToolReply {
  id: number;
  result: {
    content: { type: string; text: string }[];
    // Loosely typed: each tool returns a different shape.
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
}

// Sends one JSON-RPC request to /mcp and returns the parsed JSON-RPC reply.
// Every call is a separate HTTP request, just like calls from Claude.
// mcpName is the Mcp-Name header: the tool or prompt name, or the resource
// URI, for the methods that carry one.
async function rpc<T>(id: number, method: string, params: Record<string, unknown>, mcpName?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    // The 2026-07-28 spec has no handshake: every request says which
    // protocol version it speaks, and names its method in headers too.
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    authorization: `Bearer ${token}`,
    // Real requests always carry a Host header; the MCP handler refuses
    // localhost requests without one (protection against DNS rebinding).
    host: "localhost:5173",
  };
  if (mcpName) headers["mcp-name"] = mcpName;

  const response = await exports.default!.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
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
  return JSON.parse(json) as T;
}

// Sends one tools/call.
const callTool = (id: number, name: string, args: Record<string, unknown>) =>
  rpc<ToolReply>(id, "tools/call", { name, arguments: args }, name);


interface ToolsListReply {
  result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
}

describe("step 5 server", () => {
  it("lists the step 5 tools, and none of the old notes tools", async () => {
    const reply = await rpc<ToolsListReply>(1, "tools/list", {});
    const names = reply.result.tools.map((t) => t.name);
    expect(names).toContain("list_company_members");
    for (const old of ["list_notes", "get_note", "create_note", "delete_note"]) {
      expect(names).not.toContain(old);
    }
  });

  it("keeps 20 concurrent calls separate", async () => {
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, i) => callTool(100 + i, "list_company_members", {})),
    );
    // Each reply answers its own request id, and every one succeeded.
    expect(replies.map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => 100 + i));
    for (const r of replies) expect(r.result.isError).toBeFalsy();
  });
});
