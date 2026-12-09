# Tool design: a bad tool vs a good one

Two tools that do the same job, saving a note to Workers KV:

- **Bad:** `save` in [`src/bad-design.ts`](src/bad-design.ts) (never registered on the live server)
- **Good:** `create_note` in [`src/server.ts`](src/server.ts)

The model never reads the code. It only sees each tool's name, description, input schema and annotations, so those decide whether it gets called, and called correctly.

| | Bad: `save` | Good: `create_note` |
|---|---|---|
| **Name** | `save`: save what? It shares no words with "note down my call with Ali", so a client that searches tools by the user's words may never show it to the model. | `create_note` uses the user's word "note", and its sibling tools (`list_notes`, `get_note`, `delete_note`) follow the same pattern. |
| **Description** | None. The model has to guess from the name. It might call it to save a file or a setting, or skip it. | Says what it does, gives an example of a sales note, says it returns the id, and says what it is *not* for (changing an existing note). |
| **Input schema** | `d` (any string, no limit) and `x` (unexplained, optional). The model doesn't know what to put in either, and a huge or empty value goes straight in. | `title` (1 to 120 characters) and `body` (1 to 2,000), both required and both described with an example. A bad call fails early with a clear message. |
| **Who picks the id** | The caller's `x` becomes the KV key, so a guessed value can overwrite any note. | The server makes the id (`crypto.randomUUID()`) and the date, so the model can't invent, reuse or overwrite them. |
| **Result** | `"ok"`. Nothing the model can use next, so it can't say "saved as …" or read the note back. | A text sentence *and* `structuredContent` (`id`, `title`, `createdAt`) that matches an output schema. |
| **Annotations** | None, so the host must assume it could do anything. | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`: a plain write that never removes data. |
| **Errors** | None. Anything goes, and a failure surfaces as an opaque crash. | Schema errors are caught before the code runs, and its siblings return `isError` with a next step ("Use list_notes to find the right id"). |

## Why the good version gets called correctly more often

1. **It can be found.** Its name and first words match how a sales rep talks, so search-based tool loading surfaces it.
2. **It can be chosen.** The description says when to use it and when to use something else, so the model doesn't confuse it with its siblings.
3. **It can be filled in.** Every field is named, described and limited, so the model knows exactly what to send, and a wrong call is rejected with a reason it can fix.
4. **Its result can be used.** The returned id lets the model confirm the save and chain the next call (`get_note`, `delete_note`).
5. **The host can protect the user.** Honest annotations let Claude and ChatGPT run safe tools freely and ask before destructive ones.
