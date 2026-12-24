// Gives the server's role, stockroom_app, a new strong password on one Neon
// branch, and saves it where it is needed. You run this in your own terminal,
// so the password never goes into a chat or a committed file.
//
//   npm run db:role-password
//     -> the dev branch (DATABASE_URL). Saves HYPERDRIVE_LOCAL_URL in .dev.vars:
//        the dev branch as stockroom_app, which `npm run dev` connects through.
//
//   npm run db:role-password:production
//     -> the step-07 branch (PRODUCTION_DATABASE_URL). Writes hyperdrive.json
//        (git-ignored), the request for `npx cf hyperdrive create`, with
//        caching off. `npm run hyperdrive:create` uses it, then deletes it.
//
//   npm run db:role-password:retailer
//     -> the same, for the enterprise company's own Neon project
//        (RETAILER_DATABASE_URL). Each project has its own stockroom_app role
//        with its own password, so one leaked password opens one database.
//
// Run migration 005 on the branch first (it creates the role).
// Each run makes a NEW password, so run it again if you lose one.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import pg from "pg";

const ROLE = "stockroom_app";
// The deployed databases: which .dev.vars line, and the Hyperdrive config's name.
const DEPLOYED: Record<string, { varName: string; hyperdrive: string }> = {
  production: { varName: "PRODUCTION_DATABASE_URL", hyperdrive: "learn-mcp-step-07" },
  retailer: { varName: "RETAILER_DATABASE_URL", hyperdrive: "learn-mcp-step-07-retailer" },
};
const target = process.argv[2];
const deployed = target ? DEPLOYED[target] : undefined;
if (target && !deployed) {
  console.error(`Unknown database "${target}". Use one of: ${Object.keys(DEPLOYED).join(", ")}.`);
  process.exit(1);
}
const varName = deployed?.varName ?? "DATABASE_URL";

const ownerUrl = process.env[varName];
if (!ownerUrl) {
  console.error(`${varName} is not set. Add it to .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}

// 32 random bytes as base64url: letters, digits, - and _ only, so it is safe
// inside a URL and inside a SQL string literal.
const password = randomBytes(32).toString("base64url");

const db = new pg.Client({ connectionString: ownerUrl });
db.on("error", (err) => console.error("Postgres connection error:", err.message));
await db.connect();
try {
  const { rows } = await db.query("select 1 from pg_roles where rolname = $1", [ROLE]);
  if (rows.length === 0) {
    throw new Error(`Role ${ROLE} doesn't exist on this branch yet. Run the migrations first.`);
  }
  // ALTER ROLE can't take $1 parameters, so the value is quoted with pg's own
  // escapeLiteral. Postgres stores only a SCRAM hash of it.
  await db.query(`alter role ${ROLE} password ${db.escapeLiteral(password)}`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
} finally {
  await db.end();
}

// The same branch and database, but as stockroom_app.
const appUrl = new URL(ownerUrl);
appUrl.username = ROLE;
appUrl.password = password;
const host = appUrl.hostname.split(".")[0];

if (deployed) {
  const request = {
    name: deployed.hyperdrive,
    origin: {
      scheme: "postgres",
      host: appUrl.hostname,
      port: Number(appUrl.port || 5432),
      database: appUrl.pathname.slice(1),
      user: ROLE,
      password,
    },
    // Off: a cache matches a query by its text and values and can't see which
    // company was set, so it could hand one company another's rows (19.9).
    caching: { disabled: true },
  };
  writeFileSync("hyperdrive.json", JSON.stringify(request, null, 2) + "\n");
  console.log(`New password set for ${ROLE} on ${host}. Wrote hyperdrive.json (git-ignored).`);
  console.log("Next: npm run hyperdrive:create");
} else {
  const file = ".dev.vars";
  const line = `HYPERDRIVE_LOCAL_URL=${appUrl.toString()}`;
  const text = readFileSync(file, "utf8");
  const updated = /^HYPERDRIVE_LOCAL_URL=.*$/m.test(text)
    ? text.replace(/^HYPERDRIVE_LOCAL_URL=.*$/m, line)
    : text.replace(/\n*$/, "\n") + line + "\n";
  writeFileSync(file, updated);
  console.log(`New password set for ${ROLE} on ${host}. Saved HYPERDRIVE_LOCAL_URL in .dev.vars.`);
}
