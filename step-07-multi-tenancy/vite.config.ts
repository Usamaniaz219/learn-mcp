import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf builds the Worker with Vite. The Cloudflare plugin (2.x) reads
// cloudflare.config.ts by itself, so no config path is passed here.
export default defineConfig({
  plugins: [cloudflare()],
});
