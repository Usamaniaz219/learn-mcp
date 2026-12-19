// The factory: builds a brand-new MCP server, with its tools, for ONE request.
// Never move the McpServer to module level: concurrent requests would then
// share it (see test/stateless.test.ts).
//
// Step 5: the KV notes tools are gone. The business data (Stockroom's sales)
// lives in Neon Postgres and is reached through src/db.ts. The read-only
// sales tools arrive in prompt 6; until then the server keeps step 4's
// admin tool.
import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./caller";

// A recoverable error: isError tells the model the call failed, and the text
// says what to do next, so it can fix the call instead of giving up.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// notify publishes list-changed notices to clients listening on
// subscriptions/listen (see src/index.ts). No tool uses it yet.
// caller is the verified user, company and role for THIS request (src/caller.ts).
export function createServer(env: Env, _notify: ServerNotifier, caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  // ---- Admin-only tool --------------------------------------------------
  // list_company_members: who is in the caller's company, and their roles.
  // The role check runs in the handler on EVERY call. Hiding a tool from a
  // list is not protection: a script can call any tool by name.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in your company with their name, email and role (admin or member). Only company admins may use this; for members it returns a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({ name: z.string(), email: z.string(), role: z.string(), joinedAt: z.string() }),
        ),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      if (caller.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can list members. Your role in this company is member. Ask an admin if you need this list.",
        );
      }
      // Only the caller's own company, from the verified token.
      const { results } = await env.AUTH_DB.prepare(
        `select u."name" as name, u."email" as email, m."role" as role, m."createdAt" as joinedAt
           from "member" m join "user" u on u."id" = m."userId"
          where m."organizationId" = ?
          order by m."createdAt"`,
      )
        .bind(caller.orgId)
        .all<{ name: string; email: string; role: string; joinedAt: string }>();
      const members = results.map((r) => ({ ...r, joinedAt: String(r.joinedAt) }));
      return {
        content: [
          {
            type: "text" as const,
            text:
              `${members.length} member(s) in your company:\n` +
              members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`).join("\n"),
          },
        ],
        structuredContent: { members },
      };
    },
  );

  return server;
}
