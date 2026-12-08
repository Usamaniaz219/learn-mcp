# Step 01 notes: Hello World MCP server

##  step 1 done

**Live MCP URL:** https://learn-mcp-step-01.usama-niaz-mcp-219.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`, served over Streamable HTTP at `/mcp` with Cloudflare's stateless `createMcpHandler` and MCP SDK v2 (`@modelcontextprotocol/server`). No auth yet.

## Files

- `src/index.ts`: the Worker entry point. Creates the MCP handler once at module level and routes `/mcp` to it.
- `src/server.ts`: the factory. Builds a fresh `McpServer` with both tools for every request, so no request data is shared.
- `test/stateless.test.ts`: sends 20 concurrent `greet` calls and checks each reply has only its own name.
- `wrangler.jsonc`: Worker name `learn-mcp-step-01`, `compatibility_date` 2026-12-07 (UTC), no `nodejs_compat` flag needed.

## Run, test and deploy

Run these inside `step-01-hello-world/`:

```
npm install          # once
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npm run dev          # local server at http://localhost:8787/mcp
npm run deploy       # publish to Cloudflare (after npx wrangler login)
```

Test locally with the MCP Inspector: `npx @modelcontextprotocol/inspector`, transport Streamable HTTP, URL `http://localhost:8787/mcp`.

## Connected clients

- Claude: custom connector (Customize → Connectors), no sign-in. `greet` works. Screenshot: `claude.png`.
- ChatGPT: custom MCP server plugin (chatgpt.com/plugins), no authentication. `greet` works. Screenshot: `chatgpt.png`.

## What I ran into

- The workers.dev subdomain is for the whole Cloudflare account and must use only lowercase letters, numbers and hyphens (`step01_hello_world` was rejected; `usama-mcp` was taken).
- A new subdomain needs a few minutes before HTTPS works.

## Practice questions

Practice: 1 C, 2 D, 3 A, 4 A, 5 A, 6 C, 7 C, 8 D, 9 B, 10 C (score 7 of 10; missed 1, 4 and 7: correct answers 1 B, 4 C, 7 B)

## Reflection

- What I learned: I learned about how to make the MCP server live in both ChatGPT and Claude.
- What was hard, and how I got past it: Working with Cloudflare is hard.
- What I will learn next on my own: Next I want to optimize this MCP server.
