// THE SCREENS (step 9, book lesson 20.3): React pages that Claude and ChatGPT
// open inside the chat. `npm run build:widgets` packs each one into a single
// HTML file; this file hands them out at ui:// addresses.
//
// A page holds no company's data: it is the same file for everyone. The data
// arrives later, in the result of a tool that has checked who is asking.
import { EXTENSION_ID, RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import orderForm from "./widgets-built/order-form.html?raw";
import ordersTable from "./widgets-built/orders-table.html?raw";
import salesChart from "./widgets-built/sales-chart.html?raw";

// "I offer screens": a host uses an extension only when both sides name it.
export const WIDGETS_EXTENSION = { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } };

export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    title: "Orders table",
    description: "A page of the company's orders, as a table.",
    html: ordersTable,
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    title: "Sales chart",
    description: "A bar chart of the company's sales by month, product or customer.",
    html: salesChart,
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    title: "Order form",
    description: "A form that saves a new order with the create_order tool.",
    html: orderForm,
  },
} as const;

export function registerWidgets(server: McpServer) {
  for (const { uri, title, description, html } of Object.values(WIDGETS)) {
    registerAppResource(server, title, uri, { title, description }, async () => ({
      // No _meta.ui.csp: the page loads nothing from outside, so the list of
      // allowed addresses stays empty and the host blocks them all.
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
    }));
  }
}
