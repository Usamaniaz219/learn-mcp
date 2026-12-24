// THE LIST OF TENANT DATABASES: every Neon database that holds companies' sales.
//
// Two readers share this one list, so they can't disagree:
//   - src/router.ts, which only ever opens a database named here
//   - scripts/migrate-all.ts (`npm run db:migrate:all`), which updates them all
//
// To add a dedicated database for another big customer, add an entry here and
// a Hyperdrive binding with the same name in cloudflare.config.ts.
//
// No passwords: `ownerUrlVar` is only the NAME of the line in the git-ignored
// .dev.vars that holds the owner's connection string while you run migrations.
export const TENANT_DATABASES = {
  // The shared database: most companies, kept apart by row-level security.
  HYPERDRIVE: { tier: "shared", ownerUrlVar: "PRODUCTION_DATABASE_URL" },
  // The large retailer's own Neon project.
  HYPERDRIVE_RETAILER: { tier: "enterprise", ownerUrlVar: "RETAILER_DATABASE_URL" },
} as const;

// The binding names, used as the databases' names everywhere.
export type DatabaseName = keyof typeof TENANT_DATABASES;
export type Tier = (typeof TENANT_DATABASES)[DatabaseName]["tier"];
