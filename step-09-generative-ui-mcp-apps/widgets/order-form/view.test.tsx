// Draws the order form to HTML text, and tries every way that saving can end.
import { renderToStaticMarkup } from "react-dom/server.edge";
import { describe, expect, it } from "vitest";
import { readResult } from "../shared/read-result";
import { type Draft, type ToolCaller, findProblems, readForm, sendOrder, startDraft, toOrder } from "./draft";
import { OrderForm, Receipt } from "./view";

const TODAY = "2026-12-31";
const lists = {
  customers: [{ name: "Hira Baig", email: "hira@shop.test" }],
  products: [{ name: "Clay mug", price: 450 }, { name: "Wall mirror", price: 4500 }],
  more_customers: false,
  more_products: false,
};
const draw = (data: unknown, input = {}) =>
  renderToStaticMarkup(<OrderForm state={readResult({ content: [], structuredContent: data }, readForm)} input={input} locale="en" today={TODAY} send={async () => ({ kind: "refused", message: "" })} />);
const good: Draft = { customer: "hira@shop.test", lines: [{ product: "Clay mug", quantity: "2" }], date: TODAY };

describe("the order form", () => {
  it("starts with what the person already said, and shows the total", () => {
    const html = draw(lists, { customer_email: "HIRA@shop.test", items: [{ product_name: "clay MUG", quantity: 3 }] });
    expect(html).toContain('<option value="hira@shop.test" selected="">');
    expect(html).toContain('<option value="Clay mug" selected="">');
    expect(html).toContain("PKR 1,350");
  });

  it("leaves out a customer or product that isn't in the company's lists", () => {
    const draft = startDraft(lists, { customer_email: "nobody@x.test", items: [{ product_name: "Gold stapler", quantity: 1 }] }, TODAY);
    expect(draft).toEqual({ customer: "", lines: [{ product: "", quantity: "1" }], date: TODAY });
  });

  it("says when there is nothing to choose, and when a list is cut", () => {
    expect(draw({ ...lists, products: [] })).toContain("no products yet");
    expect(draw({ ...lists, more_customers: true })).toContain("not every customer");
    expect(draw({ customers: "oops" })).toContain('role="alert"');
  });

  it("uses no <form>, which the sandbox may block", () => {
    expect(draw(lists)).not.toContain("<form");
  });

  it("finds each problem before anything is sent", () => {
    expect(findProblems(good, TODAY)).toEqual([]);
    expect(findProblems({ customer: "", lines: [{ product: "", quantity: "" }], date: "" }, TODAY)).toHaveLength(4);
    for (const quantity of ["0", "2.5", "-1", "1001", "1e2", "abc"]) {
      expect(findProblems({ ...good, lines: [{ product: "Clay mug", quantity }] }, TODAY), quantity).toHaveLength(1);
    }
    expect(findProblems({ ...good, date: "2027-01-01" }, TODAY)).toEqual(["The date can't be in the future."]);
  });
});

describe("saving from inside the page", () => {
  const app = (answer: () => Promise<Awaited<ReturnType<ToolCaller["callServerTool"]>>>, calls: unknown[] = []): ToolCaller => ({
    getHostCapabilities: () => ({ serverTools: {} }),
    callServerTool: (call) => (calls.push(call), answer()),
  });

  it("calls create_order once, with exactly what is in the form", async () => {
    const calls: unknown[] = [];
    const order = { order_id: 1114, ordered_at: TODAY, customer: "Hira Baig", lines: [{ product: "Clay mug", quantity: 2, line_total: 900 }], total: 900 };
    expect(await sendOrder(app(async () => ({ structuredContent: order }), calls), good)).toEqual({ kind: "saved", order });
    expect(calls).toEqual([{ name: "create_order", arguments: toOrder(good) }]);
    const html = renderToStaticMarkup(<Receipt order={order} locale="en" again={() => {}} />);
    expect(html).toContain("Order #1114 is saved");
  });

  it("shows the server's own words when it refuses", async () => {
    const outcome = await sendOrder(app(async () => ({ isError: true, content: [{ type: "text", text: "No customer. Nothing was saved." }] })), good);
    expect(outcome).toEqual({ kind: "refused", message: "No customer. Nothing was saved." });
  });

  it("never claims that nothing was saved when it can't know", async () => {
    for (const answer of [async () => Promise.reject(new Error("timeout")), async () => ({ content: [] })]) {
      const outcome = await sendOrder(app(answer), good);
      expect(outcome.kind).toBe("unsure");
    }
  });

  it("says so when the app doesn't let a screen call tools", async () => {
    const outcome = await sendOrder({ ...app(async () => ({})), getHostCapabilities: () => ({}) }, good);
    expect(outcome.kind).toBe("refused");
  });
});
