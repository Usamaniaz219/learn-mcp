// The order form's whole path except the browser: open_order_form's lists go
// into the form's own code, and what that code sends goes to create_order.
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-lib";
import { type ToolCaller, estimate, findProblems, readForm, sendOrder, startDraft } from "../widgets/order-form/draft";
import { decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";
import { asOwner } from "./owner-db";

let seeded = "";
let empty = "";
let org = "";
beforeAll(async () => {
  seeded = await signUpAndGetToken("owner@form.test", "Owner");
  empty = await signUpAndGetToken("other@form-empty.test", "Other");
  org = String(decodePayload(seeded).org);
  await asOwner((db) => seedCompany(db, org));
});

const TODAY = "2026-12-01";
const orders = () => asOwner(async (db) => Number((await db.query("select count(*) as n from orders where org_id = $1", [org])).rows[0].n));
// Stands in for Claude or ChatGPT: carries the page's call to our server.
const host = (token: string): ToolCaller => ({
  getHostCapabilities: () => ({ serverTools: {} }),
  callServerTool: async ({ name, arguments: args }) => (await callTool(token, name, args)).result!,
});

describe("the order form", () => {
  it("open_order_form is read-only and saves nothing, even when it is given a whole order", async () => {
    const { tools } = (await rpc(seeded, "tools/list", {})).result as { tools: { name: string; annotations: object }[] };
    expect(tools.find((t) => t.name === "open_order_form")!.annotations).toMatchObject({ readOnlyHint: true });
    const before = await orders();
    const reply = await callTool(seeded, "open_order_form", { customer_email: "hira.baig@example.pk", items: [{ product_name: "Clay mug", quantity: 2 }] });
    expect(reply.result?.isError).toBeFalsy();
    expect(await orders()).toBe(before);
  });

  it("saves what the person filled in, at the total the form showed", async () => {
    const input = { customer_email: "Hira.Baig@example.pk", items: [{ product_name: "clay mug", quantity: 2 }, { product_name: "Wall mirror", quantity: 1 }] };
    const form = readForm((await callTool(seeded, "open_order_form", input)).result!.structuredContent)!;
    const draft = startDraft(form, input, TODAY);
    expect(findProblems(draft, TODAY)).toEqual([]);

    const before = await orders();
    const outcome = await sendOrder(host(seeded), draft);
    if (outcome.kind !== "saved") throw new Error(outcome.message);
    expect(outcome.order.total).toBe(estimate(draft, form));
    expect(await orders()).toBe(before + 1);
    const list = await callTool(seeded, "list_orders", { from: TODAY, to: TODAY, limit: 50 });
    expect((list.result!.structuredContent!.orders as { order_id: number }[]).map((o) => o.order_id)).toContain(outcome.order.order_id);
  });

  it("the server refuses what the form's checks would have caught", async () => {
    const before = await orders();
    const draft = { customer: "nobody@nowhere.test", lines: [{ product: "Clay mug", quantity: "1" }], date: TODAY };
    for (const bad of [draft, { ...draft, lines: [{ product: "Clay mug", quantity: "5000" }] }, { ...draft, date: "2099-01-01" }]) {
      expect((await sendOrder(host(seeded), bad)).kind).toBe("refused");
    }
    expect(await orders()).toBe(before);
  });

  it("a company with no data gets empty lists, and never another company's", async () => {
    const reply = await callTool(empty, "open_order_form", {});
    expect(reply.result!.structuredContent).toEqual({ customers: [], products: [], more_customers: false, more_products: false });
  });
});
