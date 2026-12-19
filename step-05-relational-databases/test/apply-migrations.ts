// Runs before each test file: creates Better Auth's tables in that file's own
// empty, local D1 database. Already-applied migrations are skipped.
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
