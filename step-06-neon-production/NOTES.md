# Step 06 notes: production data access on Neon

Step 5's sales server, made ready for paying customers: Hyperdrive in front of
Neon, a locked-down database role, paged and summary tools, a transactional
write tool, and row-level security, proved with a data matrix.

## Branches and roles

| Neon branch | Used by | Connects as |
| --- | --- | --- |
| `step-06` | the deployed Worker, through Hyperdrive | `stockroom_app` |
| `step-06-dev` | `npm run dev` (`HYPERDRIVE_LOCAL_URL`) and the scripts (`DATABASE_URL`) | `stockroom_app` / `neondb_owner` |
| `test` | `npm test`, wiped and rebuilt every run | `stockroom_app` (a fresh password each run) and `neondb_owner` |

- `neondb_owner` owns the tables and runs the migration and seed scripts on my computer.
- `stockroom_app` (migration 005) is the Worker's role: it reads and writes rows in the five sales tables, can't change the schema, can't TRUNCATE, and is `NOBYPASSRLS`. It was made in SQL, not in the Neon console, because a console role joins `neon_superuser` and gets BYPASSRLS. `test/role.test.ts` fails if that ever changes.
- Its password is set with `npm run db:role-password` (dev) and `npm run db:role-password:production` (step-06), so it never appears in a chat or a committed file.

## Hyperdrive

- Config `learn-mcp-step-06`, ID in `cloudflare.config.ts`, in front of the `step-06` branch's direct (not `-pooler`) address, created with `npm run hyperdrive:create`.
- **Query caching is off.** A cache matches a query by its text and values and can't see which company `set_config` chose, so it could hand one company another's cached rows (book 19.9).
- **What pooling changes:** a Worker can't keep connections between requests, so in step 5 every tool call opened a new, slow connection to Neon. Hyperdrive keeps a few connections open near the database and lends one to each request, so calls are faster and many at once don't run Neon out of connections.
- Time limits (book 19.17): 10 seconds to connect (a sleeping branch waking up, or a fresh connection from Pakistan in the tests), 3 seconds per query, 15 seconds to wait for the order-number lock. Failures become short messages with no rows, SQL or connection details.

## The tools

| Tool | Kind | Notes |
| --- | --- | --- |
| `describe_schema`, `answer_business_question`, `compare_designs` | read | from step 5 |
| `list_orders` | read | newest first, filters, pages of at most 50, cursor paging |
| `get_sales_summary` | read | totals by month, product or customer, plus a grand total |
| `create_order` | write | one transaction, today's list price copied into `unit_price`, an advisory lock so orders placed together get their own numbers |

## Row-level security (migration 006)

- All five sales tables: `ENABLE` and `FORCE ROW LEVEL SECURITY`, and one policy `tenant_isolation` for all commands and all roles: `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`.
- With no company set, `current_setting` gives null (or `''` after a transaction cleared it), so a query sees nothing: it fails closed.
- Every tool goes through `forTenant(env, caller.orgId, work)` in `src/db.ts`: `BEGIN`, `set_config('app.tenant_id', $1, true)`, the queries, `COMMIT`. `true` means this transaction only, so a pooled connection never keeps the last company. The company comes only from the verified token.
- `scripts/seed-lib.ts` sets the company the same way (read as the demo company, write as yours), because FORCE applies the policies to the owner too. A later migration that writes company rows must do the same.

### The side doors (book 19.10)

| Side door | How step 6 closes it |
| --- | --- |
| Keys and unique checks | `org_id` is part of every key (step 5) |
| Errors and counts | "not found" is word for word the same for another company's row and a row that doesn't exist (tested); counts run inside `forTenant` |
| Roles and functions that skip the policies | `stockroom_app` is NOBYPASSRLS, can run no SECURITY DEFINER function and read no view that isn't `security_invoker`; neither role may TRUNCATE (all tested) |
| Exports and backups | step 6 has no export |
| The SQL itself | fixed SQL in code, every value a `$` parameter, the model never sends SQL |
| Logs and traces | logs hold the company id and a Postgres error code only, never rows, SQL or connection strings |
| Timing | accepted at Stockroom's size, not tested |

## The data matrix (`test/data-matrix.test.ts`)

Companies A and B both get the sample data; B also gets marked rows ("Only-In-B") that A must never see. Acting as A: the guards are in place; every table shows only A's rows, and nothing with no company set; every write of a B row is refused; 100 alternating A/B transactions on one connection never mix and leave no company behind; no tool answer contains anything of B's; B's customer or product gets the same "not found" as one that doesn't exist.

### Which check catches which planted bug

Each bug is planted inside a test, checked, and removed again, so `npm test` shows it every run.

| Planted bug | Caught by | Why |
| --- | --- | --- |
| 1. A policy with `WITH CHECK (true)` | the matrix's write check | A can now write a row for B |
| (control) a policy with no `WITH CHECK` at all | nothing, correctly | Postgres then checks new rows with `USING`, so it doesn't leak |
| 2. A tool query run outside `forTenant` | the matrix's tool-read check | no company is set, so the tool sees none of A's own rows |
| 3. A query with no `org_id` in its `WHERE` | **not** the matrix; only the query check | row-level security still hides B's rows, so every answer looks right. The query check runs each query as a role that skips row-level security (the test branch's owner) and compares, and also searches every query's text for `org_id = $1` |

Lesson: two guards make the data safe, but each guard needs its own test, or one can break without anything failing.

## Run it

```
npm run db:migrate            # step-06-dev
npm run db:role-password      # writes HYPERDRIVE_LOCAL_URL into .dev.vars
npm test                      # wipes and rebuilds the test branch
npm run dev
```

## Practice

My answers: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 A, 11 A, 12 D, 13 D, 14 B, 15 C. Score 14/15. Missed Q10 (answer B): two different messages ("not found" vs "no access") tell an attacker that another company's order exists, so both cases must return the same "not found" (book 19.10).

## Reflection

- What I learned: how to make an app ready for production by ensuring row-level security, and how to serve more users by reusing connections with Hyperdrive (pooling, with the cache off).
- What was hard and how I got past it: keeping row-level security complete, because there are other side doors where data can still leak, like logs.
- What I will learn next on my own: more features, like multi-tenancy for many companies in one shared database.
