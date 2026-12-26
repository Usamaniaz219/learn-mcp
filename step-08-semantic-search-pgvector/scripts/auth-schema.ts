// Used only by Better Auth's CLI to work out which tables our plugins need:
//   npx auth generate --config scripts/auth-schema.ts --output migrations/0001_better_auth.sql
// The CLI runs in Node, not in a Worker, so it gets an empty in-memory SQLite
// database (Node's built-in node:sqlite) instead of D1, and placeholder values
// that are not secrets. Nothing here is deployed.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth";

export const auth = createAuth({
  AUTH_DB: new DatabaseSync(":memory:") as never,
  BETTER_AUTH_SECRET: "schema-generation-only-not-a-secret",
  BETTER_AUTH_URL: "http://localhost:5173",
});
