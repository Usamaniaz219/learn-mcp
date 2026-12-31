// The sales chart: the screen of get_sales_summary. It gets the tool's answer
// from the chat and hands it to view.tsx to draw.
import { createRoot } from "react-dom/client";
import { useWidget } from "../shared/use-widget";
import "./sales-chart.css";
import { SalesChart, readSales } from "./view";

function Screen() {
  const { state, input, locale } = useWidget("sales-chart", readSales);
  return <SalesChart state={state} input={input} locale={locale} />;
}

createRoot(document.getElementById("root")!).render(<Screen />);
