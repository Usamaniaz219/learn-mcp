// The Worker's connection to Neon Postgres, the business database.
//
// pg (node-postgres) is the driver Neon recommends for Workers; step 6 puts
// Hyperdrive in front of it. A Worker must not keep a connection open between
// requests, so every request opens its own Client, uses it, and closes it.
import { Client } from "pg";

// Runs `work` with a fresh connection, and always closes the connection
// afterwards, even if `work` throws.
export async function withDb<T>(env: Pick<Env, "DATABASE_URL">, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.DATABASE_URL });

  // If Neon drops the connection (a restart, a network blip), pg emits an
  // "error" event. Without a listener that event is an unhandled error that
  // crashes the request; with one it is logged, and the query that was
  // running fails with a normal, catchable error instead.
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
