import { existsSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd). `config: true`
// reads the same cloudflare.config.ts that `npm run dev` and `npm run deploy` use.
export default defineConfig(async () => {
  // The SQL files in migrations/, read here in Node and handed to the tests,
  // which apply them to each test file's own empty, local D1 database.
  const migrations = await readD1Migrations("./migrations");

  // The tests' Postgres: the Neon "test" branch, from the git-ignored .dev.vars.
  // test/global-setup.ts wipes and rebuilds it on every run, so it must never
  // be the dev or step-05 branch.
  if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error("TEST_DATABASE_URL is missing. Add your Neon test branch's connection string to .dev.vars.");
  }
  if (testUrl === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL is the same as DATABASE_URL. The tests wipe their database: use the separate test branch.");
  }

  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            // A throwaway value used only inside tests. The real secrets are
            // in .dev.vars (local) and Worker secrets (deployed).
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else",
            DATABASE_URL: testUrl,
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      // The first requests load the whole Worker (now including Better Auth)
      // into the local runtime, which can take several seconds on Windows.
      // Vitest's default of 5 seconds per test is too tight for that start-up.
      // Neon's test branch may also need a moment to wake from idle.
      testTimeout: 20_000,
      hookTimeout: 30_000,
    },
  };
});
