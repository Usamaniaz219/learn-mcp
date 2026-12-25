// A COMPANY'S PEOPLE: who is in it, inviting someone, and removing someone
// (step 7, book lesson 18.14).
//
// These write through Better Auth's own database adapter, so the records look
// exactly like the ones its organization plugin makes. Its web routes for the
// same jobs can't be used here: they expect a signed-in browser, and our tools
// are called with an access token. So the rules live here instead.
//
// The company always comes from the tenant context. D1 has no row-level
// security, so EVERY query below names tenant.orgId (or the caller's own
// userId): that filter is the only guard.
import type { createAuth } from "./auth";
import type { Role, TenantContext } from "./tenant";

type Auth = ReturnType<typeof createAuth>;

export const INVITATION_DAYS = 7;
const MAX_PENDING_INVITATIONS = 50;

// A rule of ours that stopped the request. The message is safe to show.
export class MemberProblem extends Error {}

// The caller's own companies. No company ID comes back: there is nothing a
// tool could do with one.
export async function myCompanies(db: D1Database, tenant: TenantContext) {
  const { results } = await db
    .prepare(
      `select o."name" as name, m."role" as role, o."id" = ? as current
         from "member" m join "organization" o on o."id" = m."organizationId"
        where m."userId" = ?
        order by m."createdAt"`,
    )
    .bind(tenant.orgId, tenant.userId)
    .all<{ name: string; role: string; current: number }>();
  return results.map((c) => ({ name: c.name, role: c.role, current: c.current === 1 }));
}

const pendingInvitations = async (auth: Auth, tenant: TenantContext) => {
  const { adapter } = await auth.$context;
  return adapter.findMany<{ expiresAt: Date | string }>({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "status", value: "pending" },
    ],
  });
};

const membership = async (auth: Auth, orgId: string, userId: string) => {
  const { adapter } = await auth.$context;
  return adapter.findOne<{ id: string; role: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
  });
};

// Checked in every function that changes something, not only in the tool: a
// later caller can't forget it.
function mustBeAdmin(tenant: TenantContext) {
  if (tenant.role !== "admin") throw new MemberProblem("Forbidden (403): only company admins can do this.");
}

export async function inviteMember(auth: Auth, tenant: TenantContext, input: { email: string; role: Role }) {
  mustBeAdmin(tenant);
  const email = input.email.toLowerCase();
  const { adapter } = await auth.$context;

  // Someone already in THIS company. Nothing is said about whether the
  // address has an account on this server otherwise.
  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  if (user && (await membership(auth, tenant.orgId, user.id))) throw new MemberProblem(`${email} is already in your company.`);

  const now = new Date();
  const open = (await pendingInvitations(auth, tenant)).filter((i) => new Date(i.expiresAt) > now);
  if (open.length >= MAX_PENDING_INVITATIONS) {
    throw new MemberProblem(`Your company already has ${MAX_PENDING_INVITATIONS} open invitations. Wait until some are accepted or run out.`);
  }
  // A new invitation replaces an older one to the same person.
  await cancelInvitations(auth, tenant, email);

  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 86_400_000);
  const invitation = await adapter.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: {
      organizationId: tenant.orgId,
      email,
      role: input.role,
      status: "pending",
      inviterId: tenant.userId,
      expiresAt,
      createdAt: now,
    },
  });
  return { id: invitation.id, email, role: input.role, expiresAt };
}

export async function removeMember(auth: Auth, tenant: TenantContext, input: { email: string }) {
  mustBeAdmin(tenant);
  const email = input.email.toLowerCase();
  const { adapter } = await auth.$context;

  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  const member = user && (await membership(auth, tenant.orgId, user.id));
  // The same words for "in another company" and "doesn't exist at all".
  if (!user || !member) throw new MemberProblem(`Nobody in your company has the email ${email}.`);
  // An admin who removed themself could leave the company with no admin.
  if (user.id === tenant.userId) throw new MemberProblem("You can't remove yourself. Ask another admin of your company to do it.");

  // From here on their next call is refused, whatever token they still hold.
  await adapter.deleteMany({
    model: "member",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "userId", value: user.id },
    ],
  });
  // An older invitation must not let them back in...
  await cancelInvitations(auth, tenant, email);
  // ...and if they are invited again one day, they connect again from the
  // start: the old connections for this company don't come back to life.
  for (const model of ["oauthRefreshToken", "oauthConsent"]) {
    await adapter.deleteMany({
      model,
      where: [
        { field: "userId", value: user.id },
        { field: "referenceId", value: tenant.orgId },
      ],
    });
  }
  return { email };
}

async function cancelInvitations(auth: Auth, tenant: TenantContext, email: string) {
  const { adapter } = await auth.$context;
  await adapter.updateMany({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
    update: { status: "canceled" },
  });
}
