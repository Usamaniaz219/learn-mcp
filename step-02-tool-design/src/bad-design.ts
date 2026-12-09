// ⚠️ A DELIBERATELY BAD tool, kept only for comparison (see TOOL-DESIGN.md).
// It is NOT registered on the live server: nothing imports this file, so the
// model never sees it. Compare it with create_note in server.ts.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadSaveTool(server: McpServer, env: Env): void {
  server.registerTool(
    // Bad: "save" says nothing about notes. A user who asks to "note down a
    // call" shares no words with it, so tool search may never surface it.
    "save",
    {
      // Bad: no title, no description. The model must guess what it does.
      // Bad: a loose schema. One vague string with no limits, and an
      // unexplained optional flag the model will fill in at random.
      inputSchema: z.object({
        d: z.string(),
        x: z.string().optional(),
      }),
      // Bad: no annotations, so the host must assume the worst about it.
    },
    async ({ d, x }) => {
      // Bad: the caller's flag picks the key, so it can overwrite any note.
      const key = x ?? String(Date.now());
      await env.NOTES.put(key, d);
      // Bad: "ok" with no id, so the model can't refer to what it saved.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
