// Entry point of the Worker: every HTTP request arrives here.
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      // The tools need this request's env (for the NOTES binding), so the
      // handler is built per request and hands env to createServer().
      // It is cheap to build, and it keeps nothing between requests.
      const mcpHandler = createMcpHandler(() => createServer(env), { route: "/mcp" });
      return mcpHandler(request, env, ctx);
    }

    // Anything else gets a short hint instead of a blank 404.
    return new Response("learn-mcp-step-02: the MCP endpoint is at /mcp\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
