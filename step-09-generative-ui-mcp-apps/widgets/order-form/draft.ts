// The order form without its looks: what the person has filled in, the checks,
// and the call to create_order.

export interface FormData {
  customers: { name: string; email: string }[];
  products: { name: string; price: number }[];
  more_customers: boolean;
  more_products: boolean;
}

// Is this really open_order_form's answer?
export function readForm(value: unknown): FormData | null {
  const v = value as Partial<FormData> | null | undefined;
  if (!Array.isArray(v?.customers) || !Array.isArray(v.products)) return null;
  if (!v.customers.every((c) => typeof c?.name === "string" && typeof c.email === "string")) return null;
  if (!v.products.every((p) => typeof p?.name === "string" && typeof p.price === "number")) return null;
  return { customers: v.customers, products: v.products, more_customers: v.more_customers === true, more_products: v.more_products === true };
}

// Quantities are text while the person types: "", "1", "12".
export interface Draft {
  customer: string; // email
  lines: { product: string; quantity: string }[];
  date: string;
}

export const MOST_LINES = 20;

// Starts the form with what the person already said in the chat, when it matches.
export function startDraft(form: FormData, input: Record<string, unknown>, today: string): Draft {
  const same = (a: string, b: unknown) => typeof b === "string" && a.toLowerCase() === b.trim().toLowerCase();
  const customer = form.customers.find((c) => same(c.email, input.customer_email))?.email ?? "";
  const lines: Draft["lines"] = [];
  for (const item of Array.isArray(input.items) ? input.items : []) {
    const product = form.products.find((p) => same(p.name, item?.product_name))?.name;
    if (product && !lines.some((l) => l.product === product)) lines.push({ product, quantity: String(item.quantity ?? 1) });
  }
  return { customer, lines: lines.length > 0 ? lines : [{ product: "", quantity: "1" }], date: today };
}

// What is still wrong, in the person's words. These checks only save a trip: the
// server makes every check again, because anyone can call a tool without this page.
export function findProblems(draft: Draft, today: string): string[] {
  const problems: string[] = [];
  if (!draft.customer) problems.push("Choose a customer.");
  if (draft.lines.some((l) => !l.product)) problems.push("Choose a product on every line.");
  if (draft.lines.some((l) => !/^\d+$/.test(l.quantity.trim()) || Number(l.quantity) < 1 || Number(l.quantity) > 1000)) {
    problems.push("Every quantity must be a whole number from 1 to 1000.");
  }
  if (!draft.date) problems.push("Choose a date.");
  else if (draft.date > today) problems.push("The date can't be in the future.");
  return problems;
}

// The input of create_order.
export const toOrder = (draft: Draft) => ({
  customer_email: draft.customer,
  items: draft.lines.map((l) => ({ product_name: l.product, quantity: Number(l.quantity) })),
  ordered_at: draft.date,
});

// Only a guess for the screen: create_order charges the price at that moment.
export const estimate = (draft: Draft, form: FormData) =>
  draft.lines.reduce((sum, l) => sum + (form.products.find((p) => p.name === l.product)?.price ?? 0) * (Number(l.quantity) || 0), 0);

export interface SavedOrder {
  order_id: number;
  ordered_at: string;
  customer: string;
  lines: { product: string; quantity: number; line_total: number }[];
  total: number;
}

export type Outcome =
  | { kind: "saved"; order: SavedOrder }
  | { kind: "refused"; message: string } // the server said no: nothing was saved
  | { kind: "unsure"; message: string }; // no clear answer: it may have been saved

// The part of the MCP Apps connection that this file uses.
export interface ToolCaller {
  getHostCapabilities(): { serverTools?: object } | undefined;
  callServerTool(call: { name: string; arguments: Record<string, unknown> }): Promise<{
    isError?: boolean;
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
  }>;
}

// THE CALL BACK: page -> host (Claude or ChatGPT) -> our server. The host adds
// the signed-in user's token, so the server knows the company as always.
export async function sendOrder(app: ToolCaller, draft: Draft): Promise<Outcome> {
  if (!app.getHostCapabilities()?.serverTools) {
    return { kind: "refused", message: "This app doesn't let a screen save orders. Nothing was saved. Write the order in the chat instead." };
  }
  try {
    const result = await app.callServerTool({ name: "create_order", arguments: toOrder(draft) });
    if (result.isError) {
      const text = (result.content ?? []).map((c) => c.text ?? "").join("\n").trim();
      return { kind: "refused", message: text || "The order was refused. Nothing was saved." };
    }
    const order = result.structuredContent as SavedOrder | undefined;
    if (typeof order?.order_id === "number" && Array.isArray(order.lines)) return { kind: "saved", order };
  } catch {
    // The connection broke, it took too long, or the person said no to the host.
  }
  // Pressing the button again could save the same order twice, so say what to do.
  return { kind: "unsure", message: "There was no clear answer, so the order may or may not be saved. Ask for your latest orders before you try again." };
}
