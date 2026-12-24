// "Who is calling?" for every /mcp request, worked out by the server alone.
//
//   userId: the token's `sub` (subject), the signed-in user.
//   orgId:  the token's `org` claim, the company chosen when they connected.
//   role:   looked up in D1's member table on EVERY request, never stored in
//           the token, so removing or demoting someone works on their next call.
//
// None of these ever comes from a tool argument: the model's input is untrusted.
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { createAuth } from "./auth";

export type Role = "admin" | "member";

export interface Caller {
  userId: string;
  orgId: string;
  role: Role;
}

type Auth = ReturnType<typeof createAuth>;

// Returns the caller, or null when the token names no company or the user is
// no longer a member of it (the request is then refused with a 403).
export async function resolveCaller(auth: Auth, claims: Record<string, unknown>): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims.org;
  if (typeof userId !== "string" || typeof orgId !== "string") return null;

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
  return { userId, orgId, role };
}

// The MCP SDK carries per-request auth to the server factory as `authInfo`.
// We put the resolved caller in its `extra` field and read it back here.
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  // /mcp only reaches the factory after the token check, so this is a bug guard.
  if (!caller) throw new Error("No verified caller on this request.");
  return caller;
}
