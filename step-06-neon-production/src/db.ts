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

// Time limits from book 19.17: connecting gets 5 seconds, which covers a Neon
// branch waking up from idle; each query gets 3 seconds.
const CONNECT_TIMEOUT_MS = 5_000;
const QUERY_TIMEOUT_MS = 3_000;

// Runs `work` with a fresh connection, and always closes the connection
// afterwards, even if `work` throws.
export async function withDb<T>(env: Pick<Env, "HYPERDRIVE">, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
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

// Runs `work` inside ONE transaction: BEGIN, the work, then COMMIT. If `work`
// throws, ROLLBACK undoes everything it did, so a write never half-succeeds
// (an order saved without its lines, for example).
// Step 6's row-level security will turn this into forTenant, which also sets
// the company for the transaction.
export async function withTransaction<T>(env: Pick<Env, "HYPERDRIVE">, work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env, async (db) => {
    await db.query("begin");
    try {
      const result = await work(db);
      await db.query("commit");
      return result;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  });
}
