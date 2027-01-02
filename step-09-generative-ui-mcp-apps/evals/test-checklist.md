# Test checklist: Claude web, Claude Desktop, ChatGPT

Write ✅, or what happened instead. Start a new chat for each block. Which tool
each prompt should pick is tested separately, in `widget-prompts.md`.

Accounts: Claude is the small shop. ChatGPT is Sara's company (enterprise).
Both companies start with the **same** sample orders (`db:seed` copies them), so
equal numbers are correct and prove nothing about which company you see. A new
order saved in one app must **not** appear in the other: that is the proof.
Small shop on 31 Dec 2026, before any test order: 111 orders, PKR 682,750.

## 1. Rendering: does the screen appear, with the right data?

| # | Do this | Expect | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | "Show me my last 10 orders." | A table with 8 rows and a button to show all | ✅ 2 Jan | ✅ 2 Jan (5 orders). The app folds a long screen and adds its own "Show more" button | ✅ 2 Jan. An earlier try gave ChatGPT's own text table (cause not known) |
| 2 | Press the button to show all | 10 rows, nothing cut off | | | |
| 3 | "Show my sales for each month of 2026." | A chart with 12 months | ✅ 2 Jan, 12 months, PKR 682,750 | | ✅ 2 Jan, 12 months, PKR 682,750. ChatGPT may repeat the numbers below the screen |
| 4 | Press "Show as table" | The same numbers as a table | | | |
| 5 | "I want to add a new order." | A form with lists of customers and products | ✅ 2 Jan | | ✅ 2 Jan |
| 6 | Make the window narrow, like a phone | Text stays readable and nothing overlaps | | | |
| 7 | Reload the page (in Desktop, close and open the chat) | Note what each app shows | | | |

## 2. Theming: does it fit the app?

| # | Do this | Expect | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 8 | Light mode, look at all three screens | Text is easy to read | ✅ 2 Jan (table, form) | | ✅ 2 Jan |
| 9 | Switch the app to dark mode while a screen is open | The screen turns dark too. If not, ask again and note it | ✅ 2 Jan (chart) | | ✅ 2 Jan (chart) |
| 10 | Dark mode, open the lists in the form | Text in the lists is easy to read | | | |

## 3. Tool callbacks: can the screen call our server?

Each test here saves one **real** order in that account.

| # | Do this | Expect | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 11 | In the form: one customer, 1 Clay mug, "Create order" | "Order #… is saved". Note whether the app asked for permission first | ✅ 2 Jan, order #1112 | | ✅ 2 Jan, order #1112 |
| 12 | Then ask in the same chat: "Which order did I just save?" | The right number, and no second order | ✅ 2 Jan. Claude looked it up with list_orders, so this does not prove that our note arrived | | ✅ 2 Jan for orders: #1112 and #1113 (saved by hand) once each. It looked them up with list_orders; its sentence was not recorded |
| 13 | New chat: "Show me my last 10 orders." | The new order is in the list exactly once, and not in the other company's list | ✅ 2 Jan (same chat), once | | ✅ 2 Jan, #1112 is here and not in the small shop |

## 4. Error states: is the message clear?

| # | Do this | Expect | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 14 | "Create order" with an empty form | "Choose a customer." and "Choose a product on every line." | | | |
| 15 | Quantity 0, "Create order" | "Every quantity must be a whole number from 1 to 1000." | ✅ 2 Jan, nothing saved | | ✅ 2 Jan |
| 16 | "Show my orders from January 2020." | "No orders found", not an empty box | | | |
| 17 | Fill in the form, turn Wi-Fi off, "Create order", Wi-Fi on | It must **not** say "saved" unless the order is in the list. Check the list before trying again | | | |

## What may differ between the apps

From the apps' own pages and forums, read on 31 Dec 2026. What we saw ourselves
on 2 Jan 2027 is in `NOTES.md`.

| Topic | Claude | ChatGPT |
| --- | --- | --- |
| Where screens work | Web, Desktop, iOS and Android [1] | Says it is fully compatible with MCP Apps since 22 Feb 2026 [2] |
| Permission when the **screen** calls a tool | A screen can use its own connector's tools without a prompt [1] | Users can choose when connected apps ask for permission [2]. We found no clear rule for calls from a screen: note it in test 11 |
| Permission when the **model** calls a tool | Depends on the tool's setting and on Manual or Auto mode [1] | Depends on the user's setting [2] |
| Telling the model about a saved order (test 12) | Nothing found about a problem | Developers report that this message can get lost until the page is reloaded; no confirmed fix seen [3] |
| Dark mode | Not described in the pages we read | Sends its colours, and sends them again when the theme changes [2] |
| Old screens in a chat | An earlier copy stays and can be out of date: use the newest [1] | Not described in the pages we read |

If test 12 fails in ChatGPT, the order is still saved. Only the model doesn't
know about it, so it could offer to create the order again. Test 13 is the proof.

If a screen or description looks old after a deploy, reconnect the connector and
start a new chat.

1. https://claude.com/docs/connectors/interactive.md
2. https://developers.openai.com/plugins/changelog.md
3. https://community.openai.com/t/mcp-app-updatemodelcontext-silently-dropped-for-live-rendered-iframes-works-after-page-refresh/1379700
