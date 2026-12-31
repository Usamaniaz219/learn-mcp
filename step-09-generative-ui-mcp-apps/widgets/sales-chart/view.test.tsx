// Draws the sales chart to HTML text and checks what a person would see.
import { renderToStaticMarkup } from "react-dom/server.edge";
import { describe, expect, it } from "vitest";
import { readResult } from "../shared/read-result";
import { SalesChart, readSales, scale, withEmptyMonths } from "./view";

type Row = Record<string, string | number>;
const draw = (group_by: string, groups: Row[], total?: number) => {
  const revenue = total ?? groups.reduce((s, g) => s + Number(g.revenue), 0);
  const state = readResult({ content: [], structuredContent: { group_by, groups, total: { revenue, orders: 9, units: 30 } } }, readSales);
  return renderToStaticMarkup(<SalesChart state={state} input={{}} locale="en" />);
};
const month = (name: string, revenue: number): Row => ({ month: name, revenue, orders: 1, units: 2 });

describe("the sales chart", () => {
  it("draws one bar per month, as high as its sales, and the total", () => {
    const html = draw("month", [month("2026-10", 500), month("2026-11", 1000), month("2026-12", 250)]);
    expect([...html.matchAll(/height:([\d.]+)%/g)].map((m) => Number(m[1]))).toEqual([50, 100, 25]);
    expect(html).toContain('aria-label="Nov 2026: PKR 1,000"');
    expect(html).toContain("PKR 1,750");
  });

  it("leaves an empty place for a month without sales, also across a new year", () => {
    const bars = readSales({ group_by: "month", groups: [month("2026-11", 5), month("2027-02", 7)], total: { revenue: 12 } })!.bars;
    expect(withEmptyMonths(bars)!.map((b) => [b.name, b.revenue])).toEqual([["2026-11", 5], ["2026-12", 0], ["2027-01", 0], ["2027-02", 7]]);
  });

  it("draws a list, not columns, for months that are years apart", () => {
    expect(draw("month", [month("2020-01", 5), month("2026-01", 7), month("2026-02", 7)])).toContain('class="list"');
  });

  it("draws a list for products, and says when some are left out", () => {
    const html = draw("product", [{ product: "Wall mirror", revenue: 900, orders: 2, units: 2 }], 1000);
    expect(html).toContain("Wall mirror");
    expect(html).toContain("Only the top 1 are shown. They make up 90% of the total.");
    expect(draw("product", [{ product: "Wall mirror", revenue: 900, orders: 2, units: 2 }])).not.toContain("Only the");
  });

  it("keeps two customers with the same name apart", () => {
    const row = (customer_email: string) => ({ customer: "Ali", customer_email, revenue: 10, orders: 1, units: 1 });
    expect(draw("customer", [row("a@x.test"), row("b@x.test")]).match(/<li/g)).toHaveLength(2);
  });

  it("shows a message for no sales, and for an answer it can't read", () => {
    expect(draw("month", [])).toContain("No sales found, all time.");
    expect(draw("city", [])).toContain('role="alert"');
  });

  it("uses round numbers for the scale", () => {
    expect(scale(1000)).toEqual([0, 250, 500, 750, 1000]);
    expect(scale(93_250)).toEqual([0, 25_000, 50_000, 75_000, 100_000]);
    expect(scale(0)).toEqual([0, 1]);
  });
});
