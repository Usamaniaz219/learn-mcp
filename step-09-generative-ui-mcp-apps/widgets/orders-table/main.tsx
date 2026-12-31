// The orders table. A starter page for now: it only proves that the packed
// page opens and can talk to the chat. The real table comes next.
import { createRoot } from "react-dom/client";
import { useWidget } from "../shared/use-widget";

function OrdersTable() {
  const { status } = useWidget("orders-table");
  if (status === "failed") return <p role="alert">This screen couldn't connect to the chat. The answer is in the text above or below.</p>;
  if (status === "connecting") return <p role="status">Loading…</p>;
  return <p>The orders table will be here.</p>;
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
