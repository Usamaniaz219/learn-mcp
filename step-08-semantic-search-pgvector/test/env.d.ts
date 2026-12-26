// Bindings that exist only in tests (see vitest.config.ts).
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    // The test branch as its owner (test/owner-db.ts). Tests only.
    TEST_OWNER_HYPERDRIVE: Hyperdrive;
    TEST_RETAILER_OWNER_HYPERDRIVE: Hyperdrive;
  }
}

// `import x from "./file.ts?raw"` gives a file's text (Vite), used by the
// query check in data-matrix.test.ts to read the SQL in the source.
declare module "*?raw" {
  const text: string;
  export default text;
}
