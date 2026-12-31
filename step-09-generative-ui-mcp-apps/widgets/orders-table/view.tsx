// What the orders table looks like. No connection code here (that is main.tsx),
// so the tests can draw it without a chat.
import { useState } from "react";
import type { WidgetState } from "../shared/read-result";

export interface Order {
  order_id: number;
  ordered_at: string;
  customer: string;
  customer_email: string;
  lines: number;
  units: number;
  total: number;
}

export interface OrdersPage {
  orders: Order[];
  next_cursor: string | null;
}

// Is this really list_orders' answer?
export function readOrders(value: unknown): OrdersPage | null {
  const page = value as Partial<OrdersPage> | null | undefined;
  if (!Array.isArray(page?.orders)) return null;
  const complete = page.orders.every((o) => o && typeof o.order_id === "number" && typeof o.ordered_at === "string" && typeof o.total === "number" && typeof o.units === "number");
  return complete ? { orders: page.orders, next_cursor: page.next_cursor ?? null } : null;
}

// Shown at first, so the screen stays short in the chat. The button shows the rest.
const FIRST_ROWS = 8;

export function OrdersTable({ state, input, locale }: { state: WidgetState<OrdersPage>; input: Record<string, unknown>; locale?: string }) {
  const [showAll, setShowAll] = useState(false);
  if (state.status === "loading") return <p className="message quiet" role="status">Loading orders…</p>;
  if (state.status === "problem") return <p className="message" role="alert">{state.message}</p>;

  const { orders, next_cursor } = state.data;
  const filters = describeFilters(input, locale);
  if (orders.length === 0) {
    return <p className="message" role="status">No orders found{filters && ` for ${filters}`}.</p>;
  }

  const rows = showAll ? orders : orders.slice(0, FIRST_ROWS);
  return (
    <>
      <table>
        <caption>
          <strong>Orders</strong> <span className="quiet">{filters ? `${filters}, ` : ""}newest first, amounts in PKR</span>
        </caption>
        <thead>
          <tr>
            <th scope="col" className="wide">Order</th>
            <th scope="col">Date</th>
            <th scope="col">Customer</th>
            <th scope="col" className="number wide">Units</th>
            <th scope="col" className="number">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.order_id}>
              <td className="wide">#{o.order_id}</td>
              <td className="date">
                {formatDate(o.ordered_at, locale)}
                {/* On a phone the Order column is hidden, and its number sits here. */}
                <span className="narrow quiet">#{o.order_id}</span>
              </td>
              <td className="customer">
                {o.customer}
                <span className="quiet">{o.customer_email}</span>
              </td>
              <td className="number wide">{formatNumber(o.units, locale)}</td>
              <td className="number">{formatNumber(o.total, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {orders.length > FIRST_ROWS && (
        <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show all ${orders.length}`}
        </button>
      )}
      {next_cursor && <p className="message quiet">There are more orders. Ask for the next page to see them.</p>}
    </>
  );
}

// "Ali Traders' orders in November" reaches the tool as filters: say which.
function describeFilters(input: Record<string, unknown>, locale?: string): string {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const [from, to] = [text("from"), text("to")];
  return [
    text("customer_email"),
    text("product_name"),
    from && to ? `${formatDate(from, locale)} to ${formatDate(to, locale)}` : from ? `from ${formatDate(from, locale)}` : to ? `up to ${formatDate(to, locale)}` : "",
  ].filter(Boolean).join(", ");
}

// A date like 2026-11-05 has no time or time zone. Reading and writing it as
// UTC keeps it the same day everywhere in the world.
function formatDate(day: string, locale?: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return safely(locale, (l) => date.toLocaleDateString(l, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }));
}

function formatNumber(value: number, locale?: string): string {
  return safely(locale, (l) => value.toLocaleString(l, { maximumFractionDigits: 2 }));
}

// A host may send a language code the browser doesn't accept: use English then.
function safely(locale: string | undefined, format: (locale: string) => string): string {
  try {
    return format(locale || "en");
  } catch {
    return format("en");
  }
}
