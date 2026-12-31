// The screens' pages: served at ui:// addresses, packed in one file, and the
// same for every company, because a page never holds anyone's data.
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { outsideFiles } from "../scripts/widget-check";
import { WIDGETS } from "../src/widgets";
import { BASE, signUpAndGetToken } from "./auth-helpers";
import { rpc } from "./mcp-client";

let small = "";
let big = "";
beforeAll(async () => {
  small = await signUpAndGetToken("owner@widgets-small.test", "Small");
  big = await signUpAndGetToken("owner@widgets-big.test", "Big");
});

const read = (token: string, uri: string) => rpc(token, "resources/read", { uri }, uri);

describe("the screens", () => {
  it("the server says that it offers screens", async () => {
    const reply = await rpc(small, "server/discover", {});
    expect(reply.result.capabilities.extensions["io.modelcontextprotocol/ui"]).toEqual({
      mimeTypes: ["text/html;profile=mcp-app"],
    });
  });

  for (const { uri, title } of Object.values(WIDGETS)) {
    it(`${title}: is listed, and its page is one file that loads nothing from outside`, async () => {
      const list = await rpc(small, "resources/list", {});
      expect(list.result.resources.map((r: { uri: string }) => r.uri)).toContain(uri);

      const page = (await read(small, uri)).result.contents[0];
      expect(page.mimeType).toBe("text/html;profile=mcp-app");
      expect(page.text).toContain('<div id="root">');
      expect(outsideFiles(page.text)).toEqual([]);
      // Nothing asks the host to open an outside address or a camera.
      expect(page._meta?.ui?.csp).toBeUndefined();
      expect(page._meta?.ui?.permissions).toBeUndefined();
    });

    it(`${title}: every company gets the same page`, async () => {
      const [a, b] = await Promise.all([read(small, uri), read(big, uri)]);
      expect(a.result.contents[0].text).toBe(b.result.contents[0].text);
    });
  }

  it("each screen is opened by its own tool, and create_order opens none", async () => {
    const { tools } = (await rpc(small, "tools/list", {})).result as { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] };
    const pointers = Object.fromEntries(tools.filter((t) => t._meta?.ui?.resourceUri).map((t) => [t.name, t._meta!.ui!.resourceUri]));
    expect(pointers).toEqual({
      list_orders: WIDGETS.ordersTable.uri,
      get_sales_summary: WIDGETS.salesChart.uri,
      open_order_form: WIDGETS.orderForm.uri,
    });
  });

  // The model sees only names and descriptions when it picks a tool. No test can
  // prove that it picks well (evals/widget-prompts.md is for that), but a
  // description that sends it to a tool that doesn't exist is a plain mistake.
  it("descriptions name the screen, and point only to tools that exist", async () => {
    const { tools } = (await rpc(small, "tools/list", {})).result as { tools: { name: string; description: string }[] };
    const text = Object.fromEntries(tools.map((t) => [t.name, t.description]));
    expect(text.list_orders).toMatch(/\bTABLE\b/);
    expect(text.get_sales_summary).toMatch(/\bCHART\b/);
    expect(text.open_order_form).toMatch(/\bFORM\b/);
    const named = /\b(?:list|get|open|create|answer|find|search|describe|compare|add|update|invite|remove)_[a-z_]+\b/g;
    for (const [tool, description] of Object.entries(text)) {
      for (const [other] of description.matchAll(named)) expect(Object.keys(text), `${tool} points to ${other}`).toContain(other);
    }
  });

  it("a page isn't given to someone who isn't signed in", async () => {
    const { uri } = WIDGETS.ordersTable;
    const response = await exports.default!.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost:5173" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }),
    });
    expect(response.status).toBe(401);
  });
});

describe("the check for outside files", () => {
  it("finds scripts, styles, images and fonts that would have to be downloaded", () => {
    expect(outsideFiles('<script type="module" src="https://cdn.example/react.js"></script>')).toEqual(["https://cdn.example/react.js"]);
    expect(outsideFiles('<link rel="stylesheet" href="/theme.css">')).toEqual(["/theme.css"]);
    expect(outsideFiles("<style>@font-face{src:url(https://fonts.example/a.woff2)}</style>")).toEqual(["https://fonts.example/a.woff2"]);
  });

  it("ignores what is already inside the page", () => {
    expect(outsideFiles('<script>const help = "https://react.dev/errors/";</script><img src="data:image/png;base64,AA">')).toEqual([]);
  });
});
