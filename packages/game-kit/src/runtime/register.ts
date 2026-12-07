// `src/ce/register.ts` (plan item 26): the first import of `ce:entry`, so ESM evaluation order runs it before any bot
// module. In a test build it takes the bridge's single-use `__CE_REGISTER__` (defined by `ce-bridge.js`, which loads
// before `game.js`) and keeps the link private to the kit runtime; bot code that calls `__CE_REGISTER__` afterwards
// gets an error. In play and export builds `__CE_MODE__` is a literal other than "test", so esbuild drops this whole
// block and no `__CE_REGISTER__` identifier survives (T9's post-bundle check).
import { type BridgeLink, setBridgeLink } from "./game";

if (__CE_MODE__ === "test") {
  const register = (globalThis as { __CE_REGISTER__?: () => BridgeLink }).__CE_REGISTER__;
  if (typeof register !== "function") {
    throw new Error("test build without ce-bridge.js: __CE_REGISTER__ is missing");
  }
  setBridgeLink(register());
}
