https://learn-mcp-step-07.usama-niaz-mcp-219.workers.dev/mcp

# Step 07 notes: one server, many companies

Step 6's sales server, made multi-tenant by design. The decision, every place that touches company data and the test results are in [TENANCY.md](TENANCY.md).

## How one request finds its data

1. **The token** names the user and one company, chosen while connecting. To work in another company, the user reconnects.
2. **The tenant module** (`src/tenant.ts`) checks the member list on every request and builds one context: company, user, role, tier. A removed person is refused on their next call.
3. **The router** (`src/router.ts`) reads the `tenants` table and opens the right database. A company it can't place is refused, never sent to the shared database as a guess.
4. **Row-level security** hides other companies' rows in both databases.

No tool accepts a company or user ID, and no tool knows which database it uses.

## Databases

| Database | Who | Binding |
| --- | --- | --- |
| Neon project `stockroom`, branch `step-07` | shared companies | `HYPERDRIVE` |
| Neon project `stockroom-retailer` | one enterprise company | `HYPERDRIVE_RETAILER` |
| Branch `step-07-dev` | `npm run dev` | local |
| Branch `test`, with a second database in it | `npm test`, wiped every run | local |
| D1 `learn-mcp-step-07-auth` | sign-in, members, invitations, `tenants` | `AUTH_DB` |

`npm run db:migrate:all` applies the same migrations to every tenant database.

## New tools

| Tool | Who | What |
| --- | --- | --- |
| `list_my_companies` | everyone | own companies and how to switch |
| `get_company_settings` | everyone | currency, year start, sales threshold |
| `update_company_settings` | admin | saves in Neon, clears the KV copy |
| `invite_member` | admin | makes a link. No email is sent |
| `remove_member` | admin | access ends on the next call |

Better Auth's own `/api/auth/organization/` routes are closed, except the five our pages use.

## Problem I met

After I moved Sara's company to its own database, creating an order said "no customer found". Her sample sales were not in the new database yet. The server showed nothing instead of falling back to the shared database, which is what we want. Seeding her own database fixed it.

## Skipped

Prompt 6, per-company single sign-on (optional).

## Screenshots

- `claude.png`: Ali (small shop) sees only his order, and can't get Sara's order 1113
- `chatgpt.png`, `chatgpt-orders.png`: Sara (retailer) sees her own orders and settings, and nothing of Ali's
- `claude-member.png`: Ali, invited as a member, sees the orders of Sara's company but can't change its currency
- `logs.png`: one log line for a refused settings change in Sara's company, with `database` = `HYPERDRIVE_RETAILER`

## Practice

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C, 11 A, 12 B, 13 D, 14 A, 15 D. Score: 15/15.

## Reflection

- What I learned: I learned about multi-tenancy and its implementation, and how to ensure security in shared database tables.
- What was hard and how I got past it: Sara's order wasn't created. I found out that her own database had no sample data yet, and I added it.
- What I will learn next on my own: Single sign-on, the part we skipped.
