// Turns a tool's answer into what the screen should show.

interface ToolResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
}

// Where the screen is: still waiting, showing data, or unable to.
export type WidgetState<Data> =
  | { status: "loading" }
  | { status: "ready"; data: Data }
  | { status: "problem"; message: string };

// `read` checks the tool's structuredContent and returns null when it isn't
// what this screen expects, so a surprise shows a message and not a blank page.
export function readResult<Data>(result: ToolResult, read: (value: unknown) => Data | null): WidgetState<Data> {
  if (result.isError) {
    // The tool's own words, such as "'from' is after 'to'."
    const text = (result.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n").trim();
    return { status: "problem", message: text || "Something went wrong. Please ask again." };
  }
  const data = read(result.structuredContent);
  return data ? { status: "ready", data } : { status: "problem", message: "This screen couldn't read the answer. Please ask again." };
}
