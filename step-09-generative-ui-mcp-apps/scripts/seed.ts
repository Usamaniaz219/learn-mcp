// npm run db:seed -- <your-company-id>            -> into DATABASE_URL (dev branch)
// npm run db:seed -- <your-company-id> SOME_VAR   -> into the database in SOME_VAR
//
// Copies the demo company's sample sales into your own company, so your
// signed-in account sees data. Your company id is the "org" in your sign-in
// token (Better Auth's organization id); NOTES.md shows how to find it.
import pg from "pg";
import { seedCompany } from "./seed-lib.ts";

const [orgId, varName = "DATABASE_URL"] = process.argv.slice(2);
const url = process.env[varName];
if (!orgId || !url) {
  console.error("Usage: npm run db:seed -- <your-company-id> [ENV_VAR]   (the URL must be in .dev.vars)");
  process.exit(1);
}

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("Postgres connection error:", err.message));
await db.connect();
try {
  console.log(`Seeding company ${orgId} in ${varName} (${new URL(url).hostname.split(".")[0]})`);
  const copied = await seedCompany(db, orgId);
  for (const [table, n] of Object.entries(copied)) console.log(`  ${table}: ${n} row(s)`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
