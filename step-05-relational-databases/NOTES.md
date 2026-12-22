# Step 05: Relational databases and normal forms with Neon

Live MCP URL: https://learn-mcp-step-05.usama-niaz-mcp-219.workers.dev/mcp (deployed in prompt 7)

The step 4 server (sign-in with Better Auth, D1 for auth data only), now with a business database: Stockroom's sales in **Neon Postgres**. The KV notes tools are gone. Stockroom's sales history arrived as one flat spreadsheet; the migrations load it as-is, then take it through 1NF, 2NF and 3NF into five tables owned by a company.

## Neon setup

| Branch | Used for | Where its connection string lives |
| --- | --- | --- |
| `step-05` | the deployed server, graded | Worker secret `DATABASE_URL` |
| `dev` (from step-05) | `npm run dev`, `npm run db:migrate`, trying queries | `.dev.vars` `DATABASE_URL` |
| `test` (from step-05) | `npm test`, wiped and rebuilt on every run | `.dev.vars` `TEST_DATABASE_URL` |

Connection strings hold a password, so they are only in the git-ignored `.dev.vars` and in Worker secrets. Pooling is off: the migration runner needs a direct connection.

## Files

| File | What it does |
| --- | --- |
| `src/db.ts` | `withDb(env, work)`: a new `pg` Client per request, an `error` listener so a dropped connection is logged instead of crashing, always closed afterwards |
| `scripts/migrate.ts`, `scripts/migrate-lib.ts` | `npm run db:migrate`: applies `db/migrations/NNN_*.sql` in order, each in a transaction, recorded in `schema_migrations` (primary key `name`, so a file never runs twice) |
| `scripts/query.ts` | `npm run db:query -- <file>`: runs a query file, prints each result, then rolls everything back |
| `scripts/seed.ts`, `scripts/seed-lib.ts` | `npm run db:seed -- <company-id>`: copies the demo company's data into your own company |
| `db/migrations/001` to `004` | the flat sheet, then 1NF, 2NF, 3NF |
| `db/queries/*.sql` | the three anomalies, and a check after each normal form |
| `test/global-setup.ts` | wipes the test branch and applies every migration before the tests |
| `test/db.test.ts`, `test/normalization.test.ts` | connection, parameters, the normal forms, every constraint, the seed |

## The flat spreadsheet (migration 001)

`staging.flat_sales`: 177 rows, one per order line, 111 orders in 2026 (made-up sample data). The customer's name, email and city and the product's name, category and price are copied onto every row.

| Anomaly | What happened in this sheet | Query |
| --- | --- | --- |
| Update | Bilal Ahmed moved to Lahore in July; only some of his rows were changed, so the sheet gives him two cities | `db/queries/update-anomaly.sql` |
| Insert | A new product (Copper jug) can't be added until someone buys it: every row must be a sale | `db/queries/insert-anomaly.sql` |
| Delete | Cancelling Mariam Iqbal's only order deletes the only record of Mariam | `db/queries/delete-anomaly.sql` |

## Normalizing, one form at a time

### 1NF: one value per cell (migration 002)

- **Rule:** each cell holds one value; no lists, no repeating groups.
- **Broke it:** `product_name` held lists such as "Clay mug, Spice jar set" (orders 1031, 1058, 1087), with no price and one quantity for both products.
- **Fix:** `staging.order_lines_1nf`, one row per product per order, key `(order_no, product_name)`.
- **Assumptions (to confirm with the client):** the missing price is that product's price on other rows up to that day; the quantity 3 is split 2 + 1 in the order listed. A list in a cell loses facts that can't be recovered.

### 2NF: every column depends on the whole key (migration 003)

- **Rule:** in a table with a composite key, every other column needs the whole key.
- **Broke it:** with the key `(order_no, product_name)`, the date and customer columns need only the order; the category needs only the product. Only `quantity` and `unit_price` need both.
- **Fix:** `staging.orders_2nf` (one row per order), `staging.products_2nf` (one row per product), `staging.order_items_2nf` (order, product, quantity, price paid).

### 3NF: no column depends on another non-key column (migration 004)

- **Rule:** every column is a fact about the key, not about another column.
- **Broke it:** in `orders_2nf`, the customer's name and city depend on the customer (email), not the order, so Bilal still had two cities. In `products_2nf`, the category name is a fact about the category.
- **Fix:** `customers` and `categories` get their own tables; `orders` and `products` keep only a pointer.
- **A contradiction normalization exposed:** Bilal's two cities. The database can't decide which is true; Stockroom confirmed Lahore, so his one row says Lahore.

### The copy kept on purpose

`order_items.unit_price` is the price the customer paid on the day; `products.list_price` is today's price. They are different facts. The steel water bottle rose from 1200 to 1500 in October; January's invoices still say 1200.

## The final design

Every table has `org_id` (the company from step 4's sign-in) as part of its primary key, and every foreign key includes `org_id`, so no row can point at another company's row. The sample data belongs to the company `demo-company`.

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : "has lines"
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : holds

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "UNIQUE per company"
    }
    products {
        text org_id PK
        int product_id PK
        int category_id FK
        text name "UNIQUE per company"
        numeric list_price "CHECK > 0, today's price"
    }
    orders {
        text org_id PK
        int order_id PK
        int customer_id FK
        date ordered_at
    }
    order_items {
        text org_id PK
        int order_id PK
        int product_id PK
        int quantity "CHECK > 0"
        numeric unit_price "CHECK > 0, price paid (copy on purpose)"
    }
```

**Constraints:** `NOT NULL` on every column; `CHECK` on quantity and prices (> 0), names (not empty) and email (has an @); `UNIQUE` on email, product name and category name per company; foreign keys with the default rule, so deleting a customer who still has orders is refused.

## The tools (read-only, fixed SQL)

The model never writes SQL. Each tool takes named options only, and runs SQL written and reviewed in `src/sales.ts`, with every value passed as a parameter (`$1`, `$2`, ...). `$1` is always the caller's company, taken from the verified token, so a company only sees its own rows. All three tools are marked `readOnlyHint: true`.

| Tool | Input | What it returns |
| --- | --- | --- |
| `describe_schema` | none | the five tables: columns, types, primary keys, foreign keys, UNIQUE and CHECK rules, read live from Postgres's catalog; no data rows |
| `answer_business_question` | `question` (one of 10), optional `month` (`YYYY-MM`), optional `limit` (1 to 20) | the answer rows: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `repeat_customers`, `inactive_customers`, `slow_products`, `price_changes` |
| `compare_designs` | `comparison`: `revenue_by_city`, `customer_cities` or `total_revenue` | the same question on `staging.flat_sales` and on the normalized tables, plus the flat sheet's anomalies (customers with two cities, cells with several products, lines with no price) |

`staging.flat_sales` is Stockroom's original sample file, kept for `compare_designs`; it has no `org_id`, so every company sees the same sample sheet there.

## Run it

```
npm install
npm test                  # wipes and rebuilds the Neon test branch, then runs every test
npm run db:migrate        # applies new migrations to the dev branch
npm run db:query -- db/queries/3nf.sql
npm run dev
```

## Practice

Practice: 1 C, 2 A, 3 B, 4 B, 5 A, 6 C, 7 C, 8 D, 9 A, 10 C, 11 D, 12 C, 13 B, 14 B, 15 A

Score: 13 of 15. Missed 3 (answer D): changes to project instructions reach new threads, not ones already running, so a running thread must be told in its own message box (book 12.6). Missed 7 (answer B): the Neon password goes in a Worker secret for production; `.dev.vars` stays on my PC for local development and is never uploaded by a normal deploy (book 14.7).

## Reflection

- Learned: how to connect the Neon database, and how to migrate the data.
- Hard: the data is very difficult to organize, like converting it into 2NF and 3NF.
- Next: how to run it reliably in production.
