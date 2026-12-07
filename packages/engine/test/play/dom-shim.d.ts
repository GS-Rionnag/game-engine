/**
 * The engine has no DOM lib; `kit-port.ts` runs the game-kit runtime headless, and its `game.ts` names the 2D canvas
 * context type in one optional view hook. Tests only: an empty stand-in so the runtime type-checks here.
 */
type CanvasRenderingContext2D = object;
