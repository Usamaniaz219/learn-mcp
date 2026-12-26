// THE TENANT MODULE: the one place that answers "who is asking, and for which
// company?" (book lessons 18.10 to 18.12). It runs once per request, and every
// tool, resource and prompt handler receives the result.
//
//   orgId   the token's `org` claim: the company picked while connecting. A
//           token speaks for one company for its whole life.
//   userId  the token's `sub` (subject): the signed-in user.
//   role    read from D1's member table on EVERY request, never stored in the
//           token, so a demoted admin loses admin rights on their next call.
//   tier, database   which kind of customer the company is and which database
//           holds its sales, from D1's tenants table (src/router.ts). Only the
//           router and the log use these: no tool may look at them.
//
// None of these ever comes from a tool argument, a header, the web address or
// anything the model wrote: all of that is untrusted input. MEMBERSHIP decides
// which company's data a call may touch; the ROLE decides what it may do there.
import type { AuthInfo } from "@modelcontextprotocol/server";
import { placementFrom, type Placement, type TenantRow } from "./router";

export type Role = "admin" | "member";

// Placement adds `tier` and `database`.
export interface TenantContext extends Placement {
  readonly orgId: string;
  readonly userId: string;
  readonly role: Role;
}

// Either the context, or why there is none. The request is then refused with a
// 403, however long the token still lasts:
//   not_a_member   the token names no company, or the user is not (or no
//                  longer) a member of it
//   no_database    a real member, but the company isn't in the tenants table,
//                  or its row names a database this server doesn't know
export type Resolved = { tenant: TenantContext } | { refused: "not_a_member" | "no_database"; orgId?: string };

export async function resolveTenant(db: D1Database, claims: Record<string, unknown>): Promise<Resolved> {
  const userId = claims.sub;
  const orgId = claims.org;
  if (typeof userId !== "string" || !userId || typeof orgId !== "string" || !orgId) return { refused: "not_a_member" };

  // Membership, role and database in one read. LEFT JOIN: a member whose
  // company has no tenants row still comes back, with empty tenants columns.
  const member = await db
    .prepare(
      `select m."role" as role, t."tier" as tier, t."db_binding" as db_binding
         from "member" m left join "tenants" t on t."org_id" = m."organizationId"
        where m."userId" = ? and m."organizationId" = ?`,
    )
    .bind(userId, orgId)
    .first<{ role: string } & TenantRow>();
  if (!member) return { refused: "not_a_member" };
  const placement = placementFrom(member);
  if (!placement) return { refused: "no_database", orgId };

  // Only two roles exist. Anything unexpected gets the smaller one.
  const role: Role = member.role === "admin" ? "admin" : "member";
  // Frozen, so no handler can change who it is acting for halfway through.
  return { tenant: Object.freeze({ orgId, userId, role, ...placement }) };
}

// The MCP SDK carries per-request auth to the server factory as `authInfo`.
// src/index.ts puts the resolved context in its `extra` field; this reads it back.
export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  // /mcp only reaches the factory after the token check, so this is a bug guard.
  if (!tenant) throw new Error("No verified tenant on this request.");
  return tenant;
}

// ---- Tenant-scoped names -----------------------------------------------------
//
// Everything stored outside the database tables gets a name that starts with
// the company, so two companies can never share an entry (book 18.12). Always
// build names with these helpers, never by hand.

// One part of a name. Encoding turns ":" into "%3A", so ("a:b") and ("a", "b")
// can't produce the same name.
function namePart(part: string): string {
  if (!part) throw new Error("A tenant-scoped name can't have an empty part.");
  return encodeURIComponent(part);
}

// A Workers KV key: tenantKey(tenant, "settings") -> "org:<orgId>:settings".
export function tenantKey(tenant: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  // With no part the name would be the company's bare prefix, not an entry.
  if (parts.length === 0) throw new Error("tenantKey needs at least one part, such as \"settings\".");
  return ["org", tenant.orgId, ...parts].map(namePart).join(":");
}

// A Durable Object name (step 11): one object per user of one company, so a
// user in two companies has two separate objects.
export function tenantObjectName(tenant: Pick<TenantContext, "orgId" | "userId">): string {
  return ["org", tenant.orgId, "user", tenant.userId].map(namePart).join(":");
}

// ---- The tenant envelope -----------------------------------------------------
//
// The label on every queue message, Workflow run, task and event (steps 12 to
// 15): who started it, for which company, in which request. It carries no role
// on purpose: work may run hours later, so the handler must look up the
// membership and role again before it touches data.
export interface TenantEnvelope {
  readonly orgId: string;
  readonly userId: string;
  readonly requestId: string;
}

export function tenantEnvelope(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  requestId: string = crypto.randomUUID(),
): TenantEnvelope {
  return { orgId: tenant.orgId, userId: tenant.userId, requestId };
}
