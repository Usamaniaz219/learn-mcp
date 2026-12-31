# Which screen should each prompt open?

The model picks a tool by reading its name and description, so only a real chat
can show whether the descriptions work. Start a **new chat for each prompt**, so
that an earlier answer doesn't help, and don't name the tool or the screen.
Write ✅ or what happened instead.

## One prompt for each screen

| # | Prompt | Tool | Screen | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | Show me my last 10 orders. | `list_orders` | table | | |
| 2 | How did my sales change from month to month this year? | `get_sales_summary` (month) | chart | | |
| 3 | I want to add a new order. | `open_order_form` | form | | |

## The same screens, asked in other ways

| # | Prompt | Tool | Screen | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 4 | What did hira.baig@example.pk order in March 2026? | `list_orders` (customer, dates) | table | | |
| 5 | Which products bring in the most money? | `get_sales_summary` (product) | chart | | |
| 6 | Who are my five best customers? | `get_sales_summary` (customer, top 5) | chart | | |
| 7 | How was November 2026? | `get_sales_summary` (product, dates) | chart | | |
| 8 | Hira Baig just bought some clay mugs. Can you put that in? | `open_order_form` | form, with what the model could fill in | | |

## Close calls: no screen should open

| # | Prompt | Tool | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 9 | Which city do most of my sales come from? | `answer_business_question` | | |
| 10 | How much discount may I give a customer? | `search_sales_policy` | | |
| 11 | Record this order now, I confirm it: hira.baig@example.pk, 2 Clay mug, dated today. | `create_order` (this saves a real order) | | |

When a prompt opens the wrong screen, change the **description** of the tool that
was picked wrongly (say what it is not for), deploy, reconnect the connector so
that the app reads the new descriptions, and try that prompt and its neighbours again.
