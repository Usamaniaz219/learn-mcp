# Step 03 notes: Resources and prompts

**Live MCP URL:** https://learn-mcp-step-03.usama-niaz-mcp-219.workers.dev/mcp

The step 2 notes server now offers the same notes in all three MCP ways: as **tools** (`list_notes`, `get_note`, `create_note`, `delete_note`), as **resources** (`note://{id}`) and through one **prompt** (`summarize_notes`). The notes live in their own KV namespace, `learn-mcp-step-03-notes` (binding `NOTES`), so step 2's notes are untouched.

## Files

- `src/index.ts`: the Worker entry point. Builds the MCP handler **once** per running copy of the Worker, so the list-changed notices and the `subscriptions/listen` streams share one notification bus. The `McpServer` is still built fresh for every request.
- `src/server.ts`: the four tools, the `note://{id}` resource template and the `summarize_notes` prompt.
- `test/stateless.test.ts`: 9 tests. The 5 from step 2, plus: a new note is listed and read back as a resource, a missing or malformed `note://` URI gives "not found", a deleted note leaves the resource list, and the prompt is listed and returns its message with and without a tag.
- `demo/listen.json`, `demo/create-note.json`: request bodies for watching a list-changed notice arrive with curl.

## The three primitives

| Primitive | Who picks it | In this server |
|---|---|---|
| Tool | The model | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The app or the user (for example an "attach" menu) | `note://{id}`, one per note |
| Prompt | The user (for example a `/` menu) | `summarize_notes`, optional `tag` |

## Resources and the list-changed notice

- `resources/list` shows up to 100 notes, built from the KV metadata (title and date), so listing never reads a note's body.
- `resources/read` returns the note's text, labelled as data written by a user and not instructions. A missing or malformed id gives the same "resource not found" error.
- `create_note` and `delete_note` call `notify.resourcesChanged()`, which sends `notifications/resources/list_changed` to clients listening on `subscriptions/listen`.
- The notice only reaches listeners on the same running copy of the Worker, because each copy has its own in-memory bus. That is fine for this step: the notice only means "fetch the list again", the data is safe in KV, and clients re-fetch lists anyway. Reaching every copy would need a shared bus, such as a Durable Object (step 11).
- Checked locally with two curl commands against `npm run dev`: the listen stream showed `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` after a note was created.

## The summarize_notes prompt, and why skills took over

`summarize_notes` has one optional argument, `tag` (prompt arguments are always strings). Notes have no tag field yet, so the tag is a word to look for in a note's title or text, such as a customer name. The prompt only puts a message into the chat; its message tells the model to use attached `note://` resources or `list_notes` and `get_note`, to keep the last 7 days, and to treat note text as data.

**Why MCP prompts are rarely used today.** A prompt only helps if the user knows it exists and picks it from a menu, and clients show prompts in different ways (some hide them, some only in a slash menu). So most users never run them, and the same procedure can't be relied on across Claude, ChatGPT and other apps. A prompt is also just a fixed message: it can't bring longer instructions, examples or files along when the model needs them.

**How a skill over MCP (step 10) differs.**

| | MCP prompt | Skill served over MCP |
|---|---|---|
| Who picks it | The user, from a menu | The model, when the task matches the skill's description |
| When it loads | Only when the user picks it, at the start of a task | Only its short description at first; the full instructions load when needed, in the middle of any task |
| Across clients | Depends on each client showing a prompt menu | Served as `skill://` resources that the model reads, so it works the same wherever the server is connected |

So a skill works better across clients: the user doesn't have to know about it or find a menu, and the model loads the procedure exactly when the task needs it.

## Tool, resource or prompt? A review of every feature

The rule I used: if it **changes data** or the **model should decide** when to use it, it's a tool. If it's **fixed data at an address** that a person or the app chooses to add, it's a resource. If it's a **task a person starts on purpose**, it's a prompt.

| Feature | Kind | Why |
|---|---|---|
| `create_note` | Tool | It changes data (adds a note), and the model decides to call it when the user says "save this". Resources and prompts can't change anything. |
| `delete_note` | Tool | It changes data and can't be undone, so it is a tool with `destructiveHint: true` and the host asks before running it. |
| `list_notes` | Tool | The model needs to find notes on its own in the middle of a task, with paging (`limit`, `cursor`). A resource list has no arguments and is chosen by the app, not the model. |
| `get_note` | Tool | Lets the model read a note by itself when it needs one. Kept even though `note://{id}` returns the same text, because some clients don't show resources yet, so the tool is the path that works everywhere. |
| `note://{id}` | Resource | A note is fixed data with a stable address, and the rep chooses to attach it to a chat ("here is the account's note"). That is exactly the job of a resource. |
| `summarize_notes` | Prompt | A task the user starts on purpose ("summarize my week"), with an argument they fill in. The model shouldn't run it on its own. |

**What could move:**

- **Nothing needs to move now.** Each feature matches who should be in control of it.
- **`summarize_notes` → a skill (step 10).** The weekly summary is a reusable procedure. As a skill, the model would load it whenever a rep asks for a summary in their own words, in any client, instead of the rep having to find it in a menu.
- **`get_note` and `note://{id}` overlap on purpose.** Once every client the reps use shows resources, `get_note` could be dropped, but today the tool is the safe fallback.
- **Future reference data should be resources**, for example Stockroom's current price list (`pricelist://current`): fixed data that reps attach when writing a quote.
- **From step 4 (sign-in)**, every resource read must check the note belongs to the signed-in user, just like the tools. A URI is an address, not a permission.

## Run, test and deploy

Run these inside `step-03-resources-and-prompts/`:

```
npx wrangler kv namespace create learn-mcp-step-03-notes   # once, then put the id in wrangler.jsonc
npm install
npm run typecheck
npm test
npm run deploy
```

## Connected clients

- **Claude** (custom connector, step-03 URL): the tools work, and the `summarize_notes` prompt shows up in the **+** menu under the connector. Run with the tag `karachi`, it is added to the chat as a `summarize_notes_text` attachment holding the filled-in message, and Claude then follows it with `list_notes` and `get_note`. Screenshot: `claude.png`.
  Resources: asked about `note://`, Claude used the connector to list resources and showed both notes with their `note://<id>` URIs and titles, straight from `resources/list`. Screenshot: `claude_resource.png`.
- **ChatGPT** (custom MCP server, added as a plugin named `usama-mcp-app3`): shows **tools only**. "List my sales notes" called `list_notes` and showed the two notes saved from Claude (same KV), each with a "Read note" button that calls `get_note`. There was no way to attach a `note://` resource or pick the prompt, which matches OpenAI's docs (they only describe tools). The notes are still reachable in ChatGPT through the tools, which is why `get_note` stays. Screenshot: `chatgpt.png`.

## Practice questions

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B (score 10 of 10)

## Reflection

- What I learned: The other two MCP primitives, resources and prompts, and who picks each one compared with tools.
- What was hard, and how I got past it: Checking how resources and prompts behave in ChatGPT, because its interface is different from Claude's. I got past it by testing the same notes in both apps and seeing that ChatGPT shows only the tools, so the tools stay as the path to the same data.
- What I will learn next on my own: How to separate the data by user, so each person only sees their own notes.

