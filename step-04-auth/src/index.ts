// Entry point of the Worker: every HTTP request arrives here.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// The handler is built ONCE per running copy of the Worker (not per request),
// because it owns the notification "bus": a client that opens a
// subscriptions/listen stream registers on this handler's bus, and
// mcpHandler.notify publishes onto the same bus. With a handler per request,
// each request would have its own bus and a notice could never reach anyone.
//
// This keeps no notes or user data in memory. The factory below still builds
// a brand-new McpServer for every request, and the notes stay in KV. `env`
// comes from "cloudflare:workers", which gives the bindings without a request.
// (The ": McpServer" return type lets TypeScript accept the factory using
// mcpHandler before mcpHandler itself is finished being defined.)
const mcpHandler = createMcpHandler((): McpServer => createServer(env, mcpHandler.notify), {
  route: "/mcp",
});

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    // Anything else gets a short hint instead of a blank 404.
    return new Response("learn-mcp-step-04: the MCP endpoint is at /mcp\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
