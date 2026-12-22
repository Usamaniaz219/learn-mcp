// npm run hyperdrive:create
//
// Creates this step's Hyperdrive config from hyperdrive.json (written by
// `npm run db:role-password:production`), then deletes the file, because it
// holds the stockroom_app password. Copy the "id" it prints into
// HYPERDRIVE_ID in cloudflare.config.ts.
//
// Why a script and not `npx cf hyperdrive create --body (Get-Content ...)`:
// Windows PowerShell mangles the double quotes inside JSON when it passes them
// to a program. Here Node hands the JSON to cf as one argument, untouched.
// You run it in your own terminal, signed in to Cloudflare as yourself.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const FILE = "hyperdrive.json";
if (!existsSync(FILE)) {
  console.error(`${FILE} not found. Run \`npm run db:role-password:production\` first.`);
  process.exit(1);
}
const body = readFileSync(FILE, "utf8");
if (JSON.parse(body).caching?.disabled !== true) {
  console.error(`${FILE} must turn query caching off ("caching": { "disabled": true }).`);
  process.exit(1);
}

// The cf CLI installed in this step's node_modules, run with this same Node.
const require = createRequire(import.meta.url);
const cfBin = join(dirname(require.resolve("cf/package.json")), "bin", "cf");

try {
  execFileSync(process.execPath, [cfBin, "hyperdrive", "create", "--body", body], { stdio: "inherit" });
} catch {
  console.error(`Creating the Hyperdrive config failed (see above). ${FILE} was kept so you can try again.`);
  process.exit(1);
}
rmSync(FILE);
console.log(`Deleted ${FILE}. Copy the "id" above into HYPERDRIVE_ID in cloudflare.config.ts (or paste it to Claude).`);
