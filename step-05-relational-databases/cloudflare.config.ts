import { bindings, defineConfig } from "cf/config";

// Typed config for the Cloudflare CLI (cf). It replaces wrangler.jsonc.
// No secrets go in this file: it is committed. Local secrets live in the
// git-ignored .dev.vars (see .dev.vars.example), deployed ones are Worker
// secrets set with `npx cf workers secrets update`.
// This Worker's public address, used by Better Auth as its own URL and for
// the /mcp audience in tokens. Not a secret. `npm run dev` serves on 5173.
const DEPLOYED_URL = "https://learn-mcp-step-05.usama-niaz-mcp-219.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// A function of the mode: "production" when deploying, "development" for
// `npm run dev`, "test" for the tests.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each bootcamp step deploys as its own Worker, so earlier steps stay
		// live while later steps are graded.
		name: "learn-mcp-step-05",
		// Today's date in UTC when the step was created. From 2026-08-04 on,
		// Node.js compatibility is on by default, so no nodejs_compat flag.
		compatibilityDate: "2026-12-19",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// D1 database "learn-mcp-step-05-auth": Better Auth's sign-in data
			// (users, sessions, companies, members, signing keys). Only auth data
			// lives here; the sales data is in Neon. The code reaches it as env.AUTH_DB.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-05-auth",
				id: "5dd64eb6-4299-4c89-80de-6624103320f2",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "production" ? DEPLOYED_URL : LOCAL_URL),
			// Set locally in .dev.vars and, when deployed, as a Worker secret.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon Postgres connection string (it holds a password): the business
			// database with the sales data. Locally it is the dev branch, from
			// .dev.vars; deployed, a Worker secret pointing at the step-05 branch.
			// Tests replace it with TEST_DATABASE_URL (see vitest.config.ts).
			DATABASE_URL: bindings.secret(),
		},
	},
}));
