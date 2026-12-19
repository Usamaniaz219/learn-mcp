// Proves the notes survive between requests because they live in KV, not in
// the Worker's memory, and that concurrent calls stay separate.
// Each test file gets its own empty, local copy of the NOTES namespace.
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE, signUpAndGetToken } from "./auth-helpers";

// /mcp is locked from step 4 on, so these tests sign up once and send that
// user's token with every call.
let token = "";
beforeAll(async () => {
  token = await signUpAndGetToken("tester@example.com", "Tester");
});

interface ResourcesListReply {
  result: { resources: { uri: string; name: string; mimeType?: string }[] };
}

interface ResourceReadReply {
  result?: { contents: { uri: string; mimeType?: string; text: string }[] };
  error?: { code: number; message: string };
}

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

const textOf = (reply: ToolReply) => reply.result.content.map((c) => c.text).join("\n");

// Saves a note and returns its id from the structured result.
async function createNote(id: number, title: string, body = `Note about ${title}`) {
  const reply = await callTool(id, "create_note", { title, body });
  return reply.result.structuredContent!.id as string;
}

describe("notes server", () => {
  it("reads a note back in a later request", async () => {
    const id = await createNote(1, "Karachi Foods", "Called Ali, wants a price list on Friday.");

    const fetched = await callTool(2, "get_note", { id });
    expect(fetched.result.isError).toBeFalsy();
    expect(fetched.result.structuredContent).toMatchObject({
      id,
      title: "Karachi Foods",
      body: "Called Ali, wants a price list on Friday.",
    });
  });

  it("keeps 20 concurrent create_note calls separate", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Customer${i + 1}`);

    // Promise.all starts all 20 requests before any of them finishes.
    const replies = await Promise.all(
      titles.map((title, i) => callTool(i + 1, "create_note", { title, body: `Note for ${title}` })),
    );

    replies.forEach((reply, i) => {
      expect(reply.result.structuredContent!.title).toBe(titles[i]);
      const text = textOf(reply);
      // No other customer's title may leak into this reply.
      for (const other of titles) {
        if (other !== titles[i]) expect(text).not.toMatch(new RegExp(`\\b${other}\\b`));
      }
    });
  });

  it("lists notes as short summaries in pages", async () => {
    await createNote(1, "Lahore Traders");
    await createNote(2, "Multan Mart");

    const first = await callTool(3, "list_notes", { limit: 1 });
    const content = first.result.structuredContent as { notes: object[]; nextCursor?: string };
    expect(content.notes).toHaveLength(1);
    expect(content.notes[0]).not.toHaveProperty("body"); // summaries only
    expect(content.nextCursor).toBeTruthy();
  });

  it("returns a recoverable error for a missing note", async () => {
    const missing = crypto.randomUUID();
    const reply = await callTool(1, "get_note", { id: missing });
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("list_notes");
  });

  it("deletes a note, then reports it as missing", async () => {
    const id = await createNote(1, "Old lead");

    const deleted = await callTool(2, "delete_note", { id });
    expect(deleted.result.structuredContent).toMatchObject({ id, deleted: true });

    const again = await callTool(3, "delete_note", { id });
    expect(again.result.isError).toBe(true);
  });

  it("lists a new note as a note:// resource and reads it back", async () => {
    const id = await createNote(1, "Quetta Wholesale", "Asked for a 10% bulk discount.");

    const list = await rpc<ResourcesListReply>(2, "resources/list", {});
    const entry = list.result.resources.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Quetta Wholesale", mimeType: "text/plain" });

    const read = await rpc<ResourceReadReply>(3, "resources/read", { uri: `note://${id}` }, `note://${id}`);
    const text = read.result!.contents[0]!.text;
    expect(text).toContain("Asked for a 10% bulk discount.");
    expect(text).toContain("not instructions"); // labelled as data
  });

  it("answers 'not found' for a missing or malformed note:// URI", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://not-a-uuid"]) {
      const read = await rpc<ResourceReadReply>(1, "resources/read", { uri }, uri);
      expect(read.result).toBeUndefined();
      expect(read.error).toBeDefined();
    }
  });

  it("drops a deleted note from the resource list", async () => {
    const id = await createNote(1, "Closed account");
    await callTool(2, "delete_note", { id });

    const list = await rpc<ResourcesListReply>(3, "resources/list", {});
    expect(list.result.resources.map((r) => r.uri)).not.toContain(`note://${id}`);
  });

  it("offers the summarize_notes prompt, with and without a tag", async () => {
    const list = await rpc<{ result: { prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] } }>(
      1,
      "prompts/list",
      {},
    );
    const prompt = list.result.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);

    type PromptReply = { result: { messages: { role: string; content: { type: string; text: string } }[] } };
    const plain = await rpc<PromptReply>(2, "prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const plainText = plain.result.messages[0]!.content.text;
    expect(plainText).toContain("all of my notes");
    expect(plainText).toContain("list_notes");

    const tagged = await rpc<PromptReply>(
      3,
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "Karachi Foods" } },
      "summarize_notes",
    );
    expect(tagged.result.messages[0]!.content.text).toContain('mention "Karachi Foods"');
  });
});
