import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd). `config: true`
// reads the same cloudflare.config.ts that `npm run dev` and `npm run deploy` use.
export default defineConfig(async () => {
  // The SQL files in migrations/, read here in Node and handed to the tests,
  // which apply them to each test file's own empty, local D1 database.
  const migrations = await readD1Migrations("./migrations");

  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            // A throwaway value used only inside tests. The real secrets are
            // in .dev.vars (local) and Worker secrets (deployed).
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The first requests load the whole Worker (now including Better Auth)
      // into the local runtime, which can take several seconds on Windows.
      // Vitest's default of 5 seconds per test is too tight for that start-up.
      testTimeout: 20_000,
    },
  };
});
