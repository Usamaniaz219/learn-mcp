# Widgets: the screens that open inside the chat

Each folder here with an `index.html` is one screen, written in React.
`npm run build:widgets` packs each one into a single HTML file in
`src/widgets-built/` (made by the script, so git ignores it). The server hands
that file out at a `ui://` address, see `src/widgets.ts`.

| Folder | What it is |
| --- | --- |
| `orders-table/` | the orders table, opened by `list_orders` |
| `sales-chart/` | the bar chart, opened by `get_sales_summary` |
| `order-form/` | the order form, opened by `open_order_form`; its button calls `create_order` |
| `shared/` | what every screen uses: colours, and the messages to and from the chat |

`npm run dev`, `npm test` and `npm run deploy` pack the screens first.
Deploy with `npm run deploy`, not `npx cf deploy`, or an old screen can go live.
