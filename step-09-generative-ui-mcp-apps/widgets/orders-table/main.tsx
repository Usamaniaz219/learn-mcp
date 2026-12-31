// The orders table: the screen of list_orders. It gets the tool's answer from
// the chat and hands it to view.tsx to draw.
import { createRoot } from "react-dom/client";
import { useWidget } from "../shared/use-widget";
import "./orders-table.css";
import { OrdersTable, readOrders } from "./view";

function Screen() {
  const { state, input, locale } = useWidget("orders-table", readOrders);
  return <OrdersTable state={state} input={input} locale={locale} />;
}

createRoot(document.getElementById("root")!).render(<Screen />);
