// npm run db:migrate:all
//
// Applies the same numbered migrations (db/migrations/) to EVERY tenant
// database in src/tenant-databases.ts, so no company's database falls behind.
//
// Before it changes anything it checks that it has a connection string for
// every database, and that no two are the same one. Then it goes one by one.
// If one fails it stops there; run it again after fixing the problem, because
// files that already ran are skipped.
//
// Runs on your computer. The owner connection strings come from the
// git-ignored .dev.vars: add them only while you need them, then delete them.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { TENANT_DATABASES } from "../src/tenant-databases.ts";
import { databasePlan, migrate } from "./migrate-lib.ts";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");

try {
  const plan = databasePlan(TENANT_DATABASES, process.env);
  for (const { name, tier, url, host } of plan) {
    console.log(`\n${name} (${tier}, ${host})`);
    const db = new pg.Client({ connectionString: url });
    db.on("error", (err) => console.error("Postgres connection error:", err.message));
    try {
      await db.connect();
      const applied = await migrate(db, DIR, (line) => console.log(`  ${line}`));
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.schema_migrations");
      console.log(applied.length ? `  Done: ${applied.length} applied, ${rows[0]!.n} in total.` : `  Already up to date (${rows[0]!.n} in total).`);
    } catch (err) {
      throw new Error(`${name} failed, so the databases after it were not touched. ${(err as Error).message}`);
    } finally {
      await db.end().catch(() => {});
    }
  }
  console.log(`\nAll ${plan.length} tenant databases have the same migrations.`);
} catch (err) {
  console.error(`\n${(err as Error).message}`);
  process.exitCode = 1;
}
