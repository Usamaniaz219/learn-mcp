// The three read-only sales tools, called through /mcp with a real token,
// like Claude or ChatGPT would, against the real test database.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { seedCompany } from "../scripts/seed-lib";
import { BASE, decodePayload, signUpAndGetToken } from "./auth-helpers";

interface ToolReply {
  result?: {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, any>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

let nextId = 1;

async function rpc(token: string, method: string, params: Record<string, unknown>, name?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    authorization: `Bearer ${token}`,
    host: "localhost:5173",
  };
  if (name) headers["mcp-name"] = name;
  const response = await exports.default!.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "tools-test", version: "1.0.0" },
        },
      },
    }),
  });
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
  return JSON.parse(json) as ToolReply & { result?: any };
}

const callTool = (token: string, name: string, args: Record<string, unknown>) =>
  rpc(token, "tools/call", { name, arguments: args }, name);

// One user whose company gets the sample data, and one whose company has none.
let seeded = "";
let empty = "";
let seededOrg = "";
beforeAll(async () => {
  seeded = await signUpAndGetToken("owner@stockroom-tools.test", "Owner");
  empty = await signUpAndGetToken("other@another-shop.test", "Other");
  seededOrg = String(decodePayload(seeded).org);
  await withDb(env, (db) => seedCompany(db, seededOrg));
});

describe("the sales tools", () => {
  it("are listed as read-only, and none of them takes SQL", async () => {
    const reply = await rpc(seeded, "tools/list", {});
    const tools = reply.result.tools as { name: string; annotations?: { readOnlyHint?: boolean }; inputSchema: any }[];
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/sql/i);
    }
    const ask = tools.find((t) => t.name === "answer_business_question")!;
    expect(ask.inputSchema.properties.question.enum).toHaveLength(10);
  });

  it("describe_schema shows the five tables, their keys and rules, and no data rows", async () => {
    const reply = await callTool(seeded, "describe_schema", {});
    const tables = reply.result!.structuredContent!.tables as { table: string; rules: string[] }[];
    expect(tables.map((t) => t.table)).toEqual(["categories", "customers", "products", "orders", "order_items"]);
    const items = tables.find((t) => t.table === "order_items")!;
    expect(items.rules).toContain("PRIMARY KEY (org_id, order_id, product_id)");
    expect(items.rules.some((r) => r.includes("CHECK ((quantity > 0))"))).toBe(true);
    expect(reply.result!.content[0]!.text).not.toMatch(/Bilal/); // shape only, no rows
  });

  it("monthly_revenue adds up to the same total as order_items, worked out another way", async () => {
    const reply = await callTool(seeded, "answer_business_question", { question: "monthly_revenue" });
    const rows = reply.result!.structuredContent!.rows as { month: string; revenue: number }[];
    expect(rows).toHaveLength(12);
    const total = rows.reduce((sum, r) => sum + r.revenue, 0);
    const check = await withDb(env, async (db) =>
      Number((await db.query("select sum(quantity * unit_price) as t from order_items where org_id = $1", [seededOrg])).rows[0].t),
    );
    expect(total).toBe(check);
  });

  it("best_customers for one month matches a hand count from the flat sheet", async () => {
    const reply = await callTool(seeded, "answer_business_question", { question: "best_customers", month: "2026-11", limit: 3 });
    const rows = reply.result!.structuredContent!.rows as { customer: string; spent: number }[];
    expect(rows.length).toBeLessThanOrEqual(3);
    const top = rows[0]!;
    // Every November line has a price in the flat sheet, so the two must agree.
    const flat = await withDb(env, async (db) =>
      Number(
        (await db.query(
          "select sum(unit_price * quantity) as t from staging.flat_sales where customer_name = $1 and to_char(order_date, 'YYYY-MM') = '2026-11'",
          [top.customer],
        )).rows[0].t,
      ),
    );
    expect(top.spent).toBe(flat);
  });

  it("runs all ten questions without an error", async () => {
    const list = await rpc(seeded, "tools/list", {});
    const names = list.result.tools.find((t: any) => t.name === "answer_business_question").inputSchema.properties.question.enum;
    // Ten calls, each with its own trip to Neon: run them side by side, and
    // allow a minute, because from far away each trip can take a few seconds.
    const replies = await Promise.all(
      names.map((question: string) => callTool(seeded, "answer_business_question", { question, month: "2026-06" })),
    );
    replies.forEach((reply, i) => expect(reply.result?.isError, names[i]).toBeFalsy());
  }, 60_000);

  it("price_changes shows the bottle sold at 1200 while today's price is 1500 (the copy kept on purpose)", async () => {
    const reply = await callTool(seeded, "answer_business_question", { question: "price_changes" });
    expect(reply.result!.structuredContent!.rows).toContainEqual(
      expect.objectContaining({ product: "Steel water bottle", price_paid: 1200, price_today: 1500 }),
    );
  });

  it("refuses a question that isn't on the list, and a badly written month", async () => {
    const unknown = await callTool(seeded, "answer_business_question", { question: "select * from customers" });
    expect(unknown.result?.isError ?? Boolean(unknown.error)).toBe(true);
    const badMonth = await callTool(seeded, "answer_business_question", { question: "top_products", month: "Nov'; drop table orders; --" });
    expect(badMonth.result?.isError ?? Boolean(badMonth.error)).toBe(true);
  });

  it("shows another company none of this company's sales", async () => {
    const reply = await callTool(empty, "answer_business_question", { question: "best_customers" });
    expect(reply.result!.structuredContent!.rows).toEqual([]);
  });

  it("compare_designs shows Bilal in two cities in the flat sheet and one in the database", async () => {
    const reply = await callTool(seeded, "compare_designs", { comparison: "customer_cities" });
    const { flat, normalized, anomalies } = reply.result!.structuredContent!;
    expect(flat.find((r: any) => r.customer === "Bilal Ahmed").city_count).toBe(2);
    expect(normalized.find((r: any) => r.customer === "Bilal Ahmed").cities).toBe("Lahore");
    expect(anomalies).toEqual({ customers_with_two_cities: 1, cells_with_several_products: 3, lines_without_price: 3 });
  });

  it("compare_designs total_revenue shows the revenue the flat sheet lost on unpriced rows", async () => {
    const reply = await callTool(seeded, "compare_designs", { comparison: "total_revenue" });
    const { flat, normalized } = reply.result!.structuredContent!;
    expect(flat[0].lines_without_price).toBe(3);
    expect(normalized[0].revenue).toBeGreaterThan(flat[0].revenue);
  });
});
