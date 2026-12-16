import { bindings, defineConfig } from "cf/config";

// Typed config for the Cloudflare CLI (cf). It replaces wrangler.jsonc.
// No secrets go in this file: it is committed. Local secrets live in the
// git-ignored .dev.vars (see .dev.vars.example), deployed ones are Worker
// secrets set with `npx cf workers secrets update`.
export default defineConfig({
	worker: {
		// Each bootcamp step deploys as its own Worker, so earlier steps stay
		// live while later steps are graded.
		name: "learn-mcp-step-04",
		// Today's date in UTC when the step was created. From 2026-08-04 on,
		// Node.js compatibility is on by default, so no nodejs_compat flag.
		compatibilityDate: "2026-12-15",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// Workers KV namespace "learn-mcp-step-04-notes", where the notes
			// live. The code reaches it as env.NOTES. The id is not a secret.
			NOTES: bindings.kv({
				id: "4f95601df769478b915e0837ca6c8771",
			}),
		},
	},
});
