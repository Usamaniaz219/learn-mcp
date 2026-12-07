# Step 00 notes: readiness check

## Tool versions

Checked on 5 December 2026, in PowerShell on Windows.

| Tool | Version |
| --- | --- |
| Node.js | v24.22.3 (meets the 24.22.1 minimum) |
| npm | 11.19.1 |
| git | 2.46.0.windows.1 |
| Wrangler (`npx wrangler --version`) | 4.171.0 |
| GitHub Desktop | installed |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending: passes once this file is committed, tagged `step-00-done` and pushed in GitHub Desktop | Nothing yet |
| 2. The terminal | Yes. A variable set with `$env:` only lives in that PowerShell session, so a new window doesn't have it | Nothing needed |
| 3. Reading TypeScript | Yes, on the second try. `async`/`await` and Zod's `safeParse` were new to me; after a walkthrough I answered three new questions right (an empty `sku` fails `min(1)`, `2 >= 5` gives `ok: false`, and without `await` `res` is a promise, so `res.ok` doesn't work) | Walkthrough with Claude; 14.4 (schemas) and 14.8 (async and await) for depth |
| 4. HTTP, JSON and APIs | Yes. Found the 200 status, `application/json` and `"default_branch": "main"`, and knew a missing repo gives 404. Learned that `Authorization: Bearer` proves who is asking | Nothing needed (14.7 optional) |
| 5. SQL basics | Yes. One row, Karachi Foods, 500. `customers.id` is the primary key and `orders.customer_id` the foreign key | Nothing needed |
| 6. Keeping secrets safe | Not yet. Knew `.gitignore` keeps `.dev.vars` out of git. Claude explained the rest: local secrets go in `.dev.vars`, deployed ones via `npx wrangler secret put NEON_URL`, and a leaked key must be rotated first. Retry skipped for now | To read before Step 4: 14.7 "Where does the key go?", field guide F0, F1 and F6 |
| 7. Working with Claude in a Claude project | Partly. Local folder and fork added to the project, and Claude's reported access matched my settings. Still to do: project instructions saying never commit or push, and the `build-mcp-server` skill test in a new thread | 12.8 if the skill test fails |

## Reflection

- What I learned: How environment variables only live in one terminal session, or how to read an HTTP response's status, headers and body.
- What was hard and how I got past it: async/await in Check 3, and  the secrets questions in Check 6, and what helped you understand them.
- What I will learn next on my own: reading book sections 14.4 and 14.8, and the field guide on secrets.
