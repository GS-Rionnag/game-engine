/** Vite (and Vitest) bundle a `?raw` import as the file's text (R1 A10): the prompts ship inside the host bundle. */
declare module "*.md?raw" {
  const text: string;
  export default text;
}
