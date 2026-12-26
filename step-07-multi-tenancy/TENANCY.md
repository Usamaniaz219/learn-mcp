# Tenancy: how this server keeps companies apart

A **tenant** is one customer company. This server serves many tenants from one deployment. This file records how their data is kept apart, why we chose it, and every place in the code where a company's data is touched.

**Status (25 Dec 2026):** the decision is made, and section 5 is built and tested: the tenant context, the companies list, the router and one migration command for every database. The settings, member and invitation tools in section 6 are built too. Section 7 is filled in when the cross-tenant tests have run.

## 1. The decision

| Kind of customer | Tier | Where the data lives |
| --- | --- | --- |
| Most companies (small distributors) | `shared` | Shared tables in one Neon database. Every row has an `org_id`, and row-level security shows each company only its own rows. |
| A company whose contract demands its own database (Stockroom's large retailer) | `enterprise` | Its own Neon project, holding one database, reached through its own Hyperdrive config. |

Both tiers run the **same code and the same numbered migrations**. No tool knows which tier it is using.

**When does a company move to `enterprise`?** Only for a reason we can write down:

- its contract or a law says its data must be separate, or must stay in one country
- it is so busy that it would slow the other companies down
- it needs its own backup and restore schedule

Everyone else starts, and stays, on `shared`.

## 2. The three models compared

| | Shared tables + row-level security | One schema per company | One database (or Neon project) per company |
| --- | --- | --- | --- |
| **In plain words** | Lockers in one hall | A private room in one building | A separate building |
| **What keeps companies apart** | A policy inside Postgres checks every row | The connection must point at the right schema | The connection must open the right database |
| **If a query forgets its company filter** | Still safe: the policy hides other companies' rows | Reads whichever schema the connection points at | Reads whichever database was opened: only one company is in it |
| **Cost of one more company** | A few rows | A full set of tables | A whole database. On Neon an idle one costs little, but each is one more thing to run |
| **Migrations** | Run once | Run once per company (800 companies = 800 runs) | Run once per database |
| **Noisy neighbours** | Possible: everyone shares the same computing power | Possible: same reason | None between Neon projects: each has its own compute |
| **Backup and restore of one company** | Hard: a restore brings back everyone, so one company's rows must be picked out | Possible with an export of one schema, but point-in-time restore covers the whole database | Easy: restore that project alone |
| **Compliance** | Enough for many customers, but not for "our data must be separate" | Harder to explain to an auditor, because it is still one database | Strongest: separate storage, and a region chosen for that customer |
| **Limits that matter** | One company's heavy queries affect others | Thousands of schemas make Postgres's own catalog large and slow | 100 projects on Neon's Free plan, and 10 Hyperdrive configs on Workers Free |

Plan limits were checked on 24 December 2026: [Neon plans](https://neon.com/docs/introduction/plans), [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/).

## 3. Why this choice

- **Shared tables for most.** A new small company costs a few rows and no setup. One migration updates everyone. The database itself refuses other companies' rows, so one forgotten `WHERE` is not a leak.
- **An own database for `enterprise`.** The retailer's contract asks for separate data. Row-level security is strong, but it can't meet a rule that says "a separate database".
- **Not one schema per company.** It costs as many migration runs as separate databases, but still shares one compute and one backup.
- **Not a database for everyone.** With 200 small shops we would run every migration 201 times. We would also run out of the 10 Hyperdrive configs the free plan allows after about ten companies.

**Where Neon's advice differs.** [Neon's multitenancy guide](https://neon.com/docs/guides/multitenancy) prefers one project per customer where possible, and calls shared tables a reasonable place to start. We start with shared tables because our customers are many and small, and we use Neon's preferred model for the customer who needs it.

**What we accept.**

- On the shared tier, one very busy company can slow the others. Today a 3-second limit on each query contains part of this. Per-company limits are not built in this step.
- Restoring one shared company to an earlier time is manual work.

## 4. Where the company comes from

The company comes **only from the verified token**. The user picks it when they connect, and the token speaks for that one company for its whole life. To work in another company, the user reconnects.

It never comes from a tool's input, a header, the web address, or anything the model writes. No tool accepts an `org_id` or a `user_id`.

On **every request** the server also looks in its own database for three things that can change after the token was made:

| Checked every time | Why |
| --- | --- |
| Is this user still a member? | A removed person is refused on their next call, even if their token has not run out |
| What is their role now? | A demoted admin loses admin tools on their next call |
| What is this company's tier? | The router needs it to pick the database |

These checks never use Workers KV. A KV change can take 60 seconds or more to be seen everywhere ([How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/)), which is fine for a currency setting and not fine for "was this person removed?".

## 5. How a request finds its data

```mermaid
flowchart LR
  T[Verified token: user + company] --> M[Tenant module: still a member? role? tier?]
  M -->|no| X[403, nothing is read]
  M -->|yes| C[Tenant context]
  C --> R[Tenant router]
  R -->|shared| S[(Shared Neon database, row-level security)]
  R -->|enterprise| E[(The company's own Neon database, row-level security)]
```

1. **Tenant context (prompt 3).** `src/tenant.ts` builds `{ orgId, userId, role, tier }` once per request, plus the database's name, and hands it to every tool. Tools use only the first three. A test fails if a tool's code ever mentions the tier or a database.
2. **`tenants` table (prompt 4, `migrations/0002_tenants.sql`).** Columns: `org_id`, `tier`, and the name of the database binding. A new company gets its row, as `shared`, when it is created. The table itself refuses an enterprise company in the shared database, and a second company in a dedicated one. It lives in the D1 sign-in database, beside the companies and members. The router must read it *before* it knows which Neon database to open, and an enterprise company should not depend on the shared database. It holds no sales data.
3. **Tenant router (prompt 4, `src/router.ts`).** The one place that turns a context into a database connection. It fails closed: a company with no `tenants` row, or with a binding name the server doesn't know, is refused. It is never sent to the shared database as a fallback.
4. **Row-level security on both tiers.** The enterprise database keeps `org_id` and the same policies. If the router ever opened the wrong database, the policies would still show no other company's rows.
5. **Migrations (prompt 4).** `npm run db:migrate:all` applies the same numbered files to every tenant database, so none falls behind. It changes nothing if a connection string is missing, or if two of them point at the same database. The router and this command read one list, `src/tenant-databases.ts`.

**Giving a company its own database.** Stockroom's staff do this by hand:

1. Create the company's Neon project, and add it to `src/tenant-databases.ts` and `cloudflare.config.ts`.
2. Run `npm run db:migrate:all`, then create its Hyperdrive config with its own password.
3. Copy the company's rows into the new database, if it already has some in the shared one. No script does this yet.
4. Change its row: `update tenants set tier = 'enterprise', db_binding = 'HYPERDRIVE_RETAILER' where org_id = '...'`. The next request goes to the new database.

The migrations also put the made-up `demo-company` sample rows in every database, the dedicated one included. They hold no real customer's data, and row-level security hides them.

## 6. Every place that touches company data

### Tools

"Today" describes the code after prompt 5. Every tool receives the tenant context, and refuses any input field it doesn't know, such as `org_id`.

| Tool | Data it touches | Today | Plan |
| --- | --- | --- | --- |
| `describe_schema` | Table design only, no rows | Runs inside `forTenant`, which goes through the router | Same |
| `answer_business_question` | Sales rows | `forTenant` + `org_id` in the query | Same |
| `compare_designs` | The company's sales rows, and the sample spreadsheet | `forTenant` + `org_id` in the query. The spreadsheet is demo data, the same for everyone | Same |
| `list_orders` | Order rows | `forTenant` + `org_id` in the query. The next-page cursor carries the company and user, and is refused for anyone else | Same |
| `get_sales_summary` | Totals of sales rows | `forTenant` + `org_id` in the query | Same |
| `create_order` | **Writes** orders | `forTenant` + `org_id` in every statement | Same. A row for another company is refused by the policy |
| `list_company_members` (admin) | Names and emails, in D1 | Filter on `organizationId` from the token. D1 has no row-level security, so this filter is the only guard | Cross-tenant tests cover it |
| `list_my_companies` | The user's own memberships, in D1 | Filter on the `userId` from the token. Gives names and roles, never a company ID | Same |
| `get_company_settings`, `update_company_settings` | One row in Neon (`company_settings`), and its copy in KV | `forTenant` + `org_id` in the query. KV key from `tenantKey(ctx, "settings")`. The update is admin only and clears the copy after saving | Same |
| `invite_member`, `remove_member` | Invitations and members, in D1 | Admin only, checked in the tool and again in `src/members.ts`. The company always comes from the context. Removing also cancels the person's open invitations and deletes their connections to this company | Same |

### Resources and prompts

This server has none today: the notes resources and the prompt were removed in step 5. Any added later must be built from the same tenant context, and any URI that names an item must answer the same "not found" for another company's item as for one that doesn't exist.

### Everything else

| Place | Today | Plan |
| --- | --- | --- |
| **Workers KV** | Settings copies only, kept 5 minutes at most. Every key starts with the company: `org:<orgId>:settings`. An enterprise company's settings are copied here too: a currency, a month and one number, never customers or sales. If its contract forbids even that, skip the copy for that tier | Same |
| **D1 sign-in database** | Users, companies, members, tokens and the `tenants` table. No row-level security | Every query filters on the context's company or user |
| **Choosing the company at sign-in** | Built in prompt 3: someone in several companies picks one on `/choose-company` every time they connect. The page lists only their own companies, and membership is checked again whenever a token is made or refreshed | Test it on the deployed server (prompt 8) |
| **Better Auth's own web routes** (`/api/auth/organization/...`) | Closed, except the five our pages use: `list`, `set-active`, `get-invitation`, `accept-invitation` and `reject-invitation`. The rest answer 404, so nobody can go around our tools | Same |
| **Logs** | One line per tool call (`src/tool-log.ts`): company, user, tool, outcome, time, request ID, and which database binding was used. Never the token, the input or the result. On a database failure, also the binding and an error code. Input refused before the tool runs is not logged | Same |
| **Error messages** | "Not found" never says whether another company has the item | Same rule for every new tool |
| **Memory between requests** | None: a new MCP server is built for each request | Same. No company or user is ever kept in a module-level variable |
| **Hyperdrive** | One config per tenant database, query caching off in each, and a different password for each | Same |
| **Scripts on our computer** (migrate, seed) | Run as the database owner. The seed script sets the company first. `db:migrate:all` covers every tenant database | Same |

### Helpers for later steps (built in prompt 3, in `src/tenant.ts`)

| Helper | What it gives | First used |
| --- | --- | --- |
| `tenantKey(ctx, ...parts)` | A KV key that starts with the company | This step |
| `tenantObjectName(ctx)` | A Durable Object name that starts with the company | Step 11 |
| `TenantEnvelope` = `{ orgId, userId, requestId }`, made by `tenantEnvelope(ctx)` | The label on every background message, Workflow run, task and event. The code that handles it checks membership and role again | Step 12 |

## 7. Test results

**25 December 2026: every break-in attempt failed. 32 of 32 cross-tenant tests pass, and all 172 tests in the project.** Run them with `npm test`, or only these with `npx vitest run test/tenancy`.

The suite makes three companies: **small** and **neighbour** on the shared tier, in the same database, and **retailer** on the enterprise tier, in its own database. Each holds secret names, numbers and settings that appear nowhere else. Most attacks run in three directions: small to neighbour, small to retailer, and retailer to small.

| Attack | Result |
| --- | --- |
| Call every tool, using the victim's customer, product, admin email and next-page cursor | Nothing of the victim's in any answer |
| Guess the victim's order number | Nothing found, the same as for a number nobody has |
| Name the victim in a tool's input, the web address, a header or a cookie | Input refused, the rest ignored |
| Read guessed resource and prompt addresses | Refused, the same as for ones that don't exist. The server offers none |
| Read or clear the victim's settings copy in KV | Not reached. Every key starts with its own company |
| Run every fixed query with its `org_id` filter removed | Row-level security still hides every other company's rows |
| Open the wrong company's database (a router mistake) | No rows |
| Pick a company they don't belong to while connecting | Refused |
| Edit the token to name the victim | Refused (401) |
| Use an old token, refresh it or connect again after removal | Refused. Connecting again leads only to their own company |
| After all attacks: compare every company's sales rows with before | Not one row changed |

**Can these tests fail?** Yes. We broke the code on purpose in four ways, two at a time, and the suite failed each time: a KV key without the company, a member list without its company filter, no membership check, and no row-level security on `customers`. A control test also runs the torn queries as a database role that skips row-level security, and there the neighbour's rows do leak.

**What the tests don't cover:** they run on a test copy, not on the deployed server. So we checked that one by hand.

### The deployed server, checked by hand

Done on 25 December 2026, logs read on 26 December. Ali owns a small shop on the shared tier and connects with Claude. Sara owns a retailer on the enterprise tier and connects with ChatGPT.

| Check | Result |
| --- | --- |
| Both create an order | Each company has its own order 1112: Ali's for Omar Siddiqui, Sara's for Mariam Iqbal |
| Ali asks for Sara's order 1113 | Not found (`claude.png`) |
| Sara asks for Ali's data | Nothing of his (`chatgpt.png`, `chatgpt-orders.png`) |
| Each sets a sales threshold | Ali's stays 100,000 and Sara's 5,000,000 |
| Sara invites Ali as a member | He sees her company's orders after reconnecting and choosing it (`claude-member.png`) |
| Ali, as a member there, tries to change the currency | Refused: only an admin can |
| Which database each company used | Ali's company made 10 tool calls and Sara's 23. The logs count 10 on `HYPERDRIVE` and 23 on `HYPERDRIVE_RETAILER`. An opened line shows Sara's company with `HYPERDRIVE_RETAILER` (`logs.png`) |

## 8. Known limits

- **Invitations need a verified email, and this server sends no email.** An invitation works only for a signed-in user whose verified email is the invited one. Nothing here can verify an address by itself, so Stockroom's staff do it by hand: they check with the person in another way (a phone call, for example), then run this, and the person opens the link again. A real product would send a verification email instead.

  ```powershell
  npx cf d1 query d03ab684-a8d7-4085-a117-a660bba3a589 --sql "update user set emailVerified = 1 where email = 'the-address'"
  ```

- **The currency setting is a label.** Sales are recorded in PKR, and the sales tools still say PKR. Changing the setting converts nothing. The start month and the threshold are stored, but no report uses them yet.
- **A settings change can take a few minutes to show everywhere,** because of the KV copy. Membership and roles never use KV.
- **Two admins removing each other at the same moment** could leave a company with no admin. Stockroom's staff would have to repair that by hand.
- **Closing a company** means stopping its sign-ins, then deleting its data in every store: the sales rows (or the whole enterprise database), the settings, its KV keys, and its members and tokens in D1. No tool does this in this step. It is a job for Stockroom's own staff.
