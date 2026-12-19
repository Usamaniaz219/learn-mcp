// Only admins may call the admin tool. Every call goes through /mcp with a real token, like Claude's.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, decodePayload, signUpAndGetToken } from "./auth-helpers";

interface ToolReply {
  result: {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
}

let nextId = 1;

// One tools/call as the user who owns `token`.
async function callToolAs(token: string, name: string, args: Record<string, unknown>) {
  const response = await exports.default!.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
      authorization: `Bearer ${token}`,
      // Real requests always carry a Host header (see stateless.test.ts).
      host: "localhost:5173",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "isolation-test", version: "1.0.0" },
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
  return JSON.parse(json) as ToolReply;
}

const textOf = (reply: ToolReply) => reply.result.content.map((c) => c.text).join("\n");

describe("list_company_members (admin only)", () => {
  it("lets an admin see their company's members", async () => {
    const token = await signUpAndGetToken("omar@peshawar-mart.test", "Omar");
    const reply = await callToolAs(token, "list_company_members", {});
    expect(reply.result.isError).toBeFalsy();
    expect(reply.result.structuredContent!.members).toEqual([
      expect.objectContaining({ name: "Omar", email: "omar@peshawar-mart.test", role: "admin" }),
    ]);
  });

  it("refuses a member, with the role re-checked on every call", async () => {
    const token = await signUpAndGetToken("bilal@multan-supply.test", "Bilal");
    const { sub, org } = decodePayload(token);

    // An admin demotes Bilal. His token doesn't change: only the database does.
    await env.AUTH_DB.prepare(`update "member" set "role" = 'member' where "userId" = ? and "organizationId" = ?`)
      .bind(sub, org)
      .run();

    const reply = await callToolAs(token, "list_company_members", {});
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("Forbidden (403)");
    expect(textOf(reply)).not.toContain("bilal@multan-supply.test");
  });
});
