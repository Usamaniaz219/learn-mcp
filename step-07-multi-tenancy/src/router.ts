// THE TENANT ROUTER: the one place that decides which database a company's
// sales are in. Tools never see the decision: they call forTenant (src/db.ts),
// and the router has already picked the database.
//
// It FAILS CLOSED. No row in the `tenants` table (migrations/0002), a database
// name this server doesn't know, or a tier that doesn't match the database:
// each means "refuse". It never falls back to the shared database, because a
// wrong guess would put a big customer's private data among everyone else's.
import { TENANT_DATABASES, type DatabaseName, type Tier } from "./tenant-databases";

// A company's row in the `tenants` table, as read from D1: any text at all.
export interface TenantRow {
  tier: string | null;
  db_binding: string | null;
}

export interface Placement {
  readonly tier: Tier;
  readonly database: DatabaseName;
}

// Turns a row into a database this server knows, or null for "refuse".
export function placementFrom(row: TenantRow): Placement | null {
  const { tier, db_binding } = row;
  // Object.hasOwn, so only names written in the list count: not another
  // binding (AUTH_DB), and not a word every object has (toString).
  if (!db_binding || !Object.hasOwn(TENANT_DATABASES, db_binding)) return null;
  const database = db_binding as DatabaseName;
  const known = TENANT_DATABASES[database];
  if (known.tier !== tier) return null;
  return { tier: known.tier, database };
}

// The database for a request's tenant context. The context was already checked
// when it was built, so a failure here is a bug in our code, not a user's mistake.
export function databaseFor(tenant: Placement): DatabaseName {
  const placement = placementFrom({ tier: tenant.tier, db_binding: tenant.database });
  if (!placement) throw new Error("This company has no known database.");
  return placement.database;
}
