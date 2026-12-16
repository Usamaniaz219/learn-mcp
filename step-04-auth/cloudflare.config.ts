import { bindings, defineConfig } from "cf/config";

// Typed config for the Cloudflare CLI (cf). It replaces wrangler.jsonc.
// No secrets go in this file: it is committed. Local secrets live in the
// git-ignored .dev.vars (see .dev.vars.example), deployed ones are Worker
// secrets set with `npx cf workers secrets update`.
// This Worker's public address, used by Better Auth as its own URL and for
// the /mcp audience in tokens. Not a secret. `npm run dev` serves on 5173.
const DEPLOYED_URL = "https://learn-mcp-step-04.usama-niaz-mcp-219.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// A function of the mode: "production" when deploying, "development" for
// `npm run dev`, "test" for the tests.
export default defineConfig(({ mode }) => ({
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
			// D1 database "learn-mcp-step-04-auth": Better Auth's sign-in data
			// (users, sessions, companies, members, signing keys). Only auth data
			// lives here; notes stay in KV. The code reaches it as env.AUTH_DB.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-04-auth",
				id: "d080f190-f16c-4349-b96b-55995565c81e",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "production" ? DEPLOYED_URL : LOCAL_URL),
			// Set locally in .dev.vars and, when deployed, as a Worker secret.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
