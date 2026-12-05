import type { Blueprint } from "@ce/contracts";
import { Application } from "pixi.js";
import { type Action, createGame, dispatch, type GameState } from "./core";
import { placeOf } from "./core/state";
import { fitScale } from "./sim";
import { type GameSnapshot, installTestHook, type PlayerState } from "./test-hook";
import { type Intent, type Panel, routeKey, uiMode } from "./view/input";
import { accuseList, dialogueView, endingView, interactHint, notebookView } from "./view/model";
import { createOverlay, type OverlayModel } from "./view/overlay";
import { paletteFromTokens } from "./view/palette";
import { createScene } from "./view/scene";

export type { PlayerState };
export type ThemeMode = "light" | "dark";
export type PlayerHandle = {
  destroy(): void;
  state(): PlayerState;
  /** Re-themes the running game in place: CSS vars on the mount element and a rebuilt Pixi palette. */
  setTheme(tokens: Readonly<Record<string, string>>, mode: ThemeMode): void;
};
export type MountOptions = {
  tileSize?: number;
  /** Applied before the first frame so the game never flashes the default palette. */
  theme?: { tokens: Readonly<Record<string, string>>; mode: ThemeMode };
  /** Called when a move, talk or interaction yields a new clue. */
  onClueGained?: (clue: { clueId: string; text: string }) => void;
};

export async function mountPlayer(
  el: HTMLElement,
  bp: Blueprint,
  opts: MountOptions = {},
): Promise<PlayerHandle> {
  const tileSize = opts.tileSize ?? 32;
  // Throws a descriptive error for a blueprint with no usable player or places.
  let state: GameState = createGame(bp);
  const scene = createScene(
    bp,
    tileSize,
    opts.theme ? paletteFromTokens(opts.theme.tokens) : undefined,
  );
  let panel: Panel | null = null;
  let selected = 0;
  let accused: string | undefined;

  const cleanups: (() => void)[] = [];
  let destroyed = false;
  const app = new Application();
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // keep tearing down
      }
    }
  };

  try {
    await app.init({
      width: 1,
      height: 1,
      background: opts.theme ? paletteFromTokens(opts.theme.tokens).background : "#111118",
      antialias: true,
      autoStart: false,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
    });
    cleanups.push(() => {
      const gl = (app.renderer as { gl?: WebGLRenderingContext }).gl;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      app.destroy({ removeView: true }, { children: true, texture: true });
    });
    app.ticker.minFPS = 0;
    app.ticker.stop();
    const prevTabIndex = el.getAttribute("tabindex");
    el.tabIndex = 0;
    el.style.outline = "none";
    cleanups.push(() => {
      if (prevTabIndex === null) el.removeAttribute("tabindex");
      else el.setAttribute("tabindex", prevTabIndex);
    });

    // The canvas and the DOM overlay share one box so the overlay always covers exactly the picture.
    const stage = document.createElement("div");
    stage.style.cssText = "position:relative;overflow:hidden";
    app.canvas.style.display = "block";
    stage.appendChild(app.canvas);
    el.appendChild(stage);
    cleanups.push(() => stage.remove());
    app.stage.addChild(scene.root);

    const overlay = createOverlay({
      choose: (index) => act({ type: "choose", index }),
      advance: () => act({ type: "advance" }),
      openPanel: (p) => openPanel(p),
      closePanel: () => closePanel(),
      select: (i) => select(i),
      confirmAccuse: () => confirm(),
      restart: () => restart(),
    });
    stage.appendChild(overlay.root);
    cleanups.push(() => overlay.destroy());

    const fit = () => {
      const { w, h } = scene.size();
      const cw = el.clientWidth > 0 ? el.clientWidth : w;
      const s = fitScale(w, h, cw, el.clientHeight);
      const ch = el.clientHeight > 0 ? el.clientHeight : h * s;
      // The canvas fills the whole frame; the room is scaled to fit and centred inside it.
      scene.root.scale.set(s);
      scene.root.position.set((cw - w * s) / 2, (ch - h * s) / 2);
      app.renderer.resize(cw, ch);
      stage.style.width = `${cw}px`;
      stage.style.height = `${ch}px`;
      overlay.setFontSize(Math.max(11, Math.min(17, ch / 32)));
      app.render();
    };

    const dock = (): "top" | "bottom" => {
      const height = placeOf(bp, state.placeId)?.height ?? 0;
      return state.pos.y + 0.5 >= height / 2 ? "top" : "bottom";
    };

    const overlayModel = (): OverlayModel => ({
      mode: uiMode(state, panel),
      dialogue: dialogueView(state),
      notebook: notebookView(state),
      suspects: accuseList(state),
      selected,
      hint: interactHint(state),
      ending: endingView(state, accused),
      clueCount: state.clues.length,
      dock: dock(),
    });

    /** Brings picture and UI in line with `state`. */
    const refresh = (snap = false) => {
      if (scene.sync(state, { snap })) fit();
      overlay.render(overlayModel());
    };

    const setState = (next: GameState) => {
      if (next === state) return;
      const gained = next.clues.length > state.clues.length;
      const newClue = gained ? next.clues.find((id) => !state.clues.includes(id)) : undefined;
      state = next;
      if (state.outcome !== "playing") panel = null;
      if (gained && state.notice) {
        overlay.toast(state.notice);
        if (newClue !== undefined) opts.onClueGained?.({ clueId: newClue, text: state.notice });
      }
      refresh();
    };
    const act = (action: Action) => setState(dispatch(state, action));

    const openPanel = (p: Panel) => {
      if (uiMode(state, panel) !== "world") return;
      panel = p;
      selected = 0;
      refresh();
    };
    const closePanel = () => {
      if (panel === null) return;
      panel = null;
      refresh();
    };
    const select = (i: number) => {
      const max = accuseList(state).length;
      if (max === 0) return;
      selected = Math.min(Math.max(i, 0), max - 1);
      refresh();
    };
    const confirm = () => {
      const target = accuseList(state)[selected];
      if (!target || panel !== "accuse") return;
      accused = target.characterId;
      panel = null;
      act({ type: "accuse", characterId: target.characterId });
      refresh();
    };
    const restart = () => {
      state = createGame(bp);
      panel = null;
      selected = 0;
      accused = undefined;
      refresh(true);
    };
    const interact = () => {
      const talked = dispatch(state, { type: "interact" });
      setState(talked === state ? dispatch(state, { type: "useExit" }) : talked);
    };

    const run = (intent: Intent) => {
      switch (intent.kind) {
        case "action":
          return act(intent.action);
        case "interact":
          return interact();
        case "panel":
          return openPanel(intent.panel);
        case "close":
          return closePanel();
        case "select":
          return select(selected + intent.delta);
        case "selectIndex":
          return select(intent.index);
        case "confirm":
          return confirm();
        case "restart":
          return restart();
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      ) {
        return;
      }
      const intent = routeKey(uiMode(state, panel), e.key);
      if (!intent) return;
      e.preventDefault();
      // Holding a key repeats movement only; it must not skip dialogue or re-trigger actions.
      const isMove = intent.kind === "action" && intent.action.type === "move";
      if (e.repeat && !isMove) return;
      run(intent);
    };
    el.addEventListener("keydown", onKey);
    cleanups.push(() => el.removeEventListener("keydown", onKey));
    el.focus({ preventScroll: true });

    const ro = new ResizeObserver(fit);
    ro.observe(el);
    cleanups.push(() => ro.disconnect());

    // Strict shape: the frame validates what this returns.
    const playerState = (): PlayerState => ({
      placeId: state.placeId,
      player: { ...state.pos },
      ready: true,
    });
    const snapshot = (): GameSnapshot => {
      const d = dialogueView(state);
      return {
        ...playerState(),
        facing: state.facing,
        clues: [...state.clues],
        outcome: state.outcome,
        dialogue:
          state.dialogue && d
            ? { ...state.dialogue, speaker: d.speaker, line: d.line, choices: d.choices }
            : null,
        mode: uiMode(state, panel),
        notice: state.notice,
      };
    };

    // After the first step() call the real-time loop stops advancing the simulation, so
    // stepping is exact and unaffected by rAF timing. Rendering continues.
    let manual = false;
    cleanups.push(
      installTestHook({
        ready: true,
        state: snapshot,
        step(ms) {
          manual = true;
          scene.advance(ms);
          app.render();
        },
        dispatch: act,
      }),
    );
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(now - last, 100);
      last = now;
      if (!manual) scene.advance(dt);
      app.render();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    cleanups.push(() => cancelAnimationFrame(raf));
    refresh(true);
    fit();

    const setTheme: PlayerHandle["setTheme"] = (tokens, mode) => {
      for (const [name, value] of Object.entries(tokens)) el.style.setProperty(name, value);
      el.style.colorScheme = mode;
      const palette = paletteFromTokens(tokens);
      app.renderer.background.color = palette.background;
      scene.setPalette(palette);
      app.render();
    };
    if (opts.theme) {
      for (const [name, value] of Object.entries(opts.theme.tokens))
        el.style.setProperty(name, value);
      el.style.colorScheme = opts.theme.mode;
    }

    return { state: playerState, destroy, setTheme };
  } catch (err) {
    destroy();
    throw err;
  }
}
