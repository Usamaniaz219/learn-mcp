// THE TENANT MODULE: the one place that answers "who is asking, and for which
// company?" (book lessons 18.10 to 18.12). It runs once per request, and every
// tool, resource and prompt handler receives the result.
//
//   orgId   the token's `org` claim: the company picked while connecting. A
//           token speaks for one company for its whole life.
//   userId  the token's `sub` (subject): the signed-in user.
//   role    read from D1's member table on EVERY request, never stored in the
//           token, so a demoted admin loses admin rights on their next call.
//   tier    which kind of customer the company is. Everyone is "shared" until
//           the tenants table and the router arrive (TENANCY.md, section 5).
//
// None of these ever comes from a tool argument, a header, the web address or
// anything the model wrote: all of that is untrusted input. MEMBERSHIP decides
// which company's data a call may touch; the ROLE decides what it may do there.
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { createAuth } from "./auth";

export type Role = "admin" | "member";
export type Tier = "shared" | "enterprise";

export interface TenantContext {
  readonly orgId: string;
  readonly userId: string;
  readonly role: Role;
  readonly tier: Tier;
}

type Auth = ReturnType<typeof createAuth>;

// Turns a token's verified claims into the tenant context, or null when the
// token names no company or the user is not (or no longer) a member of it.
// The request is then refused with a 403, however long the token still lasts.
export async function resolveTenant(auth: Auth, claims: Record<string, unknown>): Promise<TenantContext | null> {
  const userId = claims.sub;
  const orgId = claims.org;
  if (typeof userId !== "string" || !userId || typeof orgId !== "string" || !orgId) return null;

  const ctx = await auth.$context;
  const member = await ctx.adapter.findOne<{ role: string }>({
    model: "member",
    where: [
      { field: "userId", value: userId },
      { field: "organizationId", value: orgId },
    ],
  });
  if (!member) return null;

  // Only two roles exist. Anything unexpected gets the smaller one.
  const role: Role = member.role === "admin" ? "admin" : "member";
  // Frozen, so no handler can change who it is acting for halfway through.
  return Object.freeze({ orgId, userId, role, tier: "shared" as const });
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
