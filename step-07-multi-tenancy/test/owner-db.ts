// A connection to the test database as its OWNER, for the tests only: to put
// sample data in place and to check the tools' answers another way.
//
// The tables force row-level security (migration 006), so the owner sees only
// the company it sets, like everyone else, UNLESS its role skips the policies:
// a superuser (the local Postgres) or a role with BYPASSRLS (a Neon owner made
// in the console). It goes through a local Hyperdrive binding, like the
// Worker, because workerd can't open Neon's TLS connection itself.
// The query check in data-matrix.test.ts needs exactly such
// a role, and checks that it really is one.
import { env } from "cloudflare:workers";
import { Client } from "pg";

export const asOwner = <T>(work: (db: Client) => Promise<T>) => ownerOf(env.TEST_OWNER_HYPERDRIVE, work);
// The same, in the enterprise company's own test database.
export const asRetailerOwner = <T>(work: (db: Client) => Promise<T>) => ownerOf(env.TEST_RETAILER_OWNER_HYPERDRIVE, work);

async function ownerOf<T>(database: Hyperdrive, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: database.connectionString });
  db.on("error", (err) => console.error("Postgres connection error:", err.message));
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end().catch(() => {});
  }
}
