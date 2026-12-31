// What the order form looks like. It doesn't know how an order is sent: main.tsx
// passes that in as `send`, so the tests can draw the form without a chat.
import { useRef, useState } from "react";
import { formatDate, formatNumber } from "../shared/format";
import type { WidgetState } from "../shared/read-result";
import { type Draft, type FormData, MOST_LINES, type Outcome, type SavedOrder, estimate, findProblems, startDraft } from "./draft";

interface Props {
  state: WidgetState<FormData>;
  input: Record<string, unknown>;
  locale?: string;
  today: string;
  send: (draft: Draft) => Promise<Outcome>;
}

export function OrderForm({ state, ...rest }: Props) {
  // A new form after each saved order: a new key makes React start again.
  const [round, setRound] = useState(0);
  if (state.status === "loading") return <p className="message quiet" role="status">Opening the order form…</p>;
  if (state.status === "problem") return <p className="message" role="alert">{state.message}</p>;
  if (state.data.customers.length === 0 || state.data.products.length === 0) {
    return <p className="message" role="status">Your company has no {state.data.customers.length === 0 ? "customers" : "products"} yet, so an order can't be made.</p>;
  }
  return <Form key={round} form={state.data} {...rest} input={round === 0 ? rest.input : {}} again={() => setRound(round + 1)} />;
}

function Form({ form, input, locale, today, send, again }: Omit<Props, "state"> & { form: FormData; again: () => void }) {
  const [draft, setDraft] = useState(() => startDraft(form, input, today));
  const [problems, setProblems] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [saving, setSaving] = useState(false);
  // Set at once, unlike state, so a quick double click can't save two orders.
  const busy = useRef(false);

  if (outcome?.kind === "saved") return <Receipt order={outcome.order} locale={locale} again={again} />;

  const change = (part: Partial<Draft>) => {
    setDraft({ ...draft, ...part });
    setProblems([]);
  };
  const changeLine = (i: number, part: Partial<Draft["lines"][number]>) => change({ lines: draft.lines.map((l, n) => (n === i ? { ...l, ...part } : l)) });

  async function save() {
    if (busy.current) return;
    const found = findProblems(draft, today);
    setProblems(found);
    setOutcome(null);
    if (found.length > 0) return;
    busy.current = true;
    setSaving(true);
    setOutcome(await send(draft));
    setSaving(false);
    busy.current = false;
  }

  // Not a <form>: the sandbox may block forms, so the button does the work.
  return (
    <div role="group" aria-labelledby="title">
      <h1 id="title">New order</h1>
      <fieldset disabled={saving}>
        <div className="top">
          <label>
            Customer
            <select value={draft.customer} onChange={(e) => change({ customer: e.target.value })}>
              <option value="">Choose a customer</option>
              {form.customers.map((c) => <option key={c.email} value={c.email}>{c.name} ({c.email})</option>)}
            </select>
          </label>
          <label>
            Date
            <input type="date" value={draft.date} max={today} onChange={(e) => change({ date: e.target.value })} />
          </label>
        </div>
        {draft.lines.map((line, i) => (
          <div className="line" key={i}>
            <label>
              Product
              <select value={line.product} onChange={(e) => changeLine(i, { product: e.target.value })}>
                <option value="">Choose a product</option>
                {form.products.map((p) => (
                  // Each product once: create_order wants one line per product.
                  <option key={p.name} value={p.name} disabled={draft.lines.some((l, n) => n !== i && l.product === p.name)}>
                    {p.name}, PKR {formatNumber(p.price, locale)}
                  </option>
                ))}
              </select>
            </label>
            <label className="quantity">
              Quantity
              <input type="number" inputMode="numeric" min={1} max={1000} value={line.quantity} onChange={(e) => changeLine(i, { quantity: e.target.value })} />
            </label>
            {draft.lines.length > 1 && (
              <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => change({ lines: draft.lines.filter((_, n) => n !== i) })}>Remove</button>
            )}
          </div>
        ))}
        {draft.lines.length < Math.min(MOST_LINES, form.products.length) && (
          <button type="button" onClick={() => change({ lines: [...draft.lines, { product: "", quantity: "1" }] })}>Add a product</button>
        )}
      </fieldset>
      {(form.more_customers || form.more_products) && (
        <p className="message quiet">These lists are long, so not every {form.more_customers ? "customer" : "product"} is here. For one that is missing, write the order in the chat.</p>
      )}
      <div className="end">
        <p>Total <strong>PKR {formatNumber(estimate(draft, form), locale)}</strong></p>
        <button type="button" className="main" disabled={saving} onClick={save}>{saving ? "Saving…" : "Create order"}</button>
      </div>
      {problems.length > 0 && <p className="message" role="alert">{problems.join("\n")}</p>}
      {outcome && <p className="message" role="alert">{outcome.message}</p>}
    </div>
  );
}

export function Receipt({ order, locale, again }: { order: SavedOrder; locale?: string; again: () => void }) {
  return (
    <div role="status">
      <h1>Order #{order.order_id} is saved</h1>
      <p className="quiet">{order.customer}, {formatDate(order.ordered_at, locale)}</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="number">Quantity</th>
            <th scope="col" className="number">PKR</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.product}>
              <td>{l.product}</td>
              <td className="number">{formatNumber(l.quantity, locale)}</td>
              <td className="number">{formatNumber(l.line_total, locale)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={2}>Total</th>
            <td className="number"><strong>{formatNumber(order.total, locale)}</strong></td>
          </tr>
        </tfoot>
      </table>
      <button type="button" onClick={again}>Create another order</button>
    </div>
  );
}
