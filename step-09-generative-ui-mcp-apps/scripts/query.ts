// npm run db:query -- db/queries/update-anomaly.sql
//
// Runs a .sql file against DATABASE_URL (the dev branch) and prints each
// statement with its result, so you can predict a result and then check it.
// Lines starting with -- are printed as notes.
//
// SAFE TO EXPERIMENT: everything runs inside a transaction that is always
// ROLLED BACK at the end, so an UPDATE or DELETE in a query file changes
// nothing in the database. Migrations, not query files, change the schema.
import { readFile } from "node:fs/promises";
import pg from "pg";

const file = process.argv[2];
const url = process.env.DATABASE_URL;
if (!file || !url) {
  console.error("Usage: npm run db:query -- db/queries/<file>.sql   (DATABASE_URL must be in .dev.vars)");
  process.exit(1);
}

// Statements end with ";" at the end of a line. Comments before a statement
// stay with it, so they print as its explanation.
const statements = (await readFile(file, "utf8"))
  .split(/;\s*\n/)
  .map((s) => s.trim())
  .filter((s) => s.split("\n").some((line) => line.trim() && !line.trim().startsWith("--")));

// Show dates as plain dates (2026-07-01), not as timestamps.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("Postgres connection error:", err.message));
await db.connect();
try {
  await db.query("begin");
  for (const [i, sql] of statements.entries()) {
    console.log(`\n── ${i + 1} ──────────────────────────────────────────`);
    console.log(sql + ";");
    // A savepoint per statement: if one fails (on purpose, to show an
    // error), the next ones still run.
    await db.query("savepoint s");
    try {
      const result = await db.query(sql);
      if (result.command === "EXPLAIN") {
        for (const row of result.rows) console.log(row["QUERY PLAN"]);
      } else if (result.command === "SELECT") {
        if (result.rows.length) console.table(result.rows);
        else console.log("(no rows)");
      } else {
        console.log(`${result.command}: ${result.rowCount} row(s)`);
      }
    } catch (err) {
      console.log(`ERROR (refused by the database): ${(err as Error).message}`);
      await db.query("rollback to savepoint s");
    }
  }
} finally {
  await db.query("rollback");
  console.log("\n(Rolled back: nothing in the database was changed.)");
  await db.end();
}
