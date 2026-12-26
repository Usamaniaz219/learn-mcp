// ONE LOG LINE PER TOOL CALL: who called what, how it went, and which database
// the router picked. It answers "which database did this company's queries
// reach?" and "who called this tool?" later on.
//
// Never logged: the token, the tool's input, its result, SQL, names or emails.
//
// A call whose input is refused by the schema (an extra org_id field, for
// example) never reaches the tool, so it has no line here.
import type { McpServer } from "@modelcontextprotocol/server";
import { databaseFor } from "./router";
import type { TenantContext } from "./tenant";

// ok = answered; tool_error = the tool said no (a wrong name, not an admin);
// failed = something broke.
type Outcome = "ok" | "tool_error" | "failed";

type AnyHandler = (...args: unknown[]) => unknown;

// Makes every tool registered on `server` from now on write its log line.
// Doing it here, once, means no tool can forget to.
export function logToolCalls(server: McpServer, tenant: TenantContext, requestId: string): void {
  const register = server.registerTool.bind(server) as unknown as (name: string, config: unknown, handler: AnyHandler) => unknown;

  const registerLogged = (tool: string, config: unknown, handler: AnyHandler) =>
    register(tool, config, async (...args) => {
      const started = Date.now();
      let outcome: Outcome = "failed";
      try {
        const result = (await handler(...args)) as { isError?: boolean };
        outcome = result.isError ? "tool_error" : "ok";
        return result;
      } finally {
        console.log({
          event: "tool_call",
          tool,
          outcome,
          org: tenant.orgId,
          user: tenant.userId,
          database: databaseFor(tenant),
          ms: Date.now() - started,
          request: requestId,
        });
      }
    });
  server.registerTool = registerLogged as unknown as McpServer["registerTool"];
}
