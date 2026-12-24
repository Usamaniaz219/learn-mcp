// Calls /mcp the way Claude or ChatGPT would: JSON-RPC over HTTP with a real
// bearer token. Shared by the tool tests.
import { exports } from "cloudflare:workers";
import { BASE } from "./auth-helpers";

export interface ToolReply {
  result?: {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, any>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

let nextId = 1;

export async function rpc(token: string, method: string, params: Record<string, unknown>, name?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    authorization: `Bearer ${token}`,
    host: "localhost:5173",
  };
  if (name) headers["mcp-name"] = name;
  const response = await exports.default!.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "tools-test", version: "1.0.0" },
        },
      },
    }),
  });
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
  return JSON.parse(json) as ToolReply & { result?: any };
}

export const callTool = (token: string, name: string, args: Record<string, unknown>) =>
  rpc(token, "tools/call", { name, arguments: args }, name);
