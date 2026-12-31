// Draws the orders table to HTML text and checks what a person would see.
import { renderToStaticMarkup } from "react-dom/server.edge";
import { describe, expect, it } from "vitest";
import { readResult } from "../shared/read-result";
import { type Order, OrdersTable, readOrders } from "./view";

const order = (n: number, extra: Partial<Order> = {}): Order => ({
  order_id: n, ordered_at: "2026-11-05", customer: `Customer ${n}`, customer_email: `c${n}@shop.test`, lines: 1, units: 3, total: 1234567.5, ...extra,
});
const answer = (orders: Order[], next_cursor: string | null = null) => readResult({ content: [], structuredContent: { orders, next_cursor } }, readOrders);
const draw = (state: Parameters<typeof OrdersTable>[0]["state"], input = {}, locale = "en") =>
  renderToStaticMarkup(<OrdersTable state={state} input={input} locale={locale} />);

describe("the orders table", () => {
  it("shows an order's number, date, customer, units and total", () => {
    const html = draw(answer([order(1113)]));
    for (const text of ["#1113", "Nov 5, 2026", "Customer 1113", "c1113@shop.test", ">3<", "1,234,567.5", "PKR"]) expect(html).toContain(text);
  });

  it("starts with 8 rows and a button for the rest, and says when another page exists", () => {
    const html = draw(answer(Array.from({ length: 20 }, (_, i) => order(i + 1)), "abc"));
    expect(html.match(/<tr>/g)).toHaveLength(1 + 8);
    expect(html).toContain("Show all 20");
    expect(html).toContain("Ask for the next page");
    const short = draw(answer([order(1)]));
    expect(short).not.toContain("<button");
    expect(short).not.toContain("next page");
  });

  it("names the filters that were used", () => {
    expect(draw(answer([order(1)]), { from: "2026-11-01", to: "2026-11-30" })).toContain("Nov 1, 2026 to Nov 30, 2026");
    expect(draw(answer([]), { customer_email: "a@b.test" })).toContain("No orders found for a@b.test.");
  });

  it("shows the tool's own message when the tool refuses", () => {
    const state = readResult({ isError: true, content: [{ type: "text", text: "'from' is after 'to'." }] }, readOrders);
    const html = draw(state);
    expect(html).toContain('role="alert"');
    expect(html).toContain("is after");
  });

  it("shows a message, not a blank page, for an answer it can't read", () => {
    for (const structuredContent of [undefined, {}, { orders: "file too large" }, { orders: [{}] }]) {
      expect(draw(readResult({ content: [], structuredContent } as never, readOrders))).toContain("couldn&#x27;t read the answer");
    }
  });

  it("shows a customer's name as text, even when it looks like code", () => {
    const html = draw(answer([order(1, { customer: "<img src=x onerror=alert(1)>" })]));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("survives a language code the browser doesn't know", () => {
    expect(draw(answer([order(1)]), {}, "not_a_locale!")).toContain("Nov 5, 2026");
  });
});
