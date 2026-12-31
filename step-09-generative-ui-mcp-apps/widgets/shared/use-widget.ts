// Connects a screen to the app it runs in (Claude, ChatGPT or another host).
// Standard MCP Apps only (@modelcontextprotocol/ext-apps): nothing here is
// written for one app.
//
// The page never talks to our server itself. It sends messages to the host,
// and the host calls the server with the signed-in user's token, which this
// page never sees.
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "./theme.css";

export function useWidget(name: string) {
  const { app, isConnected, error } = useApp({
    appInfo: { name: `stockroom-${name}`, version: "1.0.0" },
    capabilities: {},
  });
  // Copies the host's colours, fonts and light or dark theme onto the page.
  // theme.css holds our own values for a host that sends none.
  useHostStyles(app, app?.getHostContext());
  const status = error ? ("failed" as const) : isConnected ? ("ready" as const) : ("connecting" as const);
  return { app, status };
}
