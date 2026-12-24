// Runs ONCE, in Node, before any test: rebuilds the test database from zero.
//
// The tests use a real Postgres (the Neon "test" branch, TEST_DATABASE_URL in
// .dev.vars), not a mock, because a mock can't catch a wrong SQL statement.
// Every run wipes that branch and applies all migrations again, so the tests
// always start from the same, known database. Step 7 does the same to a second
// database on that branch, which plays the enterprise company's own database.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migrate } from "../scripts/migrate-lib";

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");

async function connected(url: string, work: (db: pg.Client) => Promise<void>) {
  const db = new pg.Client({ connectionString: url });
  db.on("error", (err) => console.error("Postgres connection error:", err.message));
  await db.connect();
  try {
    await work(db);
  } finally {
    await db.end();
  }
}

async function rebuild(db: pg.Client) {
  // Wipe: drop everything the migrations create, then start again.
  await db.query("drop schema if exists staging cascade");
  await db.query("drop schema if exists public cascade");
  await db.query("create schema public");
  await migrate(db, MIGRATIONS);
}

export default async function setup() {
  const retailerUrl = process.env.TEST_RETAILER_DATABASE_URL!;
  const retailerDb = new URL(retailerUrl).pathname.slice(1);
  await connected(process.env.TEST_DATABASE_URL!, async (db) => {
    await rebuild(db);
    // Migration 005 created stockroom_app; give it this run's throwaway
    // password (made in vitest.config.ts) so the Worker can connect as it.
    // A role belongs to the whole branch, so this covers both databases.
    await db.query(`alter role stockroom_app password ${db.escapeLiteral(process.env.TEST_APP_PASSWORD!)}`);
    const { rowCount } = await db.query("select 1 from pg_database where datname = $1", [retailerDb]);
    if (!rowCount) await db.query(`create database ${db.escapeIdentifier(retailerDb)}`);
  });
  await connected(retailerUrl, rebuild);
}
