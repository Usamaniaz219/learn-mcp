// Entry point of the Worker: every HTTP request arrives here.
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// The handler is created ONCE, when the Worker starts. It holds no request
// data: for every request it calls createServer() to build a fresh McpServer.
// That is why it is safe to keep it at module level.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    // Anything else gets a short hint instead of a blank 404.
    return new Response("learn-mcp-step-01: the MCP endpoint is at /mcp\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
