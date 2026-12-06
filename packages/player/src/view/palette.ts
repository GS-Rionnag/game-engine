/** Colours the Pixi scene draws with (numeric 0xRRGGBB), derived from the app's theme tokens. */
export interface Palette {
  /** The well around the board. */
  background: number;
  /** Room floor. */
  floor: number;
  /** World accent: room outline, floor lattice, token rings, object lines. */
  line: number;
  /** Porcelain: furniture and cast tokens. */
  piece: number;
  /** Ink on porcelain: initials. */
  pieceInk: number;
  playerFill: number;
  playerRing: number;
  playerInk: number;
  /** Clue markers and the speaker ring. */
  thread: number;
  /** Names under tokens. */
  label: number;
}

/** The light (porcelain) theme, so the player looks right before any theme arrives. */
export const DEFAULT_TOKENS: Readonly<Record<string, string>> = {
  "--ce-canvas": "#E9ECE8",
  "--ce-surface": "#FAFAF7",
  "--ce-surface-raised": "#FFFFFF",
  "--ce-board": "#F4F5F1",
  "--ce-board-well": "#E3E7E2",
  "--ce-line": "#D5D9D2",
  "--ce-line-soft": "#E1E4DE",
  "--ce-text": "#1C2130",
  "--ce-text-muted": "#5B6170",
  "--ce-text-faint": "#8A90A0",
  "--ce-accent": "#2846A0",
  "--ce-accent-fill": "#2846A0",
  "--ce-on-accent": "#FFFFFF",
  "--ce-accent-wash": "#DCE3F2",
  "--ce-focus": "#2846A0",
  "--ce-success": "#1E7A48",
  "--ce-warning": "#9A5B00",
  "--ce-danger": "#B23A0E",
  "--ce-scrim": "rgba(28,33,48,.32)",
  "--ce-shadow-2": "0 12px 22px rgba(28,33,48,.16),0 2px 4px rgba(28,33,48,.08)",
  "--ce-shadow-3": "0 24px 48px rgba(28,33,48,.18),0 2px 6px rgba(28,33,48,.08)",
  "--ce-glass": "rgba(250,250,247,.90)",
  "--w-thread": "#C3242E",
  "--w-thread-wash": "rgba(195,36,46,.14)",
  "--w-board-line": "#2846A0",
  "--w-piece": "#FBFBF8",
  "--w-piece-ink": "#2846A0",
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
  const pick = (name: string): number => {
    const raw = tokens[name] ?? DEFAULT_TOKENS[name] ?? "";
    return (
      parseCssColor(raw) ?? (DEFAULT_TOKENS[name] ? (parseCssColor(DEFAULT_TOKENS[name]) ?? 0) : 0)
    );
  };
  return {
    background: pick("--ce-board-well"),
    floor: pick("--ce-board"),
    line: pick("--w-board-line"),
    piece: pick("--w-piece"),
    pieceInk: pick("--w-piece-ink"),
    playerFill: pick("--ce-accent-fill"),
    playerRing: pick("--ce-accent"),
    playerInk: pick("--ce-on-accent"),
    thread: pick("--w-thread"),
    label: pick("--ce-text-muted"),
  };
}

/** Whether the ground is dark enough that shadows and glows should change character. */
export function isDarkPalette(palette: Palette): boolean {
  const { background: c } = palette;
  const lum = 0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255);
  return lum < 110;
}

export const DEFAULT_PALETTE: Palette = paletteFromTokens(DEFAULT_TOKENS);
