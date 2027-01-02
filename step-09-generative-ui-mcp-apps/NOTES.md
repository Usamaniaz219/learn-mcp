https://learn-mcp-step-09.usama-niaz-mcp-219.workers.dev/mcp

# Step 09 notes: screens inside the chat

Step 8's server answered with text. Now three tools also open a real screen in Claude and ChatGPT: a table, a chart and a form. They are React pages, built only with the standard MCP Apps library, so the same pages work in both apps.

## The three screens

| Screen | Tool that opens it | What it shows |
| --- | --- | --- |
| Table | `list_orders` | single orders, newest first |
| Chart | `get_sales_summary` | sales by month, product or customer |
| Form | `open_order_form` (new) | a new order; its button calls `create_order` |

## How a screen opens

1. **The tool points to a page.** Its `_meta.ui.resourceUri` holds an address such as `ui://stockroom/orders-table.html`.
2. **The app fetches the page** from our server and opens it in a closed-off frame (a sandbox).
3. **The data arrives separately,** in the tool's `structuredContent`. The page itself holds no company's data.
4. **The form's button goes through the app.** The page asks the app, and the app calls our server with the user's token. So the server checks the company as always.

Every tool also returns plain text, for apps that show no screens.

`npm run build:widgets` packs each page into one HTML file that loads nothing from outside. It runs before every dev, build, deploy and test.

## Live test, 2 January 2027

Claude was signed in to the small shop, and ChatGPT to the big retailer. All results are in `evals/test-checklist.md`.

| Test | Claude | ChatGPT |
| --- | --- | --- |
| Table, chart and form open | ✅ | ✅ |
| The form saves an order | ✅ #1112, Fatima Raza | ✅ #1112, Hamza Qureshi |
| Dark mode | ✅ | ✅ |
| Quantity 0 is refused | ✅ | ✅ |

**Companies stay apart.** Both companies started with the same sample orders, so equal numbers proved nothing. After the order in ChatGPT, the small shop's newest order was still #1111.

**What was different between the apps:**

- ChatGPT drew its own text table the first time. In a later chat our table opened. The server had not changed, and we don't know the cause.
- ChatGPT sometimes repeats the screen's numbers in its own words below it.
- The Claude desktop app folds a long screen and adds its own "Show more" button.
- Each app gives the screens its own font and colours.

**Not tested in the live apps:** a narrow window, reloading the page, and losing the internet while an order is being saved.

## Screenshots

- `claude.png`, `chatgpt-table.png`, `claude-desktop.png`: the orders table
- `chatgpt.png`, `claude-form.png`: an order saved with the form
- `chatgpt-chart.png`, `chatgpt-dark.png`, `claude-dark.png`: the chart, light and dark
- `claude-form-error.png`, `chatgpt-form-error.png`: the quantity error

## Practice

Practice: 1 A, 2 B, 3 C, 4 D, 5 A, 6 B, 7 D, 8 C, 9 B, 10 C, 11 B, 12 A, 13 D, 14 C, 15 A. Score: 14/15.

Missed 11 (right answer D): I chose to send every page at once. The widget should ask the host to call the tool for the next page.

## Reflection

1. I learned how to convert an MCP server into an MCP app, that is, with a UI attached.
2. The difficult part is how to make a description efficient, to prevent wrong tool calls.
3. I want to attach particular skills inside the MCP apps, so that tools are implemented efficiently.
