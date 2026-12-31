// npm run build:widgets
//
// Packs every screen in widgets/ into ONE self-contained HTML file:
//   widgets/orders-table/  ->  src/widgets-built/orders-table.html
// React, our code and the styles all go inside the file, because the chat runs
// the page in a sealed frame (the sandbox) that blocks downloads from other
// websites. src/widgets.ts then serves the file at a ui:// address.
//
// The output is made from our code every time, so git ignores it.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { outsideFiles } from "./widget-check.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "widgets");
const OUTPUT = join(ROOT, "src", "widgets-built");

const names = readdirSync(SOURCE, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(SOURCE, entry.name, "index.html")))
  .map((entry) => entry.name);

mkdirSync(OUTPUT, { recursive: true });
// Pages of screens that no longer exist.
for (const file of readdirSync(OUTPUT)) {
  if (file.endsWith(".html") && !names.includes(file.slice(0, -5))) rmSync(join(OUTPUT, file));
}

for (const name of names) {
  const result = await build({
    // Not vite.config.ts: that one builds the Worker, this builds a web page.
    configFile: false,
    root: join(SOURCE, name),
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    build: { write: false, target: "es2022" },
  });
  const files = [result].flat().flatMap((r) => ("output" in r ? r.output : []));
  const page = files.find((f) => f.fileName === "index.html");
  if (files.length !== 1 || page?.type !== "asset") {
    throw new Error(`${name}: expected one HTML file, got ${files.map((f) => f.fileName).join(", ")}.`);
  }
  const html = String(page.source);
  const outside = outsideFiles(html);
  if (outside.length > 0) {
    throw new Error(`${name}: the page loads files from outside, which the sandbox blocks: ${outside.join(", ")}`);
  }
  writeFileSync(join(OUTPUT, `${name}.html`), html);
  console.log(`packed ${name}.html (${Math.round(Buffer.byteLength(html) / 1024)} KB)`);
}
