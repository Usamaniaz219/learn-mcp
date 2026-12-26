import { randomBytes } from "node:crypto";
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
  // be the dev or step-08 branch.
  if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error("TEST_DATABASE_URL is missing. Add your Neon test branch's connection string to .dev.vars.");
  }
  if (testUrl === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL is the same as DATABASE_URL. The tests wipe their database: use the separate test branch.");
  }

  // The Worker in the tests connects like the deployed one: as stockroom_app,
  // the role with no BYPASSRLS (migration 005), not as the owner. Each run
  // makes a throwaway password for it on the test branch; global-setup.ts sets
  // it after the migrations have created the role.
  const appPassword = randomBytes(24).toString("base64url");
  process.env.TEST_APP_PASSWORD = appPassword;
  const appUrl = new URL(testUrl);
  appUrl.username = "stockroom_app";
  appUrl.password = appPassword;

  // A second, separate database for the enterprise company's tests. It sits on
  // the same Neon test branch under its own name, and global-setup.ts creates it.
  const inRetailerDb = (url: string | URL) => {
    const other = new URL(url);
    other.pathname = "/stockroom_test_retailer";
    return other.toString();
  };
  const retailerOwnerUrl = inRetailerDb(testUrl);
  process.env.TEST_RETAILER_DATABASE_URL = retailerOwnerUrl;

  return {
    plugins: [
      cloudflareTest({
        config: true,
        // Never call Cloudflare from a test: no network, no login, no cost.
        remoteBindings: false,
        miniflare: {
          // Replaces the HYPERDRIVE binding's local connection string from
          // cloudflare.config.ts (the dev branch) with the test branch.
          hyperdrives: {
            HYPERDRIVE: appUrl.toString(),
            HYPERDRIVE_RETAILER: inRetailerDb(appUrl),
            // The test branch as its owner, through the same local Hyperdrive
            // path, because workerd can't open Neon's TLS directly (test/owner-db.ts).
            TEST_OWNER_HYPERDRIVE: testUrl,
            TEST_RETAILER_OWNER_HYPERDRIVE: retailerOwnerUrl,
          },
          bindings: {
            // A longer query limit for the tests only (src/db.ts); the
            // deployed Worker keeps 3 seconds.
            TEST_QUERY_TIMEOUT_MS: "20000",
            // A throwaway value used only inside tests. The real secrets are
            // in .dev.vars (local) and Worker secrets (deployed).
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else",
            TEST_MIGRATIONS: migrations,
            // The test branch as its owner, for setting up and checking data
            // (test/owner-db.ts). The Worker code itself never sees it.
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
      // On a slow evening each trip to Neon can take a second or more instead of a
      // quarter of one, so the limits are generous. They only stop a test that
      // hangs; a normal run never gets near them.
      testTimeout: 180_000,
      hookTimeout: 300_000,
      // One test file at a time. Every file talks to the same Neon test
      // branch from far away; with all twelve at once, connections queue up
      // past the connect limit in src/db.ts and fail. The data
      // matrix's setup (two companies of sample data) also needs the longer
      // hook limit above.
      fileParallelism: false,
      // Hides the one-line-per-tool-call log (src/tool-log.ts), which would
      // bury the results. test/router.test.ts checks those lines itself.
      onConsoleLog: (log) => !log.includes("event: 'tool_call'"),
    },
  };
});
