/** Colours the Pixi scene draws with (numeric 0xRRGGBB), derived from the app's theme tokens. */
export interface Palette {
  background: number;
  floor: number;
  wall: number;
  door: number;
  rug: number;
  exit: number;
  object: number;
  player: number;
  playerRing: number;
  npc: number;
  npcRing: number;
  label: number;
}

export const DEFAULT_PALETTE: Palette = {
  background: 0x111118,
  floor: 0x3b4a3a,
  wall: 0x2a2a35,
  door: 0x6b5a2e,
  rug: 0x4a3f2a,
  exit: 0x7ee787,
  object: 0xe8c547,
  player: 0x4fc3f7,
  playerRing: 0xffffff,
  npc: 0xb0b0c0,
  npcRing: 0x222222,
  label: 0xffffff,
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i;

/** Parses `#rgb`, `#rrggbb`, `rgb()` and `rgba()` (alpha ignored); `undefined` for anything else. */
export function parseCssColor(raw: string): number | undefined {
  const value = raw.trim();
  const hex = HEX.exec(value)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return Number.parseInt(full, 16);
  }
  const m = RGB.exec(value);
  if (!m) return undefined;
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (r > 255 || g > 255 || b > 255) return undefined;
  return (r << 16) | (g << 8) | b;
}

/** The scene palette for a token set; any missing or unparseable token keeps its default. */
export function paletteFromTokens(tokens: Readonly<Record<string, string>>): Palette {
  const pick = (name: string, fallback: number): number => {
    const raw = tokens[name];
    return (raw === undefined ? undefined : parseCssColor(raw)) ?? fallback;
  };
  const d = DEFAULT_PALETTE;
  return {
    background: pick("--ce-board-well", d.background),
    floor: pick("--ce-board", d.floor),
    wall: pick("--ce-line", d.wall),
    door: pick("--w-board-line", d.door),
    rug: pick("--ce-line-soft", d.rug),
    exit: pick("--ce-cue-go", d.exit),
    object: pick("--w-thread", d.object),
    player: pick("--w-piece", d.player),
    playerRing: pick("--w-piece-ink", d.playerRing),
    npc: pick("--ce-text-muted", d.npc),
    npcRing: pick("--ce-line", d.npcRing),
    label: pick("--ce-text", d.label),
  };
}
