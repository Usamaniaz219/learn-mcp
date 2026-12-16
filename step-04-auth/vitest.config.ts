import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd). `config: true`
// reads the same cloudflare.config.ts that `npm run dev` and `npm run deploy` use.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});
