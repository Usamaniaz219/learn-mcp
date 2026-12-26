// A company's settings and people (step 7, prompt 5): who may read, who may
// change, that nothing crosses to another company, and that joining and
// leaving take effect at once.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey } from "../src/tenant";
import { BASE, addMember, browser, connect, decodePayload, markEmailVerified, refresh, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";
import { asOwner, asRetailerOwner } from "./owner-db";

const claimsOf = (token: string) => decodePayload(token) as { sub: string; org: string };
const textOf = (reply: Awaited<ReturnType<typeof callTool>>) => reply.result?.content[0]?.text ?? JSON.stringify(reply.error);
const data = (reply: Awaited<ReturnType<typeof callTool>>) => {
  expect(reply.result?.isError, textOf(reply)).toBeFalsy();
  return reply.result!.structuredContent!;
};
const DEFAULTS = { currency: "PKR", fiscal_year_start_month: 1, sales_threshold: null };

// Two companies. In A: Admin Ana and Member Max (who also has his own company).
let ana = "";
let max = "";
let other = "";
let orgA = "";
beforeAll(async () => {
  ana = await signUpAndGetToken("ana@company.test", "Ana");
  orgA = claimsOf(ana).org;
  const own = await signUpAndGetToken("max@company.test", "Max");
  await addMember(orgA, claimsOf(own).sub);
  max = (await connect({ email: "max@company.test", company: orgA })).accessToken;
  other = await signUpAndGetToken("other@else.test", "Other");
});

describe("company settings", () => {
  it("start as the defaults, and everyone in the company may read them", async () => {
    expect(data(await callTool(ana, "get_company_settings", {}))).toEqual(DEFAULTS);
    expect(data(await callTool(max, "get_company_settings", {}))).toEqual(DEFAULTS);
  });

  it("a member can't change them", async () => {
    const reply = await callTool(max, "update_company_settings", { currency: "USD" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Forbidden (403)");
    expect(data(await callTool(ana, "get_company_settings", {}))).toEqual(DEFAULTS);
  });

  it("an admin's change clears the quick copy, so the next read is new, and other companies see nothing", async () => {
    const key = tenantKey({ orgId: orgA }, "settings");
    await callTool(max, "get_company_settings", {}); // makes the quick copy
    expect(await env.SETTINGS_CACHE.get(key, "json")).toEqual(DEFAULTS);

    const wanted = { currency: "USD", fiscal_year_start_month: 7, sales_threshold: 500000 };
    expect(data(await callTool(ana, "update_company_settings", { ...wanted, currency: "usd" }))).toEqual(wanted);
    expect(await env.SETTINGS_CACHE.get(key)).toBeNull();
    expect(data(await callTool(max, "get_company_settings", {}))).toEqual(wanted);
    expect(await env.SETTINGS_CACHE.get(key, "json")).toEqual(wanted);

    expect(data(await callTool(other, "get_company_settings", {}))).toEqual(DEFAULTS);
  });

  it("changes only the settings given, and null removes the threshold", async () => {
    expect(data(await callTool(ana, "update_company_settings", { currency: "PKR" }))).toEqual({
      currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 500000,
    });
    expect(data(await callTool(ana, "update_company_settings", { sales_threshold: null }))).toEqual({
      currency: "PKR", fiscal_year_start_month: 7, sales_threshold: null,
    });
  });

  it("refuses an empty change and values that make no sense", async () => {
    for (const bad of [{}, { currency: "Rupees" }, { fiscal_year_start_month: 13 }, { sales_threshold: -1 }]) {
      const reply = await callTool(ana, "update_company_settings", bad);
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(bad)).toBe(true);
    }
  });

  it("ignores a broken quick copy and reads the database", async () => {
    await env.SETTINGS_CACHE.put(tenantKey({ orgId: orgA }, "settings"), JSON.stringify({ currency: "<b>" }));
    expect(data(await callTool(ana, "get_company_settings", {}))).toMatchObject({ currency: "PKR", fiscal_year_start_month: 7 });
  });

  it("an enterprise company's settings are saved in its own database", async () => {
    const big = await signUpAndGetToken("big@company.test", "Big");
    const { org } = claimsOf(big);
    await env.AUTH_DB.prepare(`update "tenants" set "tier" = 'enterprise', "db_binding" = 'HYPERDRIVE_RETAILER' where "org_id" = ?`).bind(org).run();
    data(await callTool(big, "update_company_settings", { currency: "EUR" }));
    const saved = (owner: typeof asOwner) =>
      owner(async (db) => (await db.query("select currency from company_settings where org_id = $1", [org])).rows);
    expect(await saved(asRetailerOwner)).toEqual([{ currency: "EUR" }]);
    expect(await saved(asOwner)).toEqual([]);
  });
});

describe("list_my_companies", () => {
  it("shows only the caller's own companies, marks the current one, and gives no ID", async () => {
    const reply = await callTool(max, "list_my_companies", {});
    expect(data(reply).companies).toEqual([
      { name: "Max's company", role: "admin", current: false },
      { name: "Ana's company", role: "member", current: true },
    ]);
    expect(textOf(reply)).toMatch(/reconnect/);
    expect(JSON.stringify(reply)).not.toContain(orgA);
    expect(data(await callTool(ana, "list_my_companies", {})).companies).toHaveLength(1);
  });
});

describe("inviting", () => {
  const invite = async (email: string, role?: string) => {
    const link = new URL(data(await callTool(ana, "invite_member", { email, ...(role ? { role } : {}) })).link);
    expect(link.origin + link.pathname).toBe(`${BASE}/accept-invitation`);
    return link.searchParams.get("id")!;
  };
  const accept = (who: Awaited<ReturnType<typeof browser>>, invitationId: string) =>
    who.post("/api/auth/organization/accept-invitation", { invitationId });

  it("a member can't invite or remove anyone", async () => {
    for (const tool of ["invite_member", "remove_member"]) {
      const reply = await callTool(max, tool, { email: "friend@company.test" });
      expect(reply.result?.isError, tool).toBe(true);
      expect(textOf(reply), tool).toContain("Forbidden (403)");
    }
  });

  it("only the invited person, signed in with a VERIFIED email, can accept; then they are in, as a member", async () => {
    const id = await invite("Nida@Company.test"); // capital letters don't matter
    const nida = await browser({ email: "nida@company.test", name: "Nida" });
    const thief = await browser({ email: "thief@company.test", name: "Thief" });
    await markEmailVerified("thief@company.test");

    expect((await accept(thief, id)).status).toBe(403); // somebody else's invitation
    expect((await thief.get(`/api/auth/organization/get-invitation?id=${id}`)).status).toBe(403);
    expect((await accept(nida, id)).status).toBe(403); // right address, but nobody checked it is hers
    await markEmailVerified("nida@company.test");
    expect((await accept(nida, id)).status).toBe(200);
    expect((await accept(nida, id)).ok).toBe(false); // works once

    const inA = await connect({ email: "nida@company.test", company: orgA });
    expect((await callTool(inA.accessToken, "list_company_members", {})).result?.isError).toBe(true); // a member, not an admin
    expect(data(await callTool(inA.accessToken, "list_my_companies", {})).companies).toHaveLength(2);
  });

  it("without signing in, an invitation shows nothing", async () => {
    const id = await invite("later@company.test");
    const res = await exports.default!.fetch(`${BASE}/api/auth/organization/get-invitation?id=${id}`);
    expect(res.status).toBe(401);
    expect(await res.text()).not.toMatch(/Ana|later@/);
  });

  it("a newer invitation replaces the older one, and an old one runs out", async () => {
    const first = await invite("twice@company.test");
    const second = await invite("twice@company.test");
    const twice = await browser({ email: "twice@company.test", name: "Twice" });
    await markEmailVerified("twice@company.test");
    expect((await accept(twice, first)).ok).toBe(false);
    await env.AUTH_DB.prepare(`update "invitation" set "expiresAt" = ? where "id" = ?`).bind(new Date(Date.now() - 1000).toISOString(), second).run();
    expect((await accept(twice, second)).ok).toBe(false);
  });

  it("an invitation stops working when the admin who sent it is no longer an admin", async () => {
    const boss = await signUpAndGetToken("ex-admin@company.test", "Ex");
    const { sub, org } = claimsOf(boss);
    const id = new URL(data(await callTool(boss, "invite_member", { email: "pal@company.test", role: "admin" })).link).searchParams.get("id")!;
    const pal = await browser({ email: "pal@company.test", name: "Pal" });
    await markEmailVerified("pal@company.test");
    await env.AUTH_DB.prepare(`update "member" set "role" = 'member' where "organizationId" = ? and "userId" = ?`).bind(org, sub).run();
    expect((await accept(pal, id)).status).toBe(403);
  });

  it("someone already in the company can't be invited again", async () => {
    const reply = await callTool(ana, "invite_member", { email: "max@company.test" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("already in your company");
  });
});

describe("removing", () => {
  it("refuses the removed person's very next call, their old connection and their old invitations, but not their other company", async () => {
    const own = await signUpAndGetToken("leaver@company.test", "Leaver");
    await addMember(orgA, claimsOf(own).sub);
    const inA = await connect({ email: "leaver@company.test", company: orgA });
    data(await callTool(inA.accessToken, "get_company_settings", {}));

    expect(data(await callTool(ana, "remove_member", { email: "LEAVER@company.test" }))).toEqual({ removed: "leaver@company.test" });
    const next = await callTool(inA.accessToken, "get_company_settings", {});
    expect(next.error?.message).toContain("not a member of this company");
    expect((await refresh(inA.refreshToken)).ok).toBe(false);
    data(await callTool(own, "get_company_settings", {})); // their own company still works

    // Back in the company one day: the OLD connection stays dead.
    await addMember(orgA, claimsOf(own).sub);
    expect((await refresh(inA.refreshToken)).ok).toBe(false);
  });

  it("someone in another company gets the same answer as someone who doesn't exist, and is not touched", async () => {
    const stranger = textOf(await callTool(ana, "remove_member", { email: "other@else.test" }));
    const nobody = textOf(await callTool(ana, "remove_member", { email: "nobody@else.test" }));
    expect(stranger.replace("other@", "x@")).toBe(nobody.replace("nobody@", "x@"));
    data(await callTool(other, "get_company_settings", {}));
  });

  it("an admin can't remove themself, so a company always keeps an admin", async () => {
    const reply = await callTool(ana, "remove_member", { email: "ana@company.test" });
    expect(reply.result?.isError).toBe(true);
    data(await callTool(ana, "list_company_members", {}));
  });
});

describe("the sign-in library's own web routes can't go around these rules", () => {
  it("every organization route our pages don't use is closed, even to a signed-in admin", async () => {
    const admin = await browser({ email: "ana@company.test" });
    for (const route of [
      "invite-member", "remove-member", "update-member-role", "update", "delete", "create", "leave", "cancel-invitation",
      "list-members", "list-invitations", "get-full-organization", "add-team-member", "create-role", "something-new",
    ]) {
      expect((await admin.post(`/api/auth/organization/${route}`, { organizationId: orgA })).status, route).toBe(404);
      expect((await admin.get(`/api/auth/organization/${route}?organizationId=${orgA}`)).status, route).toBe(404);
    }
    for (const odd of ["/api/auth//organization/delete", "/api/auth/organization/delete/", "/api/auth/organization%2Fdelete", "/api/auth/%6frganization/delete"]) {
      expect((await admin.post(odd, { organizationId: orgA })).status, odd).toBe(404);
    }
    expect((await admin.get("/api/auth/organization/list")).status).toBe(200); // the picker page still works
  });

  it("nobody can mark their own email as verified", async () => {
    const sly = await browser({ email: "sly@company.test", name: "Sly" });
    await sly.post("/api/auth/update-user", { emailVerified: true });
    await sly.post("/api/auth/change-email", { newEmail: "ana2@company.test" });
    const row = await env.AUTH_DB.prepare(`select "emailVerified" as v from "user" where "email" = 'sly@company.test'`).first<{ v: number }>();
    expect(row?.v).toBe(0);
  });
});

describe("the new tools say honestly what they do", () => {
  it("labels", async () => {
    const { tools } = (await rpc(ana, "tools/list", {})).result as { tools: { name: string; annotations: Record<string, boolean> }[] };
    const label = (name: string) => tools.find((t) => t.name === name)!.annotations;
    for (const name of ["list_my_companies", "get_company_settings"]) expect(label(name).readOnlyHint, name).toBe(true);
    for (const name of ["update_company_settings", "remove_member"]) {
      expect(label(name), name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    expect(label("invite_member")).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});
