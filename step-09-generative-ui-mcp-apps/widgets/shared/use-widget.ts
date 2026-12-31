// Connects a screen to the app it runs in (Claude, ChatGPT or another host).
// Standard MCP Apps only (@modelcontextprotocol/ext-apps): nothing here is
// written for one app.
//
// The page never talks to our server itself. It sends messages to the host,
// and the host calls the server with the signed-in user's token, which this
// page never sees.
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { type WidgetState, readResult } from "./read-result";
import "./theme.css";

export function useWidget<Data>(name: string, read: (value: unknown) => Data | null) {
  const [state, setState] = useState<WidgetState<Data>>({ status: "loading" });
  // What the model asked the tool for, such as a date range.
  const [input, setInput] = useState<Record<string, unknown>>({});

  const { app, error } = useApp({
    appInfo: { name: `stockroom-${name}`, version: "1.0.0" },
    capabilities: {},
    // Set before the page connects, so a fast answer isn't missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (result) => setState(readResult(result, read));
      created.ontoolcancelled = () => setState({ status: "problem", message: "This was stopped before it finished. Please ask again." });
    },
  });
  // Copies the host's colours, fonts and light or dark theme onto the page.
  // theme.css holds our own values for a host that sends none.
  useHostStyles(app, app?.getHostContext());

  return {
    app,
    input,
    locale: app?.getHostContext()?.locale,
    state: error ? ({ status: "problem", message: "This screen couldn't connect to the chat. Please ask again." } as const) : state,
  };
}
