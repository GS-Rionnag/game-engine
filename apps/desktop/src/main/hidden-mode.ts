/** Hidden mode (CE_HIDDEN=1): the window never shows or takes focus, so agents and e2e can't disturb a fullscreen game. */
export interface HiddenWindowOptions {
  width: number;
  height: number;
  x: number;
  y: number;
  show: false;
  paintWhenInitiallyHidden: true;
  focusable: false;
  skipTaskbar: true;
}

export function isHidden(env: NodeJS.ProcessEnv): boolean {
  return env.CE_HIDDEN === "1";
}

export function parseWindowSize(raw: string | undefined): { width: number; height: number } {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(raw ?? "");
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1280, height: 800 };
}

export function hiddenWindowOptions(env: NodeJS.ProcessEnv): HiddenWindowOptions {
  return {
    ...parseWindowSize(env.CE_WINDOW_SIZE),
    x: -32000,
    y: -32000,
    show: false,
    paintWhenInitiallyHidden: true,
    focusable: false,
    skipTaskbar: true,
  };
}
