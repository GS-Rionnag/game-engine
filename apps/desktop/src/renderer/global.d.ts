export {};

declare global {
  interface Window {
    /** Exposed by the preload script via contextBridge. */
    readonly ce: { readonly version: string };
  }
}
