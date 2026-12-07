// Fixture kit (synthetic): registers with the bridge in test builds; boots directly otherwise.
import { GAME } from "ce:game";
import { loseCheck, winCheck } from "ce:checks";
import { adapter } from "./adapter";
import { currentGame } from "./index";

declare const __CE_REGISTER__: (r: unknown) => void;

if (__CE_MODE__ === "test") {
  __CE_REGISTER__({ game: GAME, winCheck, loseCheck, adapter, def: currentGame });
} else {
  Promise.resolve().then(() => adapter.boot(GAME.viewport.width, currentGame()));
}
