// npm run embed -- <company-id> <policy-folder>            -> DATABASE_URL (dev branch)
// npm run embed -- <company-id> <policy-folder> SOME_VAR   -> the database in SOME_VAR
//
// For one company: splits the documents in policies/<policy-folder>/ into one
// passage per rule, turns each rule and each product description into 1,024
// numbers, and saves them. Run it again after changing a policy file: the new
// version replaces the old one.
//
// It runs on your computer and calls bge-m3 on Workers AI, so it needs
// WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in the git-ignored .dev.vars.
// The token is NOT called CLOUDFLARE_API_TOKEN on purpose: cf would pick up
// that name and use this small token for deploys too.
//
// EMBEDDINGS=test uses the test embedder instead: no network and no token.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { testEmbedder } from "../src/embed.ts";
import { embedCompany, readPolicies, remoteEmbedder } from "./embed-lib.ts";

const POLICIES = join(dirname(fileURLToPath(import.meta.url)), "..", "policies");
const folders = readdirSync(POLICIES);

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const [orgId, folder, varName = "DATABASE_URL"] = process.argv.slice(2);
if (!orgId || !folder) stop("Usage: npm run embed -- <company-id> <policy-folder> [ENV_VAR]");
if (!folders.includes(folder) || !existsSync(join(POLICIES, folder))) stop(`No folder policies/${folder}. Use one of: ${folders.join(", ")}.`);
const url = process.env[varName];
if (!url) stop(`${varName} is not set. Add it to .dev.vars (see .dev.vars.example).`);

const { EMBEDDINGS, WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN } = process.env;
if (EMBEDDINGS !== "test" && !(WORKERS_AI_ACCOUNT_ID && WORKERS_AI_API_TOKEN)) {
  stop("Add WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN to .dev.vars first (see .dev.vars.example).");
}
const embedder = EMBEDDINGS === "test" ? testEmbedder : remoteEmbedder(WORKERS_AI_ACCOUNT_ID!, WORKERS_AI_API_TOKEN!);

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("Postgres connection error:", err.message));
try {
  await db.connect();
  console.log(`Embedding company ${orgId} in ${varName} (${new URL(url).hostname.split(".")[0]}) with ${embedder.model}`);
  const done = await embedCompany(db, orgId, await readPolicies(join(POLICIES, folder)), embedder);
  console.log(`Saved ${done.documents} documents (${done.passages} rules) and the numbers for ${done.products} products.`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
