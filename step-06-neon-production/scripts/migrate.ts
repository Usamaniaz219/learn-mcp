// npm run db:migrate        -> applies new migrations to DATABASE_URL (the dev branch)
// npm run db:migrate:test   -> the same, to TEST_DATABASE_URL (the test branch)
//
// Runs in Node on your computer, not in the Worker. The connection strings
// come from the git-ignored .dev.vars (node --env-file), never from a
// committed file.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migrate } from "./migrate-lib.ts";

const varName = process.argv[2] ?? "DATABASE_URL";
const url = process.env[varName];
if (!url) {
  console.error(`${varName} is not set. Add it to .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("Postgres connection error:", err.message));
await db.connect();
try {
  // Says where it is running (never the password), so you can check the branch.
  const host = new URL(url).hostname.split(".")[0];
  console.log(`Migrating ${varName} (${host})`);
  const applied = await migrate(db, join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations"), console.log);
  console.log(applied.length ? `Done: ${applied.length} migration(s) applied.` : "Already up to date.");
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
