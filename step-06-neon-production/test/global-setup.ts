// Runs ONCE, in Node, before any test: rebuilds the test database from zero.
//
// The tests use a real Postgres (the Neon "test" branch, TEST_DATABASE_URL in
// .dev.vars), not a mock, because a mock can't catch a wrong SQL statement.
// Every run wipes that branch and applies all migrations again, so the tests
// always start from the same, known database.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migrate } from "../scripts/migrate-lib";

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL!;
  const db = new pg.Client({ connectionString: url });
  db.on("error", (err) => console.error("Postgres connection error:", err.message));
  await db.connect();
  try {
    // Wipe: drop everything the migrations create, then start again.
    await db.query("drop schema if exists staging cascade");
    await db.query("drop schema if exists public cascade");
    await db.query("create schema public");
    await migrate(db, join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations"));
    // Migration 005 created stockroom_app; give it this run's throwaway
    // password (made in vitest.config.ts) so the Worker can connect as it.
    await db.query(`alter role stockroom_app password ${db.escapeLiteral(process.env.TEST_APP_PASSWORD!)}`);
  } finally {
    await db.end();
  }
}
