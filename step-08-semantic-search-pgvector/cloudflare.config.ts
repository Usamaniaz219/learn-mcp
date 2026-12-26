import { existsSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";

// Typed config for the Cloudflare CLI (cf). It replaces wrangler.jsonc.
// No secrets go in this file: it is committed. Local secrets live in the
// git-ignored .dev.vars (see .dev.vars.example), deployed ones are Worker
// secrets set with `npx cf workers secrets update`.
// This Worker's public address, used by Better Auth as its own URL and for
// the /mcp audience in tokens. Not a secret. `npm run dev` serves on 5173.
const DEPLOYED_URL = "https://learn-mcp-step-08.usama-niaz-mcp-219.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// The Hyperdrive config in front of the step-08 Neon branch, created with
// `npm run hyperdrive:create` (scripts/hyperdrive-create.ts). Its ID
// isn't a secret: the password lives inside Hyperdrive, not here.
const HYPERDRIVE_ID = "93242d1ed357476c8b079c4f07b99667";

// The large retailer's own Hyperdrive config, in front of the step-08 branch
// of its own Neon project.
const HYPERDRIVE_RETAILER_ID = "441c470f28cb4f7f98687e0d6f66b16f";

// `npm run dev` has no Hyperdrive in between: it connects straight to the
// dev branch as stockroom_app. That connection string holds a password, so it
// is read from the git-ignored .dev.vars (HYPERDRIVE_LOCAL_URL, written by
// `npm run db:role-password`), never written in this committed file.
if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");

// A function of the mode: "production" when deploying, "development" for
// `npm run dev`, "test" for the tests.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each bootcamp step deploys as its own Worker, so earlier steps stay
		// live while later steps are graded.
		name: "learn-mcp-step-08",
		// Today's date in UTC when the step was created. From 2026-08-04 on,
		// Node.js compatibility is on by default, so no nodejs_compat flag.
		compatibilityDate: "2026-12-26",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// D1 database "learn-mcp-step-08-auth": Better Auth's sign-in data
			// (users, sessions, companies, members, signing keys). Only auth data
			// lives here; the sales data is in Neon. The code reaches it as env.AUTH_DB.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-08-auth",
				id: "9a772b80-8823-4d83-ba04-6d837f6ccf10",
			}),
			// Workers KV namespace "learn-mcp-step-08-settings": quick copies of the
			// companies' settings (src/settings.ts). The real copy is in Neon.
			// Every key starts with the company. The id is not a secret.
			SETTINGS_CACHE: bindings.kv({
				id: "474dae0660ad419fa88a1a6880d2ef5b",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "production" ? DEPLOYED_URL : LOCAL_URL),
			// Set locally in .dev.vars and, when deployed, as a Worker secret.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon Postgres, the business database with the sales data, reached
			// through Hyperdrive's pool as the stockroom_app role (migration 005).
			// The code reads env.HYPERDRIVE.connectionString. Query caching is off
			// in the Hyperdrive config. Tests point it at the test branch
			// (see vitest.config.ts).
			HYPERDRIVE: bindings.hyperdrive({
				id: HYPERDRIVE_ID,
				dev: { connectionString: process.env.HYPERDRIVE_LOCAL_URL },
			}),
			// A dedicated database for one enterprise company. The names here must
			// match src/tenant-databases.ts, and the tenants table says which
			// company uses which. `npm run dev` has no copy of this database, so
			// there it points at the same dev branch: use made-up companies only.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({
				id: HYPERDRIVE_RETAILER_ID,
				dev: { connectionString: process.env.HYPERDRIVE_LOCAL_URL },
			}),
			// Workers AI, for turning text into numbers with bge-m3 (src/embed.ts).
			// No key needed: the Worker is allowed in by this binding. There is no
			// local copy of the model, so `npm run dev` calls the real one.
			AI: bindings.ai({ dev: { remote: true } }),
			// Which embedder src/embed.ts uses. Only the tests get the test one.
			EMBEDDINGS: bindings.text(mode === "test" ? "test" : "workers-ai"),
		},
	},
}));
