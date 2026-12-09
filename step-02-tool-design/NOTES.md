# Step 02 notes: Designing good tools

**Live MCP URL:** https://learn-mcp-step-02.usama-niaz-mcp-219.workers.dev/mcp

The step 1 server turned into a notes toolset for Stockroom's sales reps: `list_notes`, `get_note`, `create_note` and `delete_note`, with the notes stored in Workers KV (binding `NOTES`, namespace `learn-mcp-step-02-notes`), never in the Worker's memory.

## Files

- `src/index.ts`: the Worker entry point. Builds the MCP handler per request and passes `env` to the tools, so they can reach KV.
- `src/server.ts`: the four notes tools, each with a description, a tight Zod input schema, an output schema with `structuredContent`, annotations, and recoverable `isError` results.
- `src/bad-design.ts`: a deliberately bad `save` tool for comparison. It is not registered on the server.
- `TOOL-DESIGN.md`: the bad vs good comparison.
- `test/stateless.test.ts`: 5 tests: a note survives between requests, 20 concurrent saves stay separate, the list returns paged summaries, a missing note gives a recoverable error, and delete works once.
- `wrangler.jsonc`: Worker `learn-mcp-step-02`, `compatibility_date` 2026-12-09, KV binding `NOTES`.

## Design choices

- `list_notes` returns pages of short summaries (id, title, date) with a cursor, and `get_note` returns one full note, so results stay small.
- The server makes each note's id and date, so the model can't invent or overwrite them.
- Annotations: `list_notes` and `get_note` are `readOnlyHint: true`; `create_note` is a non-destructive write; `delete_note` is `destructiveHint: true`, so the host asks before deleting.
- A missing note returns `isError: true` with a next step ("Use list_notes to find the right id").
- A note's text is labelled as saved data, not instructions, before it reaches the model.

## Run, test and deploy

Run these inside `step-02-tool-design/`:

```
npx wrangler kv namespace create learn-mcp-step-02-notes   # once, then put the id in wrangler.jsonc
npm install
npm run typecheck
npm test
npm run deploy
```

## Connected clients

Tested with five prompts that never name a tool (save two notes, list them, read one, delete one). The right tool was picked each time in both apps.

- Claude: custom connector. Screenshot: `claude.png`.
- ChatGPT: custom MCP server. Screenshot: `chatgpt.png`.

## Practice questions

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D (score 10 of 10)

## Reflection

- What I learned: How to make tools the model uses correctly by giving them a clear name and description, tight input and output schemas, and honest annotations.
- What was hard, and how I got past it: Writing good descriptions and choosing the right annotations was hard. Comparing a bad tool with a good one, and testing real prompts in Claude and ChatGPT, showed me what works.
- What I will learn next on my own: How to write clear prompts and descriptions that work reliably every time.
