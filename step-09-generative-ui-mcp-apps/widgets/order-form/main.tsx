// The order form: the screen of open_order_form. "Create order" calls the
// create_order tool from inside the page, through the chat app.
import { createRoot } from "react-dom/client";
import { useWidget } from "../shared/use-widget";
import { type Draft, type Outcome, readForm, sendOrder } from "./draft";
import "./order-form.css";
import { OrderForm } from "./view";

// Today where the person is, as YYYY-MM-DD.
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function Screen() {
  const { app, state, input, locale } = useWidget("order-form", readForm);

  async function send(draft: Draft): Promise<Outcome> {
    if (!app) return { kind: "refused", message: "The screen isn't connected to the chat. Nothing was saved." };
    const outcome = await sendOrder(app, draft);
    // The model didn't make this call, so tell it. Otherwise it could offer to
    // create the same order again. Not every app has this, and the order is
    // saved either way, so a failure here is ignored.
    if (outcome.kind === "saved" && app.getHostCapabilities()?.updateModelContext) {
      const { order_id, customer, total } = outcome.order;
      const text = `The user saved order #${order_id} for ${customer} with the form (total ${total} PKR). Don't create it again.`;
      await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
    }
    return outcome;
  }

  return <OrderForm state={state} input={input} locale={locale} today={today()} send={send} />;
}

createRoot(document.getElementById("root")!).render(<Screen />);
