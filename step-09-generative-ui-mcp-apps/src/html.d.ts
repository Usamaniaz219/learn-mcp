// `import page from "./page.html?raw"` gives the file's text (a Vite feature).
declare module "*.html?raw" {
  const html: string;
  export default html;
}
