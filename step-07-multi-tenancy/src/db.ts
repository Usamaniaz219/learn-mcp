// The Worker's connection to Neon Postgres, the business database.
//
// From step 6 the Worker reaches Neon through Hyperdrive, Cloudflare's
// connection pool, as the stockroom_app role (db/migrations/005). Hyperdrive
// keeps a few real connections to Neon open and lends one to each request, so
// "opening" a Client here is quick and cheap, and many requests at once don't
// run Neon out of connections (book 19.17 and field guide F3).
//
// A Worker must still not keep a Client between requests: every request opens
// its own, uses it, and closes it, which hands the connection back to the pool.
import { Client } from "pg";
import { databaseFor } from "./router";
import type { TenantContext } from "./tenant";
import type { DatabaseName } from "./tenant-databases";

// Time limits from book 19.17: connecting gets 10 seconds, which covers a Neon
// branch waking up from idle, and the tests, where local Hyperdrive opens a
// brand-new TLS connection to Neon every time (3 to 5 seconds from Pakistan);
// deployed Hyperdrive reuses warm connections and needs far less. Each query
// gets 3 seconds.
const CONNECT_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 3_000;

// The tenant databases' bindings from Env, plus one setting only the tests give
// (vitest.config.ts): a longer query limit, because from Pakistan through
// local Hyperdrive a query now and then takes over 3 seconds. The deployed
// Worker has no such binding, so it always uses the 3 seconds above.
export type DbEnv = Pick<Env, DatabaseName> & { TEST_QUERY_TIMEOUT_MS?: string };

// Runs `work` with a fresh connection to the named database, and always closes the connection
// afterwards, even if `work` throws.
export async function withDb<T>(env: DbEnv, database: DatabaseName, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({
    connectionString: env[database].connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: Number(env.TEST_QUERY_TIMEOUT_MS) || QUERY_TIMEOUT_MS,
  });

  // If the connection drops (a restart, a network blip), pg emits an "error"
  // event. Without a listener that event is an unhandled error that crashes
  // the request; with one, the query that was running fails with a normal,
  // catchable error instead. Only the message is logged, never rows or SQL.
  db.on("error", (err) => console.error("Postgres connection error:", err.message));

  await db.connect();
  try {
    return await work(db);
  } finally {
    // Closing can fail if the connection already dropped; there is nothing
    // left to clean up then, so that error is logged, not thrown.
    await db.end().catch((err: Error) => console.error("Postgres close error:", err.message));
  }
}

// A database failure, told in words that are safe to show the model: no rows,
// no SQL and no connection details, only what happened and what to do next
// (book 19.17 and 19.10).
export class DatabaseError extends Error {}

// A mistake the caller can fix (an unknown customer, for example). Thrown
// inside forTenant, it still rolls the transaction back, but its message
// reaches the model unchanged.
export class UserFacingError extends Error {}

// THE way every tool reaches the business data (book lesson 19.9):
//
//   BEGIN
//   select set_config('app.tenant_id', <company>, true)   -- true = this transaction only
//   ...the tool's queries...
//   COMMIT   (or ROLLBACK if anything throws)
//
// Row-level security (migration 006) then shows and accepts only that
// company's rows. Because the setting is for this transaction only, COMMIT
// clears it, so a pooled connection that Hyperdrive lends to the next request
// never still carries this company. A query run any other way sees no rows.
//
// It takes the request's tenant context (src/tenant.ts), whose company comes
// from the verified token, never from a tool's input or the model. The company
// is sent as the parameter $1, never glued into SQL.
//
// The tenant router (src/router.ts) picks the database: the shared one, or the
// company's own. Everything after that is the same for both, including the
// row-level security: if the router ever opened the wrong database, the
// policies there would still show none of another company's rows.
export async function forTenant<T>(
  env: DbEnv,
  tenant: Pick<TenantContext, "orgId" | "tier" | "database">,
  work: (db: Client) => Promise<T>,
): Promise<T> {
  const { orgId } = tenant;
  if (!orgId) throw new Error("forTenant needs the company from the verified token.");
  const database = databaseFor(tenant);
  try {
    return await withDb(env, database, async (db) => {
      await db.query("begin");
      try {
        await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
        const result = await work(db);
        await db.query("commit");
        return result;
      } catch (err) {
        await db.query("rollback").catch(() => {});
        throw err;
      }
    });
  } catch (err) {
    if (err instanceof UserFacingError) throw err;
    // Log only what kind of failure it was: never rows, SQL or the connection
    // string. Postgres error codes (like 23505) say enough to investigate.
    const code = (err as { code?: string }).code;
    console.error("database call failed", { org: orgId, database, code: code ?? "none" });
    const message = String((err as Error).message ?? "");
    if (/timeout|timed out|ECONNREFUSED|ETIMEDOUT/i.test(message)) {
      throw new DatabaseError(
        "The sales database didn't answer in time. It may be waking up. Try again in a few seconds.",
      );
    }
    throw new DatabaseError("The sales database couldn't complete this request. Nothing was changed. Try again in a few seconds.");
  }
}
