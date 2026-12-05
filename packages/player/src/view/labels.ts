/** An NPC name is shown only while the player is within this many tiles (Chebyshev). */
export const LABEL_RANGE = 2;

/**
 * Name labels are noisy when several tokens stand close together, so only the people near the
 * player are named; the dialogue box names whoever you are talking to. The player's own token is
 * never labelled (it has the facing arrow and the cyan colour).
 */
export function labelVisible(
  token: { x: number; y: number },
  player: { x: number; y: number },
): boolean {
  return Math.max(Math.abs(token.x - player.x), Math.abs(token.y - player.y)) <= LABEL_RANGE;
}
