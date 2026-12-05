// Stage instructions are Markdown files imported as text (Vite `?raw`; tsx via raw-md-hooks.mjs).
declare module "*.md?raw" {
  const content: string;
  export default content;
}
