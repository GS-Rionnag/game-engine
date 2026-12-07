// Sound effects: procedural ZzFX sounds by default (`ce.sound.zzfx`), or decoded files from the asset manifest
// (`ce.sound.play`). Sound is cosmetic: play it from view code, never from `update`. Test builds are silent.
import { ce } from "../ce";

export const sfx = {
  /** A short rising chime. */
  goal(): void {
    ce.sound.zzfx(1, 0.05, 523, 0.01, 0.12, 0.25, 0, 1.6, 0, 0, 260, 0.06);
  },
};
