# Character Engine: design system (M7)

**Status:** approved direction, the single source of truth for the M7 UI build. **Date:** 2026-12-05.
**Direction:** *Red Thread*, plus Stagecraft's cue lights and Folio's footnote numerals. Light porcelain is the
default; Night glaze is its dark counterpart.
**Reference mockups:** the original HTML mockups (`directions/`) were built on the earlier public-domain world and are
not included in this public copy; the Storybook stories show the shipped components instead.

## 1. Concept and principles

Character Engine turns a world's canon into a game while you watch. The UI makes two things visible at all times:
**who is working**, and **where each piece of the game came from**.

1. **Every placed thing is tied to its line in the book.** A red thread runs from the quoted passage (book pane) to
   the game element it justifies (board pane). Each quote carries a footnote numeral, and the thread's knot at the
   board carries the same numeral. This is the canon contract (spec §2.1) drawn on screen.
2. **The world casts the crew.** The studio defines six roles. The world pack dresses them. In Quillbarrow they are
   playing cards. A waiting role is a card face down, and it turns over when the pipeline calls it.
3. **Cue lights say who is live.** Off = waiting, amber = standby (next up), green = go (working), grey with a tick =
   clear (done). This is the only looping-free "status" signal; there are no spinners.
4. **The shell is constant; the world is the accent.** Canvas, surfaces, UI type, spacing, cue colours and focus never
   change. A world supplies its thread colour, display face, crew costume, card back and board texture.
5. **Restraint.** One orchestrated moment per screen (build: the card flip and thread; play: the reveal). Everything a
   user triggers often (choices, menus, tabs) is instant or under 180 ms with no stagger.
6. **Words from the world are serif; words from the product are sans.** If an agent or the book said it (quotes,
   status lines, dialogue, titles), it is set in the serif. Names, states, buttons and counts are sans.

## 2. Tokens

Paste into `apps/desktop/src/renderer/styles.css`. Raw values live on `:root` / `[data-theme=dark]`. `@theme inline`
exposes them as Tailwind utilities (`bg-surface`, `text-muted`, `font-text`, `ease-out-strong` …), so utilities follow
the active theme without `dark:` variants. Keep the `dark` custom variant for rare one-off overrides.

```css
@import "tailwindcss";
@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));

:root { /* Porcelain (light, default) */
  color-scheme: light;
  --ce-canvas:#E9ECE8; --ce-surface:#FAFAF7; --ce-surface-raised:#FFFFFF; --ce-board:#F4F5F1; --ce-board-well:#E3E7E2;
  --ce-line:#D5D9D2; --ce-line-soft:#E1E4DE;
  --ce-text:#1C2130; --ce-text-muted:#5B6170; --ce-text-faint:#8A90A0;           /* faint = non-essential only */
  --ce-accent:#2846A0; --ce-accent-fill:#2846A0; --ce-on-accent:#FFFFFF; --ce-accent-wash:#DCE3F2;
  --ce-focus:#2846A0;
  --ce-cue-off:#C2C7BF; --ce-cue-go:#1E9E5A; --ce-cue-standby:#B5730A; --ce-cue-clear:#8A90A0;
  --ce-success:#1E7A48; --ce-warning:#9A5B00; --ce-danger:#B23A0E;                 /* danger is orange-red: red = thread */
  --ce-scrim:rgba(28,33,48,.32);
  --ce-shadow-1:0 1px 2px rgba(28,33,48,.08);
  --ce-shadow-2:0 12px 22px rgba(28,33,48,.16),0 2px 4px rgba(28,33,48,.08);
  --ce-shadow-3:0 24px 48px rgba(28,33,48,.18),0 2px 6px rgba(28,33,48,.08);
  --ce-glass:rgba(250,250,247,.90);
}
[data-theme="dark"] { /* Night glaze */
  color-scheme: dark;
  --ce-canvas:#121726; --ce-surface:#1A2032; --ce-surface-raised:#222A40; --ce-board:#171D2E; --ce-board-well:#0F1320;
  --ce-line:#3A4460; --ce-line-soft:#262E45;
  --ce-text:#ECEAE3; --ce-text-muted:#A3A9BA; --ce-text-faint:#6F7790;
  --ce-accent:#8EA6F5; --ce-accent-fill:#3554B8; --ce-on-accent:#FFFFFF; --ce-accent-wash:rgba(142,166,245,.16);
  --ce-focus:#9DB4FF;
  --ce-cue-off:#38415A; --ce-cue-go:#45D483; --ce-cue-standby:#F2B33D; --ce-cue-clear:#6F7790;
  --ce-success:#4FD18B; --ce-warning:#F2B33D; --ce-danger:#FF8A5B;
  --ce-scrim:rgba(5,7,12,.55);
  --ce-shadow-1:0 1px 2px rgba(0,0,0,.4);
  --ce-shadow-2:0 12px 24px rgba(0,0,0,.45),0 2px 4px rgba(0,0,0,.3);
  --ce-shadow-3:0 24px 48px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3);
  --ce-glass:rgba(30,37,58,.90);
}
/* World layer: set by <WorldThemeProvider> from the world pack (§3). Quillbarrow values shown as defaults. */
:root {
  --w-thread:#C3242E; --w-thread-wash:rgba(195,36,46,.14); --w-thread-glow:transparent;
  --w-board-line:#2846A0; --w-piece:#FBFBF8; --w-piece-ink:#2846A0;
  --w-card-face:#FAFAF7; --w-card-ink:#1C2130; --w-card-red:#C3242E; --w-card-back:#2846A0; --w-card-edge:#CFD3CC;
}
[data-theme="dark"] {
  --w-thread:#F0525A; --w-thread-wash:rgba(240,82,90,.20); --w-thread-glow:rgba(240,82,90,.55);
  --w-board-line:#6A84D6; --w-piece:#EEEAE0; --w-piece-ink:#2846A0;
  --w-card-face:#EEEAE0; --w-card-back:#2F4DB0; --w-card-edge:#0B0E17;
}

@theme inline {
  --color-canvas:var(--ce-canvas); --color-surface:var(--ce-surface); --color-surface-raised:var(--ce-surface-raised);
  --color-board:var(--ce-board); --color-board-well:var(--ce-board-well);
  --color-line:var(--ce-line); --color-line-soft:var(--ce-line-soft);
  --color-text:var(--ce-text); --color-muted:var(--ce-text-muted); --color-faint:var(--ce-text-faint);
  --color-accent:var(--ce-accent); --color-accent-fill:var(--ce-accent-fill); --color-on-accent:var(--ce-on-accent);
  --color-accent-wash:var(--ce-accent-wash); --color-focus:var(--ce-focus);
  --color-cue-off:var(--ce-cue-off); --color-cue-go:var(--ce-cue-go); --color-cue-standby:var(--ce-cue-standby); --color-cue-clear:var(--ce-cue-clear);
  --color-success:var(--ce-success); --color-warning:var(--ce-warning); --color-danger:var(--ce-danger);
  --color-thread:var(--w-thread); --color-thread-wash:var(--w-thread-wash);
  --color-card-face:var(--w-card-face); --color-card-ink:var(--w-card-ink); --color-card-red:var(--w-card-red); --color-card-back:var(--w-card-back);
  --font-text:var(--w-font-text, "Newsreader Variable", "Newsreader", "Iowan Old Style", "Palatino Linotype", Georgia, serif);
  --font-ui:"Schibsted Grotesk Variable", "Schibsted Grotesk", system-ui, "Segoe UI", sans-serif;
  --shadow-1:var(--ce-shadow-1); --shadow-2:var(--ce-shadow-2); --shadow-3:var(--ce-shadow-3);
}
@theme {
  /* type scale (px / line-height / tracking); serif sizes use font-optical-sizing:auto */
  --text-display:30px; --text-display--line-height:1.1;  --text-display--letter-spacing:-0.015em;  /* serif */
  --text-title:23px;   --text-title--line-height:1.3;    --text-title--letter-spacing:-0.005em;    /* serif: dialogue line */
  --text-heading:19px; --text-heading--line-height:1.2;  --text-heading--letter-spacing:-0.01em;   /* serif: screen titles */
  --text-read:15px;    --text-read--line-height:1.5;                                               /* serif: passages, status */
  --text-ui:13.5px;    --text-ui--line-height:1.3;                                                 /* sans: names, buttons */
  --text-ui-sm:12.5px; --text-ui-sm--line-height:1.25;                                             /* sans: meta, badges */
  --text-micro:11px;   --text-micro--line-height:1;      --text-micro--letter-spacing:0.01em;      /* sans: kbd, footnote */
  /* radii by hierarchy: smaller things, smaller radii */
  --radius-xs:3px; --radius-sm:6px; --radius-md:9px; --radius-lg:12px; --radius-xl:16px;
  /* motion */
  --ease-out-strong:cubic-bezier(0.23,1,0.32,1); --ease-in-out-strong:cubic-bezier(0.77,0,0.175,1);
  --ease-drawer:cubic-bezier(0.32,0.72,0,1);
}
```

**Fonts.** Newsreader (Google Fonts; opsz 6–72, wght 400–500, italic 400) and Schibsted Grotesk (Google Fonts; wght
400–600). The app CSP is `default-src 'self'`, so **self-host**: pinned `@fontsource-variable/newsreader` and
`@fontsource-variable/schibsted-grotesk` (verify exact package names and pin them at install), imported once in
`main.tsx`. Never load from fonts.googleapis.com at runtime. The player iframe gets the same files through the player
scheme. Fallbacks are as listed above. Use tabular numerals (`font-variant-numeric: tabular-nums`) for timers, counts
and footnotes.

**Spacing.** Tailwind's 4 px base (`--spacing: 0.25rem`). Layout constants: window gutter 22 px; pane gap 0 (the book
and board panes share an edge); stack rhythm 8 / 12 / 20 / 32. Minimum hit target 28 × 28 px.

**Radii.** xs: kbd, tape, footnote knot · sm: playing cards, chips · md: buttons, inputs, list rows · lg: panes ·
xl: dialogue sheet, modals.

**Elevation.** 0: flat surfaces on canvas. 1: resting controls and cards (`shadow-1`). 2: the working crew card and the
hand cursor (`shadow-2`). 3: dialogue sheet, toasts, popovers (`shadow-3` + glass + `backdrop-filter: blur(18px)`).
Board pieces use a drop shadow inside Pixi, not CSS.

**Borders.** Panes and rows: 1 px `line-soft`. Controls: 1 px `line`. In dark mode, glass sheets get an inset top
highlight `0 1px 0 rgba(255,255,255,.07) inset` instead of a light border.

### 2.1 Dark mode (Night glaze): rules, not an inversion
- The ground is a **blue-black porcelain glaze** (`#121726`), not grey-black. Surfaces step lighter as they come
  forward (canvas → surface → raised); shadows get heavier, never lighter.
- **Physical objects keep their print colours.** Card faces stay ivory (`#EEEAE0`) with card-black and card-red ink.
  Board pieces (porcelain tokens) stay ivory with cobalt ink. On a dark table they read as real objects.
- **Card backs** shift to a brighter cobalt (`#2F4DB0`) with the same white lattice, a 3 px ivory border and a near-black
  edge, so a face-down card still reads as a card and not as a hole.
- **The thread lifts** to `#F0525A` (4.7:1 on surface). The newest thread and the knots get a glow
  (`drop-shadow(0 0 3px var(--w-thread-glow))`); older threads never glow. Highlight wash goes up to 20 % so the
  quote's text stays `#F6ECEC` on it (12:1).
- **Quote surfaces** are the pane surface (`#1A2032`), with passage text in `#C9CCD6`. There is no paper-coloured
  island in dark mode.
- **Cue lights** brighten (go `#45D483`, standby `#F2B33D`) and get a soft outer glow; off is `#38415A`.
- **Focus ring** is `#9DB4FF` (8.9:1 on canvas).
- **Game frame surroundings:** the board sits in a `board-well` (`#0F1320`) with a 1 px `line-soft` edge and an inner
  top highlight. Board walls are `#6A84D6`, dimmer than the accent so the pieces stay brightest.

### 2.2 Switching rule
- The setting is `appearance: "system" | "light" | "dark"`, default `"system"`. It is stored in the main-process
  settings file and exposed as a Light / Dark / System segmented control in Settings.
- The resolved theme is `system` → `prefers-color-scheme` (`nativeTheme.shouldUseDarkColors`); otherwise the stored
  value. Also set `nativeTheme.themeSource` to the setting, so native menus and scrollbars match.
- Before first paint, the preload exposes the resolved theme synchronously. `main.tsx` sets
  `document.documentElement.dataset.theme` before `createRoot`. `BrowserWindow.backgroundColor` = that theme's canvas,
  so there is no white flash.
- On change: add `.ce-theme-switching` (which sets `*{transition:none!important}`) for one frame, swap `data-theme`,
  remove the class. The theme swaps instantly; nothing tweens. Then post the new tokens to the player frame (§7.4).

### 2.3 Contrast (measured, WCAG 2.x)
| Pair | Light | Dark | Target |
|---|---|---|---|
| text on surface / canvas | 15.3 / 13.5 | 13.5 / 14.8 | ≥ 7 (AAA) |
| muted on surface / canvas | 5.9 / 5.2 | 6.9 / 6.1 (raised) | ≥ 4.5 |
| thread on surface / board | 5.6 / 5.3 | 4.7 / 4.8 | ≥ 4.5 (it carries numerals) |
| accent on surface; on-accent on accent-fill | 8.1; 8.5 | 6.9; 6.8 | ≥ 4.5 |
| cue go / standby / clear on surface | 3.3 / 3.7 / 3.1 | 8.5 / 8.7 / 3.6 | ≥ 3 (non-text) |
| danger / success / warning on surface | 5.7 / 5.1 / 5.2 | 7.0 / 8.4 / 8.7 | ≥ 4.5 |
| passage text (dark) on surface; board labels on board | n/a; 7.9 | 10.1; 9.1 | ≥ 7 / ≥ 4.5 |
| board walls on board | 8.0 | 4.7 | ≥ 3 |
| focus ring on canvas | 7.1 | 8.9 | ≥ 3 |
| card ink / card red on card face | 15.3 / 5.6 | 13.4 / 4.8 | ≥ 4.5 |
| faint | 3.1 | 3.6 | decorative and disabled only, never body text |

A CI test (Vitest) recomputes these from the token file and from every world theme (§3), and fails below target.

## 3. World theme contract

The shell never changes. A world pack ships `theme.json` next to `world.json`, validated by a zod `WorldTheme` schema
in `@ce/contracts`. Every colour is given for **both** modes.

```ts
WorldTheme = {
  id: string;
  textFont?: { family: string; files: string[]; fallback: string };   // replaces --font-text; UI font never changes
  thread: { light: Hex; dark: Hex };          // ≥ 4.5:1 on surface and board in its mode; must not be green or amber
  threadGlow: { dark: RGBA };                 // light mode has no glow
  board: { light: BoardSkin; dark: BoardSkin };   // BoardSkin = { ground, tilePattern(svg), line, piece, pieceInk, label }
  crew: {
    kind: "cards" | "badges" | "custom";
    face: { light: Hex; dark: Hex }; ink: Hex; accentInk: Hex;
    back: { light: Hex; dark: Hex; pattern: SvgString };
    roles: Record<"director"|"lorekeeper"|"designer"|"writer"|"builder"|"checks",
                  { mark: string /* rank or glyph */; emblem: SvgSymbol; inkIsAccent: boolean }>;
  };
  citation: { unit: "Chapter" | "Episode" | "Entry"; numerals: "roman" | "arabic" };   // "Chapter XI"
}
```

**Quillbarrow:** text font Newsreader (the default). Thread `#C3242E` / `#F0525A`; glow `rgba(240,82,90,.55)`.
Board: ground tile `#F7F8F4` with a cobalt diamond lattice / `#171D2E` with a `#8EA6F5` lattice at 8–16 %; line
`#2846A0` / `#6A84D6`; piece `#FBFBF8` / `#EEEAE0`; piece ink `#2846A0`; labels `#464C5A` / `#B9BFCE`. Crew are
`cards`: ranks rise along the pipeline (Director A♠, Lorekeeper 2♣, Designer 5♦, Writer 7♥, Builder 9♠, Checks 10♣).
Card back is cobalt with a white 45° lattice. Citation unit "Chapter", roman numerals. Suit pips are SVG symbols,
never emoji or font glyphs.

The provider sets `--w-*` vars on `<html>`, and on theme or world change it posts them to the player. A world may not
override canvas, surface, text, UI font, cue, focus or semantic colours.

## 4. Motion system

Use Motion (`motion/react`, pinned at M7 scaffold) for springs, presence and FLIP. Use CSS or WAAPI for predetermined
one-shot effects (thread draw, highlight sweep). Wrap the app in `<MotionConfig reducedMotion="user">`.

| Token | Value | Use |
|---|---|---|
| press | 120 ms, ease-out-strong | `scale(.97)` on `:active` for every pressable |
| quick | 180 ms, ease-out-strong | hovers, cue light glow, footnote/knot appear |
| ui | 240 ms, ease-out-strong | popovers, dialogue open, row expand |
| exit | 150 ms, ease-out-strong | every exit (exits are faster than entrances) |
| sheet | 320 ms, ease-drawer | panes sliding, notebook / accuse panels |
| flip | 600 ms, ease-in-out-strong | crew card rotateY |
| thread | `clamp(500, distancePx × 0.9, 900)` ms, ease-in-out-strong | stroke-dashoffset draw |
| reveal | 700 ms total | build → play |
| spring.default | `{ type:"spring", visualDuration:0.35, bounce:0 }` | lifts, layout moves |
| spring.settle | `{ type:"spring", visualDuration:0.45, bounce:0.15 }` | card lift after flip, knot landing |
| toast | 400 ms `ease` | toast in/out (same edge) |

### 4.1 Choreography
**Crew card flip (event `stage.started`).** t0: the card rotates Y 180 → 0 (flip). At t+420 the card lifts with
spring.settle (`translateY(-6px) rotate(-4deg)`, shadow-1 → shadow-2), overlapping the flip's last 30 %. In parallel,
the previous card drops its lift (spring.default). t+0: the cue light turns go. The status line cross-fades with a
2 px blur (200 ms). The hand cursor fades in at the card (opacity, scale .96 → 1, quick), then travels to its first
target on the next `stage.progress.focus`.

**Cue light.** On: colour snaps (0 ms), glow ramps over quick. Off / clear: background over exit; the tick draws over
quick. Standby is derived (first waiting stage after the go stage) and never pulses. **No light loops, ever.**

**Fact → thread (event `blueprint.patched` with canon provenance).** Order is cause → effect:
1. The hand moves to the element (spring.default, from its current value).
2. At arrival, the element pops on the board (Pixi: alpha 0 → 1, scale .94 → 1, 300 ms ease-out).
3. In the book pane, the quote's wash sweeps left to right (`background-size` 0 → 100 %, 450 ms ease-out) and its
   footnote numeral fades in. If the quote is offscreen, the pane scrolls it into view (smooth, max 300 ms), but only
   when the user hasn't scrolled in the last 4 s.
4. The thread draws from the pane edge to the element (thread duration). Its knot (a numbered disc) lands with
   spring.settle as the stroke arrives. The tally increments on landing.
5. After 2.4 s the thread drops from opacity 1 to .42 and loses its glow.

A patch citing several facts draws one thread per fact, overlapped 60 ms apart. An `invented` element with `buildsOn`
draws a **dashed** thread at .6 opacity. An element with no provenance draws nothing and increments "loose" (which
should stay 0).

**Stage complete (`stage.completed`).** The cue goes clear and the card settles. The status becomes the summary
(cross-fade). Every thread from that stage brightens to 1 for 300 ms, then settles back: "here is what I used". The next
`stage.started` drives the next flip. Do not wait on animation to process events.

**Build → play reveal (`build.completed`, then the user presses Play, or auto after 1.2 s).** Threads collapse to
their knots (exit). The book pane slides out left (−24 px + fade, sheet) while the crew strip fades up (exit). The board
pane FLIPs from its rect to the play rect (700 ms, ease-in-out-strong). The preloaded player iframe cross-fades in over
the last 40 %. The player token gets one ring pulse (quick). Reduced motion: a 200 ms cross-fade.

**Dialogue open / close (in the player frame).** Open: the sheet goes from opacity 0, `translateY(8px)`, scale .98 to
rest over ui. `transform-origin` faces the speaker, and the sheet docks away from the player. The speaker ring appears
at the same time. The short source thread (speaker → "From the book" knot) draws over 320 ms after 80 ms. Close: exit,
and the thread vanishes instantly. Choices never stagger. The line never typewriters by default.

**Clue gained (in frame).** The item glints once (ring scale 1 → 1.4, fade, 400 ms). A clue knot flies on an arc to
the Notebook button (520 ms, ease-in-out-strong). The count ticks (180 ms). A toast slides from the notebook's edge:
"Added to notebook: *the vault shelf is still cold*". This plays once per clue, so it is allowed delight.

### 4.2 Event pacing
Events can burst (the Builder's ~20 patches arrive within ~30 ms). A **presentation queue**
(`lib/live-build/pacing.ts`) reveals fact picks and board pieces one at a time, ~200 ms apart (rooms → objects →
cast → clues), each thread's draw-on overlapping the next placement. A burst is spread evenly over at most 5 s; gaps
shrink smoothly as more events arrive. Failures and cancel are never delayed; reduced motion shows everything at once.
After the build completes, Play auto-reveals ~1.2 s after the queue drains. State (reducer) is always current; only
presentation is paced. Threads at rest: only drawing, the 3 most recent and hovered/focused threads show a path;
settled ones rest as quiet knots behind a "Show all threads" toggle.

### 4.3 Reduced motion (`prefers-reduced-motion: reduce`)
- Cards turn instantly (no rotate). Lifts and the hand cursor are not rendered. The working card shows its state
  through the cue light and the badge.
- Threads appear fully drawn (opacity fade 200 ms). The highlight wash appears without a sweep. Knots fade.
- Panes and sheets cross-fade (200 ms opacity), with no translate or scale. The reveal is a cross-fade. The clue
  flight is removed; the count and the toast still update.
- Also honour `prefers-reduced-transparency`: glass becomes solid `surface-raised`, with no backdrop blur.

### 4.4 Frame budget
- Animate only `transform`, `opacity`, `clip-path`, `stroke-dashoffset` and `background-size` (the wash). Never layout
  properties. Do not use `transition: all`.
- Thread geometry is computed on change only (patch, ResizeObserver, font load, pane scroll in a rAF-throttled handler),
  never per frame. At most 3 threads draw at once. At most 1 path has a `filter` glow. Cap 40 paths; beyond that, older
  threads collapse to knots.
- The Pixi board renders on demand: stop the ticker when idle and start it for tweens. Main-thread work per engine
  event must stay under 4 ms; reducers stay pure and do no DOM reads.
- No `backdrop-filter` on anything that moves, except the dialogue sheet (moves 8 px once).
- Verify every M7 screen with a `chrome-devtools` performance trace: no long tasks over 50 ms during a build replay,
  and 60 fps during the reveal.

## 5. Components (states)
| Component | States and notes |
|---|---|
| **Crew card** | `waiting` (face down) · `working` (face up, lifted, cue go) · `repairing` (face up, lifted, cue standby, badge "Fixing") · `done` (face up, flat, cue clear) · `failed` (face up, cue off, badge "Stopped" in danger). 52 × 74, radius sm. Name + state badge in sans, status line in serif (2 lines max, ellipsis). `aria-label` "Designer, working: seating twelve stallholders". |
| **Cue light** | `off` · `standby` · `go` · `clear`. 9 px dot. Always paired with the badge text; colour is never the only signal. |
| **Quote card** | The passage in the book pane: serif read, with the cited span carrying the wash and a superscript numeral (`fn`, micro, thread colour). States: `untied` (dashed underline, faint) · `tied` · `hovered` (its threads go to 1, other threads to .2) · `issue` (warning underline). Header: "Chapter XI, *The Empty Vault*". Click scrolls/zooms the board to the element. |
| **Fact chip** | Compact reference: numeral disc + fact name (sans ui-sm), radius sm, `surface` + `line-soft`. Used in the notebook, issue cards, the world explorer and dialogue "From the book". States: default · hover · `missing` (danger outline: id not in pack). |
| **Thread overlay** | One SVG over the build screen. Paths have `pathLength=1`; states are `drawing` · `fresh` (opacity 1, glow in dark) · `settled` (.42) · `dashed` (invented) · `issue` (warning colour, dashed) · `focus` (hover isolate). Knot: a 15 px disc in thread colour with a white numeral. `aria-hidden`; the book pane is the accessible equivalent. |
| **Stage progress** | Lives inside the crew card: a 1 px line under the status. Indeterminate (no shimmer loop; a static 30 % segment) until `stage.progress` gives `done/total`, then determinate. The overall build time sits in the title bar (tabular). |
| **Question picker** | One question per row: serif question, options as a segmented radio group (sans ui, radius md). The default is preselected and marked "Suggested". Arrow keys move within a group, Tab moves between groups. |
| **Games list item** (shelf) | Thumbnail (board snapshot), serif title, logline (muted, 2 lines), date and type in sans ui-sm. States: default · hover (thumbnail lifts 2 px, quick) · focus · `building` (cue go dot) · `failed`. Actions: Play, Rename, Delete (with undo toast, no confirm). |
| **Buttons** | Primary (accent-fill / on-accent), secondary (surface + line), quiet (text only), danger (danger text + line). Height 32, radius md, ui 13.5/500. `:active` scale .97 (press). Disabled: faint text, no shadow. Labels say the action: "Start building", "Play", "Stop build". |
| **Inputs** | Prompt textarea: serif read 17 px, surface-raised, radius lg, 1 px line, focus ring. Text fields: sans ui, height 32. Errors are inline below the field, in danger with an icon, and say how to fix it. |
| **Dialogue box** | Glass sheet, radius xl, max-width 560. Header: speaker piece + name (sans 600) + mood (muted). Line in serif title (23/1.32). "From the book" box (thread wash, fact chip numeral, chapter) shown only when the node `cites` facts. Choices: rows with kbd hints 1–4, `selected` = accent-wash + filled kbd. Docks top or bottom, away from the player. |
| **Notebook** | Right sheet (sheet motion). A clue list, newest first; each clue has the text (serif read), where it was found (sans) and its fact chip. Empty state: "Talk to people and inspect things. Clues you find land here." |
| **Accuse panel** | Suspect pieces in a row (ivory pieces with names). Select → "Accuse the clerk" primary button. A selected suspect shows its supporting clues as fact chips. Esc cancels. |
| **Toast** | Bottom-centre in the shell, top-right in play (near the notebook). Glass, radius md, 400 ms `ease`; enters and exits on the same edge. Pauses while the window is hidden. One action at most ("Undo"). |
| **Win / lose** | Win: "Case closed." (serif display). Every clue's thread converges on the culprit's piece (the one allowed flourish, 900 ms), then buttons: "Play again", "Back to shelf", "Make another". Lose: "That's not who did it." It names nothing new; it shows which clues were missed (count only) and offers "Try again". |

## 6. Screens (1280 × 800 baseline; minimum window 1100 × 720)
**Studio prompt.** Canvas with one centred column (max 640). The world title in serif display; a one-line world
summary (muted serif). The prompt textarea with a placeholder taken from the world ("A detective game where someone stole
the town's bottled storm"). Three example prompts as quiet text buttons below. Primary "Continue" goes to Questions; the
Director runs behind it with the crew strip showing only the Director card face up.

**Questions.** Same column. The Director's card sits top-left with the cue go, then clear. 3–5 question pickers. The
footer has "Start building" (primary) and "Back" (quiet). The fields are a single form; Enter submits.

**Live build.** Grid: title bar 52 · crew strip 112 (6 equal columns) · main area (book pane `clamp(280px, 26%, 380px)`
| board pane `1fr`), 22 px gutter, the panes share an edge (lg outer radii only).
- *Book pane:* the Lorekeeper's passages grouped by chapter, in selection order. Each is a quote card with the cited
  span and its numeral. Rules render as one-line quotes. Untied picks are listed last with a dashed underline. The pane
  scrolls; a fade marks the bottom edge.
- *Board pane:* the game taking shape, rendered by **the same PixiJS scene as the player** in a `construct` mode
  (no input, pieces appear per patch, room walls draw in). Overlays in DOM: the tally ("6 placed things tied to the
  book / 0 loose"), issue cards (canon.issue) pinned near their element, and the hand cursor (a mini crew card plus a name
  pill in accent-fill; in the writer's colour when the Writer works).
- *Threads: an SVG overlay in the DOM, not PixiJS.* Threads start in DOM text (the quote's last client rect) and cross
  the pane boundary, which a Pixi canvas cannot draw outside of. End points come from a pure `boardAnchor(elementId) →
  {x,y}` (tile → board px → screen) exported by the scene, never from reading display objects per frame. Start point: the
  book pane's right edge at the quote's y; when the quote is scrolled out of view, the start clamps to the pane top or
  bottom edge with a chevron knot. Geometry and frame rules are in §4.4.
- *Repairs and issues:* a `canon.issue` turns the affected thread dashed in warning colour and pins an issue card
  ("Silas Thorne says the fair is on Tuesday; chapter VI never says so"). `canon.resolved` restores the thread and
  dismisses the card (exit).

**Play.** The title bar keeps the world and title, plus "Restart" and "Back to shelf". The board sits in the
board-well, full width. The HUD is top-left glass: "Notebook (n)" `C`, "Accuse" `A`. The player iframe owns the
dialogue, notebook, accuse and ending UIs, styled from the tokens it receives (§7.4). The speaker gets a thread-colour
ring; the dialogue sheet's "From the book" knot connects to it.

**World explorer.** Left: a fact list grouped Characters / Places / Objects / Events / Rules (sans ui, counts in muted),
with search at the top. Right: the detail view. Name in serif heading; description in serif read; every source as a
quote card with a numeral and chapter; relationships as fact chips; "Used in 3 games". No threads here.

**Failure states.** Shown in place of the board, as a calm surface with one serif sentence and one action. The crew
card where it stopped shows `failed`. Copy comes from `describeFailReason`, plus:
- *rate-limited:* "Claude is resting until 09:07." Shows a countdown, and "Try again" enables at reset.
- *not-installed / not-signed-in:* a link to Settings, with detected CLI status.
- *canon / unsolvable:* "Show what went wrong" expands the issue list with fact chips.
- *player error:* "This game couldn't start." with "Rebuild" and "Back to shelf".

Errors never apologise and never say only "Something went wrong".

## 7. Engine event stream for the live view

| Visual | Driven by | Status |
|---|---|---|
| Card flip, cue go, standby derived | `stage.started` | exists |
| Card done, summary, thread brighten | `stage.completed` | exists |
| Repairing card | `repair.started` | exists |
| Failed card, failure screen | `stage.failed`, `build.failed` | exists |
| Quote cards in the book pane | `fact.selected` | exists, needs fields (below) |
| Status line | `stage.progress.message` | exists, needs to be emitted often |
| Hand cursor target, determinate progress | `stage.progress` | **needs fields** |
| Piece appears + thread + knot + tally | `blueprint.patched` | defined but **never emitted**; needs fields |
| Art pop-in | `asset.created` | exists |
| Checks sub-progress | `test.result` | needs `check` |
| Issue card, dashed thread | `canon.issue` / `canon.resolved` | needs `elementId` |
| Reveal | `build.completed` | exists |
| Theme in player, clue toast | player protocol | **needs messages** |

### 7.1 Required additions (for the orchestrator)
1. **`blueprint.patched` must be emitted**, once per element, in a deterministic order. The Designer emits rooms, then
   fixtures, then cast, then objects, then clues. The Writer emits dialogue nodes. New fields:
   `op: "add" | "update" | "remove"`,
   `element: { kind: "place" | "exit" | "cast" | "object" | "clue" | "dialogue"; id: string; placeId?: FactId; tile?: TilePos; characterId?: FactId }`,
   and `provenance: Provenance` (canon facts or invented `buildsOn`). Keep `path` and `value`. Emit as soon as an
   element parses from the stream (partial JSON); fall back to emitting all of them at `stage.completed`.
2. **`fact.selected`** must stream one event per pick as the Lorekeeper output parses (today all picks are emitted
   after completion, `machine.ts:201`). Add `why: string` and `source: { chapter: number; start: number; end: number }`
   (which `SourceRef` the pick relies on).
3. **`stage.progress`** gains `focus?: { kind: "place" | "cast" | "object" | "clue" | "dialogue"; elementId?: string; factIds?: FactId[] }`
   and `done?: number; total?: number`. `message` must be plain user-facing words (≤ 80 chars, e.g. "Seating twelve
stallholders on the green"), emitted on every element the stage starts. This replaces the UI's JSON-snippet heuristic
   (`latestSnippet`).
4. **`canon.issue`** gains `elementId?: string` (the board element at fault). `canon.resolved` gains `byStage?: StageId`.
5. **`test.result`** gains `check: "path" | "clues" | "culprit" | "win"`.
6. **Player protocol** (`apps/desktop/src/shared/player-protocol.ts`):
   - ParentToFrame `{ kind: "theme", mode: "light" | "dark", tokens: Record<string, string> }`, sent after `load`
     and on every theme or world change.
   - FrameToParent `{ kind: "clue-gained", clueId: string }`, for the shell's notebook count and toasts outside the
     frame.
7. **World service (IPC, not events):** `getPassage(factId, sourceIndex, contextChars = 240)` returns the quote with
   surrounding text and the chapter title, for the quote cards.

Replay: `build-log.jsonl` with these fields must replay the full live view (Storybook stories and e2e use it).

## 8. Accessibility
- **Contrast:** targets per §2.3, enforced by test, in both themes and for every world theme.
- **Focus:** `:focus-visible` only. 2 px `--ce-focus` ring with a 2 px offset in `--ce-canvas` (`outline` +
  `outline-offset`; no box-shadow rings, which clip). Never remove the outline without a replacement. In the player
  frame the ring is the same token.
- **Keyboard.**
  - Global: `Ctrl/Cmd+,` opens Settings.
  - Live build: Tab moves through the crew cards (each announces its state), then the quote cards. Enter on a quote
    focuses its element on the board. "Stop build" asks for inline confirmation (Enter confirms, `Esc` cancels).
  - Play: arrows/WASD move, `E`/`Space` interact, `1`–`4` choose, `C` opens the notebook, `A` accuses, `Esc` closes
    panels.
  - Questions: arrow keys inside a group.
- **Screen readers.**
  - A polite live region announces stage transitions ("Designer started", "Designer finished: 2 rooms, 4 clues").
    It is throttled to one message per 2 s, and never announces per-patch.
  - Threads are `aria-hidden`; each quote card says "Used for: the vault" (from patches).
  - The crew strip is a list.
  - The dialogue is a `role="dialog"` with focus moved to the first choice.
- **Never colour alone:** cue lights pair with badge text, threads with numerals, issues with an icon and words.
- **Motion and transparency:** §4.3. There are no autoplaying loops anywhere.
- **Text size:** the layout is in rem for type, and survives 125 % zoom at 1100 × 720 (the panes scroll; the crew strip
  wraps statuses to 2 lines).
