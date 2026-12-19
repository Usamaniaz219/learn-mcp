// The migration runner, used by `npm run db:migrate` (scripts/migrate.ts)
// and by the tests (test/global-setup.ts).
//
// It applies the numbered .sql files in db/migrations/ in order, and records
// each one in the schema_migrations table, so a file never runs twice and
// every database (dev, test, step-05) ends up built by the same steps.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";

// 001_flat_sales.sql, 002_first_normal_form.sql, ...
const MIGRATION_FILE = /^(\d{3})_[a-z0-9_]+\.sql$/;

export async function listMigrations(dir: string): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => MIGRATION_FILE.test(f)).sort();
  // Two files with the same number would run in an unclear order.
  const numbers = files.map((f) => f.slice(0, 3));
  const duplicate = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (duplicate) throw new Error(`Two migrations share the number ${duplicate}. Renumber one of them.`);
  return files;
}

// Applies every migration that hasn't run yet. Returns the names it applied.
export async function migrate(db: pg.Client, dir: string, log: (line: string) => void = () => {}) {
  // The record of what has run. name is the PRIMARY KEY: one row per file,
  // and the database refuses a second row with the same name.
  await db.query(`
    create table if not exists public.schema_migrations (
      name       text        primary key,
      applied_at timestamptz not null default now()
    )`);

  const { rows } = await db.query<{ name: string }>("select name from public.schema_migrations");
  const done = new Set(rows.map((r) => r.name));
  const applied: string[] = [];

  for (const file of await listMigrations(dir)) {
    if (done.has(file)) continue;
    const sql = await readFile(join(dir, file), "utf8");
    // Each file runs in a transaction with its record: either the whole file
    // and its row in schema_migrations are saved, or neither is.
    await db.query("begin");
    try {
      await db.query(sql);
      await db.query("insert into public.schema_migrations (name) values ($1)", [file]);
      await db.query("commit");
    } catch (err) {
      await db.query("rollback");
      throw new Error(`Migration ${file} failed, and nothing from it was saved: ${(err as Error).message}`);
    }
    applied.push(file);
    log(`applied ${file}`);
  }
  return applied;
}
